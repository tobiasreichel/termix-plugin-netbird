import { spawn, type ChildProcess } from "node:child_process";
import os from "node:os";
import { Duplex } from "node:stream";
import type {
  PluginContext,
  PluginSshAuthProvider,
  PluginSshTransportHost,
  PluginSshTransportProvider,
} from "@termix-ssh/plugin-sdk/backend";
import {
  NETBIRD_SSH_AUTH,
  NETBIRD_SSH_SETTING,
  hostAddress,
} from "./netbird.js";
import { dialEmbedded, embeddedReady } from "./connector.js";

/** How long ssh2 waits for the proxy banner while NetBird finishes SSO. */
const READY_TIMEOUT_MS = 180_000;

const DEFAULT_PATH = [
  "/usr/local/sbin",
  "/usr/local/bin",
  "/usr/sbin",
  "/usr/bin",
  "/sbin",
  "/bin",
  "/opt/homebrew/bin",
];

export interface NetbirdSpawn {
  (
    file: string,
    args: readonly string[],
    options: {
      env: NodeJS.ProcessEnv;
      stdio: ["pipe" | "ignore", "pipe", "pipe"];
      windowsHide: boolean;
    },
  ): ChildProcess;
}

/**
 * Termix's SSH client is ssh2, so it never reads the OpenSSH drop-in NetBird
 * writes. Peers with NetBird SSH expect a JWT, which `netbird ssh proxy`
 * obtains and then presents a local SSH server on stdio. This transport is
 * that local server.
 */
export function registerSsh(
  ctx: PluginContext,
  spawnImpl: NetbirdSpawn = spawn,
): void {
  ctx.auth.registerSshAuthProvider(netbirdAuthProvider());
  ctx.ssh.transports.provide(netbirdTransport(ctx, spawnImpl));
}

export function netbirdAuthProvider(): PluginSshAuthProvider {
  return {
    type: NETBIRD_SSH_AUTH,
    labelKey: "auth.netbird.label",
    descriptionKey: "auth.netbird.description",
    needsUserInteraction: true,
    supportsBackground: false,
    requiresSecret: false,
    connectOptions: () => ({ readyTimeout: READY_TIMEOUT_MS }),
    prepare: async (config) => {
      // The proxy mints a new host key for every connection. NetBird checks
      // the peer's real key on the hop behind it, and its own ssh config
      // turns checking off for this local hop.
      config.hostVerifier = () => true;
      config.tryKeyboard = false;
      delete config.password;
      delete config.privateKey;
      delete config.agent;
      return { status: "ready" };
    },
  };
}

export function netbirdTransport(
  ctx: PluginContext,
  spawnImpl: NetbirdSpawn = spawn,
): PluginSshTransportProvider {
  return {
    claims: (hostId) => claimsNetbirdSsh(ctx, hostId),
    open: (host) => openNetbirdProxy(ctx, host, spawnImpl),
  };
}

async function claimsNetbirdSsh(
  ctx: PluginContext,
  hostId: number,
): Promise<boolean> {
  let ssh = false;
  try {
    ssh = (await ctx.settings.getHost(hostId, NETBIRD_SSH_SETTING)) === true;
  } catch {
    return false;
  }
  const authType = await visibleAuthType(ctx, hostId);
  if (ssh && (authType === null || authType === NETBIRD_SSH_AUTH)) return true;
  // A password or key still belongs to ssh2. The connector only carries the
  // TCP connection, because userspace mode has no address on the host.
  if (!embeddedReady() || !authType || authType === NETBIRD_SSH_AUTH) {
    return false;
  }
  try {
    const peerId = await ctx.settings.getHost(hostId, "peerId");
    return typeof peerId === "string" && peerId.trim() !== "";
  } catch {
    return false;
  }
}

async function visibleAuthType(
  ctx: PluginContext,
  hostId: number,
): Promise<string | null> {
  try {
    const direct = await ctx.hosts.get(hostId);
    if (direct?.authType) return direct.authType;
  } catch {
    // The acting user may still own the host this plugin imported.
  }
  try {
    const owned = await ctx.hosts.listOwned();
    return owned.find((host) => host.id === hostId)?.authType ?? null;
  } catch {
    return null;
  }
}

async function openNetbirdProxy(
  ctx: PluginContext,
  host: PluginSshTransportHost,
  spawnImpl: NetbirdSpawn,
): Promise<Duplex> {
  const ip = hostAddress(host.ip);
  const port = host.port;
  if (!ip || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("NetBird SSH needs the peer's overlay address and a port");
  }
  const authType = await visibleAuthType(ctx, host.id);
  if (authType && authType !== NETBIRD_SSH_AUTH && embeddedReady()) {
    return dialEmbedded(ip, port);
  }

  const child = spawnImpl(
    await netbirdBinary(ctx),
    ["ssh", "proxy", ip, String(port)],
    {
      env: netbirdClientEnv(),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  await waitUntilStarted(child);
  return proxyStream(ctx, host.id, child);
}

export async function netbirdBinary(ctx: PluginContext): Promise<string> {
  const userId = ctx.currentActor();
  if (!userId) return "netbird";
  try {
    const raw = await ctx.settings.getUser(userId, "netbirdPath");
    if (typeof raw !== "string") return "netbird";
    const bin = raw.trim();
    if (
      !bin ||
      bin.length > 255 ||
      /[\0\r\n]/.test(bin) ||
      bin.includes("..")
    ) {
      return "netbird";
    }
    return bin;
  } catch {
    return "netbird";
  }
}

export function netbirdClientEnv(): NodeJS.ProcessEnv {
  const separator = process.platform === "win32" ? ";" : ":";
  const path = [process.env.PATH, ...DEFAULT_PATH]
    .filter(Boolean)
    .join(separator);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: path,
    LANG: "C.UTF-8",
  };
  if (!env.HOME) {
    try {
      env.HOME = os.homedir();
    } catch {
      // The daemon socket is often on a well-known path and does not need HOME.
    }
  }
  return env;
}

function waitUntilStarted(child: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => {
    const fail = (error: Error) => {
      child.removeListener("spawn", ready);
      reject(error);
    };
    const ready = () => {
      child.removeListener("error", fail);
      resolve();
    };
    child.once("spawn", ready);
    child.once("error", (error) => {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        fail(
          new Error(
            "NetBird is not installed on the Termix server. Install the NetBird client there, run netbird up, and try again. Set NetBird binary in the plugin settings if it is not on the default path.",
          ),
        );
        return;
      }
      fail(new Error(`Could not start NetBird SSH (${error.message})`));
    });
  });
}

function proxyStream(
  ctx: PluginContext,
  hostId: number,
  child: ChildProcess,
): Duplex {
  let stderrText = "";
  let toldUser = false;
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    stderrText = (stderrText + chunk).slice(-2000);
    const url = chunk.match(/https?:\/\/[^\s)]+/)?.[0];
    const visible = chunk.replace(/https?:\/\/\S+/g, "[sign-in url]").trim();
    if (visible) ctx.log.info(`NetBird SSH: ${visible.slice(0, 400)}`);
    if (!url || toldUser) return;
    toldUser = true;
    void ctx.notify
      .send({
        title: "NetBird SSH sign-in",
        body: "Open this link to finish signing in. The terminal connects after that.",
        severity: "info",
        category: "netbird.ssh_login",
        link: { url },
        dedupeKey: `netbird-ssh-${hostId}-${url}`,
      })
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : "error";
        ctx.log.info(`NetBird SSH sign-in link: ${url} (${reason})`);
      });
  });

  const socket = new Duplex({
    read() {
      child.stdout?.resume();
    },
    write(chunk, encoding, callback) {
      if (!child.stdin || child.stdin.destroyed) {
        callback(new Error("NetBird SSH proxy closed"));
        return;
      }
      child.stdin.write(chunk, encoding, callback);
    },
    final(callback) {
      child.stdin?.end();
      callback();
    },
    destroy(error, callback) {
      if (child.exitCode === null && !child.killed) child.kill();
      callback(error);
    },
  });

  child.stdout?.on("data", (chunk: Buffer) => {
    if (!socket.push(chunk)) child.stdout?.pause();
  });
  child.stdout?.on("end", () => {
    if (!socket.destroyed) socket.push(null);
  });
  child.stdout?.on("error", (error) => {
    if (!socket.destroyed) socket.destroy(error);
  });
  child.on("exit", (code) => {
    if (socket.destroyed) return;
    if (code && code !== 0) {
      const detail = stderrText.trim().replace(/\s+/g, " ").slice(0, 240);
      socket.destroy(
        new Error(
          detail
            ? `NetBird SSH stopped: ${detail}`
            : `NetBird SSH stopped (${code})`,
        ),
      );
      return;
    }
    socket.push(null);
  });
  return socket;
}
