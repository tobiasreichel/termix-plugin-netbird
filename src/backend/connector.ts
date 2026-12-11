import { spawn, type ChildProcess } from "node:child_process";
import { connect as connectTcp } from "node:net";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import type { PluginContext } from "@termix-ssh/plugin-sdk/backend";
import { readConnection } from "./connection.js";
import {
  NetbirdRequestError,
  cleanHostname,
  cleanSetupKey,
  hostAddress,
  managementUrl,
} from "./netbird.js";

const START_TIMEOUT_MS = 15_000;
const JOIN_TIMEOUT_MS = 90_000;

export interface EmbeddedState {
  registered: boolean;
  connected: boolean;
  daemonStatus: string | null;
  ip: string | null;
  fqdn: string | null;
  /** Set when the connector reported a startup failure. Not sent to the browser. */
  failure: string | null;
}

let child: ChildProcess | null = null;
let listenPort: number | null = null;

/** The userspace node is accepting dials on localhost. */
export function embeddedReady(): boolean {
  return listenPort !== null;
}

/** Points dials at a test server. Production sets this from the process. */
export function setEmbeddedAddressForTests(port: number | null): void {
  listenPort = port;
}

/**
 * Binary shipped next to the backend bundle. Absent in a source checkout,
 * which is what the tests run, and present after `termix-plugin build`.
 */
export function connectorBinary(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const name =
    process.platform === "win32" ? "termix-netbird.exe" : "termix-netbird";
  const candidate = path.join(here, name);
  return existsSync(candidate) ? candidate : null;
}

export async function dialEmbedded(ip: string, port: number): Promise<Duplex> {
  const target = hostAddress(ip);
  if (!target || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("NetBird needs the peer's overlay address and a port");
  }
  const local = listenPort;
  if (local === null) {
    throw new Error(
      "This Termix server is not on NetBird yet. Register it from the NetBird tab.",
    );
  }
  const socket = connectTcp({ host: "127.0.0.1", port: local });
  return new Promise((resolve, reject) => {
    let header = "";
    const fail = (error: Error) => {
      socket.destroy();
      reject(error);
    };
    socket.once("error", fail);
    socket.on("data", function onData(chunk: Buffer) {
      header += chunk.toString("utf8");
      const nl = header.indexOf("\n");
      if (nl < 0) return;
      socket.off("data", onData);
      socket.off("error", fail);
      const line = header.slice(0, nl).trim();
      const rest = Buffer.from(header.slice(nl + 1));
      if (line !== "OK") {
        socket.destroy();
        reject(new Error(line.replace(/^ERR\s*/, "") || "NetBird dial failed"));
        return;
      }
      if (rest.length > 0) socket.unshift(rest);
      resolve(socket);
    });
    socket.write(`DIAL ${target} ${port}\n`);
  });
}

/** Starts the node again when this server already enrolled. */
export async function resumeEmbedded(ctx: PluginContext): Promise<void> {
  if (!connectorBinary() || embeddedReady()) return;
  const dir = path.join(await ctx.files.dataDir(), "node");
  const hasIdentity = existsSync(path.join(dir, "config.json"));
  const key = await savedSetupKey(ctx);
  if (!hasIdentity && !key) return;
  try {
    const userId = ctx.currentActor();
    if (!userId) return;
    const connection = await readConnection(ctx, userId);
    const hostname = await savedHostname(ctx);
    await launch(ctx, {
      management: managementUrl(connection.apiUrl),
      hostname,
      setupKey: hasIdentity ? null : key,
      replace: false,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "error";
    ctx.log.warn(`NetBird node did not resume (${reason})`);
  }
}

export async function enrollEmbedded(
  ctx: PluginContext,
  input: {
    setupKey: string;
    hostname: string;
    management: string;
    replace: boolean;
  },
): Promise<EmbeddedState> {
  await launch(ctx, {
    management: input.management,
    hostname: input.hostname,
    setupKey: input.setupKey,
    replace: input.replace,
  });
  const deadline = Date.now() + JOIN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (!embeddedReady()) {
      throw new NetbirdRequestError(
        "register_failed",
        502,
        "The NetBird connector stopped.",
      );
    }
    let latest = absent();
    try {
      latest = (await readEmbeddedStatus()) ?? absent();
    } catch {
      await delay(500);
      continue;
    }
    if (latest.connected) return latest;
    if (latest.failure) {
      const detail = latest.failure.split(input.setupKey).join("[setup key]");
      throw new NetbirdRequestError("register_failed", 502, detail);
    }
    await delay(500);
  }
  throw new NetbirdRequestError(
    "netbird_timeout",
    504,
    "NetBird did not finish in time.",
  );
}

export async function readEmbeddedStatus(): Promise<EmbeddedState | null> {
  const local = listenPort;
  if (local === null) return null;
  const socket = connectTcp({ host: "127.0.0.1", port: local });
  const body = await new Promise<string>((resolve, reject) => {
    let text = "";
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("status timed out"));
    }, 5_000);
    socket.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    socket.on("data", (chunk: Buffer) => {
      text += chunk.toString("utf8");
      if (!text.includes("\n")) return;
      clearTimeout(timer);
      socket.end();
      resolve(text.slice(0, text.indexOf("\n")));
    });
    socket.write("STATUS\n");
  });
  return parseEmbedded(body);
}

export async function stopEmbedded(): Promise<void> {
  listenPort = null;
  const current = child;
  child = null;
  if (!current || current.exitCode !== null) return;
  current.kill();
}

async function launch(
  ctx: PluginContext,
  input: {
    management: string;
    hostname: string;
    setupKey: string | null;
    replace: boolean;
  },
): Promise<void> {
  const file = connectorBinary();
  if (!file) {
    throw new NetbirdRequestError(
      "netbird_missing",
      400,
      "This install has no built-in NetBird connector.",
    );
  }
  await stopEmbedded();
  const dir = path.join(await ctx.files.dataDir(), "node");
  await mkdir(dir, { recursive: true });
  let keyFile: string | null = null;
  if (input.setupKey) {
    keyFile = path.join(dir, "setup-key");
    await writeFile(keyFile, `${input.setupKey}\n`, { mode: 0o600 });
  }
  const args = [
    "serve",
    "--state",
    dir,
    "--management-url",
    input.management,
    "--hostname",
    input.hostname,
  ];
  if (keyFile) args.push("--setup-key-file", keyFile);
  if (input.replace) args.push("--replace");

  const proc = spawn(file, args, {
    env: connectorEnv(),
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  child = proc;
  let stderr = "";
  proc.stderr?.setEncoding("utf8");
  proc.stderr?.on("data", (chunk: string) => {
    const secret = input.setupKey ?? "";
    const clean = secret ? chunk.split(secret).join("[setup key]") : chunk;
    stderr = (stderr + clean).slice(-2000);
  });
  try {
    const line = await readListening(proc);
    const port = parseListening(line);
    if (port === null) {
      throw new NetbirdRequestError(
        "register_failed",
        502,
        "The NetBird connector did not start.",
      );
    }
    listenPort = port;
  } catch (error) {
    listenPort = null;
    if (proc.exitCode === null) proc.kill();
    if (error instanceof NetbirdRequestError) throw error;
    const detail = (stderr || (error instanceof Error ? error.message : ""))
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 240);
    const secret = input.setupKey ?? "";
    const redacted = secret ? detail.split(secret).join("[setup key]") : detail;
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new NetbirdRequestError(
        "netbird_missing",
        400,
        "This install has no built-in NetBird connector.",
      );
    }
    throw new NetbirdRequestError(
      "register_failed",
      502,
      redacted || "The NetBird connector did not start.",
    );
  } finally {
    if (keyFile) await rm(keyFile, { force: true });
  }
  proc.on("exit", () => {
    if (child === proc) {
      child = null;
      listenPort = null;
    }
  });
}

function readListening(proc: ChildProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let settled = false;
    const timer = setTimeout(() => {
      finish(
        new NetbirdRequestError(
          "netbird_timeout",
          504,
          "NetBird did not finish in time.",
        ),
      );
    }, START_TIMEOUT_MS);
    const finish = (error?: Error, line?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(line ?? "");
    };
    proc.stdout?.setEncoding("utf8");
    proc.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
      const nl = stdout.indexOf("\n");
      if (nl < 0) return;
      finish(undefined, stdout.slice(0, nl));
    });
    proc.once("error", (error) => finish(error));
    proc.once("exit", (code) => {
      finish(
        new Error(stdout.trim() || `NetBird connector stopped (${code ?? 1})`),
      );
    });
  });
}

function parseListening(line: string): number | null {
  const match = /^LISTENING (127\.0\.0\.1|\[::1\]):(\d+)$/.exec(line.trim());
  if (!match) return null;
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return port;
}

function parseEmbedded(line: string): EmbeddedState {
  let body: unknown;
  try {
    body = JSON.parse(line);
  } catch {
    return absent();
  }
  if (!body || typeof body !== "object") return absent();
  const row = body as Record<string, unknown>;
  const ip = typeof row.ip === "string" ? hostAddress(row.ip) : "";
  const fqdn =
    typeof row.fqdn === "string" ? row.fqdn.trim().slice(0, 255) : "";
  const registered = row.registered === true;
  const connected = row.connected === true && ip !== "";
  const failed = typeof row.error === "string" ? row.error.trim() : "";
  return {
    registered,
    connected,
    daemonStatus: connected ? "Connected" : registered ? "Connecting" : null,
    ip: ip || null,
    fqdn: fqdn || null,
    failure: failed ? failed.replace(/\s+/g, " ").slice(0, 240) : null,
  };
}

function absent(): EmbeddedState {
  return {
    registered: false,
    connected: false,
    daemonStatus: null,
    ip: null,
    fqdn: null,
    failure: null,
  };
}

async function savedSetupKey(ctx: PluginContext): Promise<string | null> {
  try {
    return cleanSetupKey(await ctx.settings.get("setupKey"));
  } catch {
    return null;
  }
}

async function savedHostname(ctx: PluginContext): Promise<string> {
  try {
    const saved = cleanHostname(await ctx.settings.get("nodeHostname"));
    if (saved) return saved;
  } catch {
    // Fall through to the machine name.
  }
  let machine = "";
  try {
    machine = os.hostname();
  } catch {
    machine = "";
  }
  return cleanHostname(machine.split(".")[0] ?? "") ?? "termix";
}

function connectorEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, LANG: "C.UTF-8" };
  if (!env.HOME) {
    try {
      env.HOME = os.homedir();
    } catch {
      // The connector keeps its own state directory.
    }
  }
  return env;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
