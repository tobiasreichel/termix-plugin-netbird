import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { PluginContext } from "@termix-ssh/plugin-sdk/backend";
import { readConnection, requireToken } from "./connection.js";
import {
  NetbirdRequestError,
  cleanHostname,
  cleanSetupKey,
  hostAddress,
  managementUrl,
  privateHost,
  setupKeysUrl,
} from "./netbird.js";
import { netbirdBinary, netbirdClientEnv, type NetbirdSpawn } from "./ssh.js";
import {
  connectorBinary,
  enrollEmbedded,
  readEmbeddedStatus,
} from "./connector.js";

const STATUS_TIMEOUT_MS = 15_000;
const UP_TIMEOUT_MS = 90_000;
const OUTPUT_LIMIT = 1_000_000;

export interface ServerNode {
  installed: boolean;
  registered: boolean;
  connected: boolean;
  daemonStatus: string | null;
  ip: string | null;
  fqdn: string | null;
  hasSetupKey: boolean;
}

export interface EnrollInput {
  setupKey?: unknown;
  hostname?: unknown;
}

const ABSENT: Omit<ServerNode, "hasSetupKey" | "installed"> = {
  registered: false,
  connected: false,
  daemonStatus: null,
  ip: null,
  fqdn: null,
};

export async function readServerNode(
  ctx: PluginContext,
  spawnImpl: NetbirdSpawn = spawn,
): Promise<ServerNode> {
  const hasSetupKey = await savedSetupKey(ctx).then((key) => key !== null);
  if (connectorBinary()) {
    try {
      const live = await readEmbeddedStatus();
      if (live) {
        return {
          installed: true,
          hasSetupKey,
          registered: live.registered,
          connected: live.connected,
          daemonStatus: live.daemonStatus,
          ip: live.ip,
          fqdn: live.fqdn,
        };
      }
    } catch {
      return { installed: true, hasSetupKey, ...ABSENT };
    }
    return { installed: true, hasSetupKey, ...ABSENT };
  }
  try {
    const result = await runNetbird(ctx, ["status", "--json"], {
      spawnImpl,
      timeoutMs: STATUS_TIMEOUT_MS,
    });
    if (result.code !== 0) {
      return { installed: true, hasSetupKey, ...ABSENT };
    }
    return { installed: true, hasSetupKey, ...parseNodeStatus(result.stdout) };
  } catch (error) {
    if (isMissing(error)) return { installed: false, hasSetupKey, ...ABSENT };
    throw error;
  }
}

/**
 * Registers this Termix server as a NetBird peer. A pasted setup key is
 * used as-is. With none saved, a one-off key is created from the access
 * token and used immediately. The key is written to a file the client
 * reads, then deleted. It is never logged or returned.
 */
export async function enrollServer(
  ctx: PluginContext,
  input: EnrollInput,
  spawnImpl: NetbirdSpawn = spawn,
): Promise<ServerNode> {
  const key = await resolveSetupKey(ctx, input.setupKey);
  const hostname = await resolveHostname(ctx, input.hostname);
  const userId = ctx.currentActor() as string;
  const connection = await readConnection(ctx, userId);
  const management = managementUrl(connection.apiUrl);

  if (connectorBinary()) {
    const supplied =
      input.setupKey !== undefined && String(input.setupKey).trim() !== "";
    const state = await enrollEmbedded(ctx, {
      setupKey: key,
      hostname,
      management,
      replace: supplied,
    });
    return {
      installed: true,
      hasSetupKey: (await savedSetupKey(ctx)) !== null,
      registered: state.registered,
      connected: state.connected,
      daemonStatus: state.daemonStatus,
      ip: state.ip,
      fqdn: state.fqdn,
    };
  }

  const dir = await ctx.files.dataDir();
  const keyFile = path.join(dir, `setup-key-${randomUUID()}`);
  await mkdir(dir, { recursive: true });
  await writeFile(keyFile, `${key}\n`, { mode: 0o600 });
  try {
    const result = await runNetbird(
      ctx,
      [
        "up",
        "--setup-key-file",
        keyFile,
        "--management-url",
        management,
        "--hostname",
        hostname,
      ],
      { spawnImpl, timeoutMs: UP_TIMEOUT_MS },
    );
    if (result.code !== 0) {
      throw new NetbirdRequestError(
        "register_failed",
        502,
        publicFailure(result.stderr || result.stdout, key),
      );
    }
  } catch (error) {
    if (isMissing(error)) {
      throw new NetbirdRequestError(
        "netbird_missing",
        400,
        "NetBird is not installed on this server. Install the client, then register again.",
      );
    }
    throw error;
  } finally {
    await rm(keyFile, { force: true });
  }

  return readServerNode(ctx, spawnImpl);
}

async function resolveSetupKey(
  ctx: PluginContext,
  supplied: unknown,
): Promise<string> {
  if (supplied !== undefined && String(supplied).trim() !== "") {
    const key = cleanSetupKey(supplied);
    if (!key) throw new NetbirdRequestError("invalid_setup_key", 400);
    await ctx.settings.set("setupKey", key);
    return key;
  }
  const saved = await savedSetupKey(ctx);
  if (saved) return saved;
  return createSetupKey(ctx);
}

async function savedSetupKey(ctx: PluginContext): Promise<string | null> {
  try {
    return cleanSetupKey(await ctx.settings.get("setupKey"));
  } catch {
    return null;
  }
}

async function createSetupKey(ctx: PluginContext): Promise<string> {
  const userId = ctx.currentActor() as string;
  const connection = await readConnection(ctx, userId);
  const token = requireToken(connection);
  const url = setupKeysUrl(connection.apiUrl);
  let response: Response;
  try {
    response = await ctx.fetch(url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Token ${token}`,
      },
      body: JSON.stringify({
        name: "termix",
        type: "one-off",
        expires_in: 86_400,
        auto_groups: [],
        usage_limit: 1,
        ephemeral: false,
      }),
      timeoutMs: 20_000,
      allowPrivateHosts: [privateHost(connection.apiUrl)],
    });
  } catch (error) {
    const code = error instanceof Error ? error.name : "error";
    ctx.log.warn(`NetBird setup key request failed (${code})`);
    throw new NetbirdRequestError("netbird_unreachable", 502);
  }

  if (response.status === 401) {
    throw new NetbirdRequestError("not_authenticated", 401);
  }
  if (response.status === 403) {
    throw new NetbirdRequestError(
      "setup_key_required",
      403,
      "This token cannot create a setup key. Paste a setup key from NetBird instead.",
    );
  }
  if (!response.ok) {
    ctx.log.warn(`NetBird setup key request was refused (${response.status})`);
    throw new NetbirdRequestError("netbird_error", 502);
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new NetbirdRequestError("netbird_error", 502);
  }
  const key =
    body && typeof body === "object"
      ? cleanSetupKey((body as { key?: unknown }).key)
      : null;
  if (!key) throw new NetbirdRequestError("netbird_error", 502);
  return key;
}

async function resolveHostname(
  ctx: PluginContext,
  supplied: unknown,
): Promise<string> {
  if (supplied !== undefined && String(supplied).trim() !== "") {
    const hostname = cleanHostname(supplied);
    if (!hostname) throw new NetbirdRequestError("invalid_hostname", 400);
    await ctx.settings.set("nodeHostname", hostname);
    return hostname;
  }
  try {
    const saved = cleanHostname(await ctx.settings.get("nodeHostname"));
    if (saved) return saved;
  } catch {
    // Fall through to the machine's own name.
  }
  let machine = "";
  try {
    machine = os.hostname();
  } catch {
    machine = "";
  }
  return cleanHostname(machine.split(".")[0] ?? "") ?? "termix";
}

export function parseNodeStatus(
  stdout: string,
): Omit<ServerNode, "installed" | "hasSetupKey"> {
  let body: unknown;
  try {
    body = JSON.parse(stdout);
  } catch {
    return { ...ABSENT };
  }
  if (!body || typeof body !== "object") return { ...ABSENT };
  const row = body as Record<string, unknown>;
  const daemonStatus =
    typeof row.daemonStatus === "string" ? row.daemonStatus.slice(0, 64) : null;
  const ip =
    typeof row.netbirdIp === "string" ? hostAddress(row.netbirdIp) : "";
  const fqdn =
    typeof row.fqdn === "string" ? row.fqdn.trim().slice(0, 255) : "";
  const management =
    row.management && typeof row.management === "object"
      ? (row.management as { connected?: unknown }).connected === true
      : false;
  const registered =
    daemonStatus === "Connected" || daemonStatus === "Connecting";
  return {
    registered,
    connected: daemonStatus === "Connected" && management,
    daemonStatus,
    ip: ip || null,
    fqdn: fqdn || null,
  };
}

export function publicFailure(text: string, secret: string): string {
  const redacted = text.split(secret).join("[setup key]");
  const collapsed = redacted.replace(/\s+/g, " ").trim();
  return collapsed.slice(0, 240);
}

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function runNetbird(
  ctx: PluginContext,
  args: string[],
  options: { spawnImpl: NetbirdSpawn; timeoutMs: number },
): Promise<RunResult> {
  const file = await netbirdBinary(ctx);
  const child = options.spawnImpl(file, args, {
    env: netbirdClientEnv(),
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  return waitForOutput(child, options.timeoutMs);
}

function waitForOutput(
  child: ChildProcess,
  timeoutMs: number,
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (error?: Error, result?: RunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result as RunResult);
    };
    const timer = setTimeout(() => {
      if (child.exitCode === null && !child.killed) child.kill();
      finish(
        new NetbirdRequestError(
          "netbird_timeout",
          504,
          "NetBird did not finish in time.",
        ),
      );
    }, timeoutMs);

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (stdout.length < OUTPUT_LIMIT)
        stdout = (stdout + chunk).slice(0, OUTPUT_LIMIT);
    });
    child.stderr?.on("data", (chunk: string) => {
      if (stderr.length < OUTPUT_LIMIT)
        stderr = (stderr + chunk).slice(0, OUTPUT_LIMIT);
    });
    child.once("error", (error) => finish(error));
    child.once("exit", (code) => {
      finish(undefined, { code: code ?? 1, stdout, stderr });
    });
  });
}

function isMissing(error: unknown): boolean {
  return (
    error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
