import { EventEmitter, PassThrough } from "node:stream";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ChildProcess } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { createMockCtx } from "@termix-ssh/plugin-sdk/testing";
import type { PluginManifest } from "@termix-ssh/plugin-sdk/manifest";
import manifestJson from "../../manifest.json";
import {
  enrollServer,
  parseNodeStatus,
  publicFailure,
  readServerNode,
} from "../../src/backend/node.js";
import type { NetbirdSpawn } from "../../src/backend/ssh.js";

const manifest = manifestJson as unknown as PluginManifest;
const SETUP_KEY = "EXAMPLE-SETUP-KEY";
const TOKEN = "nbp_test_token";

function spawnChild(
  onStart: (
    child: ChildProcess,
    args: readonly string[],
    stdout: PassThrough,
    stderr: PassThrough,
  ) => void,
): NetbirdSpawn {
  return (_file, args) => {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const state = { killed: false };
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout,
      stderr,
      exitCode: null,
      kill() {
        state.killed = true;
        return true;
      },
    }) as unknown as ChildProcess;
    Object.defineProperty(child, "killed", { get: () => state.killed });
    queueMicrotask(() => onStart(child, args, stdout, stderr));
    return child;
  };
}

describe("node status", () => {
  it("keeps this server's address and drops the rest of the mesh", () => {
    const status = parseNodeStatus(
      JSON.stringify({
        daemonStatus: "Connected",
        netbirdIp: "100.64.0.8/16",
        fqdn: "termix.netbird.cloud",
        management: { connected: true, url: "https://api.netbird.io:443" },
        publicKey: "not-for-the-browser",
        peers: { details: [{ fqdn: "other.internal" }] },
      }),
    );
    expect(status).toEqual({
      registered: true,
      connected: true,
      daemonStatus: "Connected",
      ip: "100.64.0.8",
      fqdn: "termix.netbird.cloud",
    });
    expect(JSON.stringify(status)).not.toContain("not-for-the-browser");
    expect(JSON.stringify(status)).not.toContain("other.internal");
  });

  it("hides a setup key that the client printed", () => {
    expect(publicFailure(`login failed for ${SETUP_KEY}`, SETUP_KEY)).toBe(
      "login failed for [setup key]",
    );
  });
});

describe("enroll this server", () => {
  let dir = "";

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("registers with a one-off setup key and deletes the key file", async () => {
    dir = mkdtempSync(path.join(tmpdir(), "netbird-node-"));
    const seen: Array<{ url: string; body: string; authorization: string }> =
      [];
    const mock = createMockCtx({
      pluginId: manifest.id,
      manifest,
      capabilities: manifest.capabilities,
      dataDir: dir,
      fetch: async (url, init) => {
        seen.push({
          url,
          body: init?.body ?? "",
          authorization: init?.headers?.Authorization ?? "",
        });
        return new Response(JSON.stringify({ key: SETUP_KEY, id: "1" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    mock.setActor("user-1");
    await mock.ctx.settings.setUser(
      "user-1",
      "apiUrl",
      "https://api.netbird.io",
    );
    await mock.ctx.settings.setUser("user-1", "token", TOKEN);

    let keyOnDisk = "";
    const spawnExit = spawnChild((child, args, stdout) => {
      expect(args.join(" ")).not.toContain(SETUP_KEY);
      expect(args.join(" ")).not.toContain(TOKEN);
      if (args[0] === "up") {
        const keyPath = args[args.indexOf("--setup-key-file") + 1] ?? "";
        keyOnDisk = readFileSync(keyPath, "utf8").trim();
        expect(keyPath.startsWith(dir)).toBe(true);
        expect(args).toContain("https://api.netbird.io:443");
      } else {
        stdout.write(
          JSON.stringify({
            daemonStatus: "Connected",
            netbirdIp: "100.64.0.8/16",
            fqdn: "termix.netbird.cloud",
            management: { connected: true },
            peers: [{ fqdn: "other.internal" }],
          }),
        );
      }
      child.emit("exit", 0);
    });

    const node = await enrollServer(mock.ctx, {}, spawnExit);
    expect(keyOnDisk).toBe(SETUP_KEY);
    expect(node).toMatchObject({
      installed: true,
      registered: true,
      connected: true,
      ip: "100.64.0.8",
      fqdn: "termix.netbird.cloud",
    });
    expect(JSON.stringify(node)).not.toContain(SETUP_KEY);
    expect(JSON.stringify(node)).not.toContain(TOKEN);
    expect(JSON.stringify(node)).not.toContain("other.internal");
    expect(readdirSync(dir).some((name) => name.startsWith("setup-key-"))).toBe(
      false,
    );
    expect(seen[0]).toMatchObject({
      url: "https://api.netbird.io/api/setup-keys",
      authorization: `Token ${TOKEN}`,
    });
    expect(JSON.parse(seen[0]?.body ?? "{}")).toMatchObject({
      type: "one-off",
      ephemeral: false,
      usage_limit: 1,
    });
    expect(await mock.ctx.settings.get("setupKey")).toBeUndefined();
  });

  it("does not put a pasted setup key in the failure or leave it on disk", async () => {
    dir = mkdtempSync(path.join(tmpdir(), "netbird-node-"));
    const mock = createMockCtx({
      pluginId: manifest.id,
      manifest,
      capabilities: manifest.capabilities,
      dataDir: dir,
    });
    mock.setActor("user-1");
    await mock.ctx.settings.setUser(
      "user-1",
      "apiUrl",
      "https://api.netbird.io",
    );

    const spawnExit = spawnChild((child, args, _stdout, stderr) => {
      const keyPath = args[args.indexOf("--setup-key-file") + 1] ?? "";
      expect(readFileSync(keyPath, "utf8").trim()).toBe(SETUP_KEY);
      stderr.write(`rejected ${SETUP_KEY}`);
      child.emit("exit", 1);
    });

    await expect(
      enrollServer(mock.ctx, { setupKey: SETUP_KEY }, spawnExit),
    ).rejects.toMatchObject({
      code: "register_failed",
      detail: "rejected [setup key]",
    });
    expect(readdirSync(dir).some((name) => name.startsWith("setup-key-"))).toBe(
      false,
    );
    expect(existsSync(dir)).toBe(true);
  });

  it("reports a missing client without calling the API", async () => {
    dir = mkdtempSync(path.join(tmpdir(), "netbird-node-"));
    let fetched = false;
    const mock = createMockCtx({
      pluginId: manifest.id,
      manifest,
      capabilities: manifest.capabilities,
      dataDir: dir,
      fetch: async () => {
        fetched = true;
        return new Response("no", { status: 500 });
      },
    });
    mock.setActor("user-1");
    const missing: NetbirdSpawn = () => {
      const child = new EventEmitter() as unknown as ChildProcess;
      queueMicrotask(() => {
        const error = new Error(
          "spawn netbird ENOENT",
        ) as NodeJS.ErrnoException;
        error.code = "ENOENT";
        child.emit("error", error);
      });
      return child;
    };

    const node = await readServerNode(mock.ctx, missing);
    expect(node.installed).toBe(false);
    await expect(
      enrollServer(mock.ctx, { setupKey: SETUP_KEY }, missing),
    ).rejects.toMatchObject({ code: "netbird_missing" });
    expect(fetched).toBe(false);
    expect(readdirSync(dir).some((name) => name.startsWith("setup-key-"))).toBe(
      false,
    );
  });
});
