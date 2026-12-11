import { EventEmitter, PassThrough } from "node:stream";
import { createServer } from "node:net";
import type { ChildProcess } from "node:child_process";
import { describe, expect, it } from "vitest";
import { createMockCtx } from "@termix-ssh/plugin-sdk/testing";
import type { PluginManifest } from "@termix-ssh/plugin-sdk/manifest";
import manifestJson from "../../manifest.json";
import {
  netbirdAuthProvider,
  netbirdTransport,
  type NetbirdSpawn,
} from "../../src/backend/ssh.js";
import { setEmbeddedAddressForTests } from "../../src/backend/connector.js";

const manifest = manifestJson as unknown as PluginManifest;

function fakeProcess() {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const state = { killed: false };
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr,
    exitCode: null,
    kill() {
      state.killed = true;
      return true;
    },
  }) as unknown as ChildProcess;
  Object.defineProperty(child, "killed", {
    get: () => state.killed,
  });
  return { child, stdin, stdout, stderr };
}

describe("netbird ssh auth", () => {
  it("accepts the proxy host key and sends no password", async () => {
    const provider = netbirdAuthProvider();
    const config: Record<string, unknown> = {
      password: "secret",
      tryKeyboard: true,
      hostVerifier: () => false,
    };
    const outcome = await provider.prepare(
      config,
      { id: 1, ip: "100.64.0.2", port: 22, username: "tobias" },
      {} as never,
    );
    expect(outcome).toEqual({ status: "ready" });
    expect(config.password).toBeUndefined();
    expect(config.tryKeyboard).toBe(false);
    expect(typeof config.hostVerifier).toBe("function");
    expect(
      (config.hostVerifier as (key: Buffer) => boolean)(Buffer.from("key")),
    ).toBe(true);
    const options = await provider.connectOptions!(
      { id: 1, ip: "100.64.0.2", port: 22, username: "tobias" },
      "terminal",
    );
    expect(options.readyTimeout).toBeGreaterThan(60_000);
  });
});

describe("netbird ssh transport", () => {
  it("claims only a host marked as NetBird SSH", async () => {
    const mock = createMockCtx({
      pluginId: manifest.id,
      manifest,
      capabilities: manifest.capabilities,
    });
    mock.setActor("user-1");
    const transport = netbirdTransport(mock.ctx);
    expect(await transport.claims(4)).toBe(false);

    const host = await mock.ctx.hosts.create({
      name: "edge",
      ip: "100.64.0.2",
      port: 22,
      username: "tobias",
      authType: "netbird",
    });
    await mock.ctx.settings.setHost(host.id, "netbirdSsh", true);
    expect(await transport.claims(host.id)).toBe(true);

    await mock.ctx.hosts.update(host.id, { authType: "password" });
    expect(await transport.claims(host.id)).toBe(false);
  });

  it("starts netbird ssh proxy and carries bytes both ways", async () => {
    const mock = createMockCtx({
      pluginId: manifest.id,
      manifest,
      capabilities: manifest.capabilities,
    });
    mock.setActor("user-1");
    const { child, stdin, stdout, stderr } = fakeProcess();
    const calls: Array<{ file: string; args: readonly string[] }> = [];
    const spawnImpl: NetbirdSpawn = (file, args) => {
      calls.push({ file, args });
      queueMicrotask(() => child.emit("spawn"));
      return child;
    };
    const transport = netbirdTransport(mock.ctx, spawnImpl);
    const stream = await transport.open({
      id: 7,
      ip: "100.64.0.2",
      port: 22,
    });

    expect(calls).toEqual([
      { file: "netbird", args: ["ssh", "proxy", "100.64.0.2", "22"] },
    ]);

    const written = new Promise<Buffer>((resolve) => {
      stdin.once("data", (chunk: Buffer) => resolve(chunk));
    });
    stream.write(Buffer.from("SSH"));
    expect((await written).toString()).toBe("SSH");

    const read = new Promise<Buffer>((resolve) => {
      stream.once("data", (chunk: Buffer) => resolve(chunk));
    });
    stdout.write(Buffer.from("banner"));
    expect((await read).toString()).toBe("banner");

    stderr.write(
      "SSH authentication required.\nhttps://login.example/device?code=abc\n",
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(mock.notifications).toEqual([
      expect.objectContaining({
        notification: expect.objectContaining({
          link: { url: "https://login.example/device?code=abc" },
        }),
      }),
    ]);
    expect(mock.notifications[0]?.notification.body).not.toContain("tmx_");
  });

  it("says when the NetBird client is missing", async () => {
    const mock = createMockCtx({
      pluginId: manifest.id,
      manifest,
      capabilities: manifest.capabilities,
    });
    const { child } = fakeProcess();
    const spawnImpl: NetbirdSpawn = () => {
      queueMicrotask(() => {
        const error = new Error(
          "spawn netbird ENOENT",
        ) as NodeJS.ErrnoException;
        error.code = "ENOENT";
        child.emit("error", error);
      });
      return child;
    };
    const transport = netbirdTransport(mock.ctx, spawnImpl);
    await expect(
      transport.open({ id: 1, ip: "100.64.0.2", port: 22 }),
    ).rejects.toThrow(/not installed on the Termix server/);
  });

  it("refuses an address that is not an overlay IP", async () => {
    const mock = createMockCtx({
      pluginId: manifest.id,
      manifest,
      capabilities: manifest.capabilities,
    });
    let spawned = false;
    const spawnImpl: NetbirdSpawn = () => {
      spawned = true;
      return fakeProcess().child;
    };
    const transport = netbirdTransport(mock.ctx, spawnImpl);
    await expect(
      transport.open({ id: 1, ip: "edge;rm", port: 22 }),
    ).rejects.toThrow(/overlay address/);
    expect(spawned).toBe(false);
  });

  it("carries a password login through the built-in connector", async () => {
    const mock = createMockCtx({
      pluginId: manifest.id,
      manifest,
      capabilities: manifest.capabilities,
    });
    mock.setActor("user-1");
    const host = await mock.ctx.hosts.create({
      name: "edge",
      ip: "100.64.0.2",
      port: 22,
      username: "tobias",
      authType: "password",
    });
    await mock.ctx.settings.setHost(host.id, "peerId", "peer-1");

    const server = createServer((socket) => {
      let buf = Buffer.alloc(0);
      let ready = false;
      socket.on("data", (chunk: Buffer) => {
        if (ready) {
          socket.write(chunk);
          return;
        }
        buf = Buffer.concat([buf, chunk]);
        const nl = buf.indexOf(0x0a);
        if (nl < 0) return;
        ready = true;
        socket.write("OK\n");
        const rest = buf.subarray(nl + 1);
        if (rest.length > 0) socket.write(rest);
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    setEmbeddedAddressForTests(port);
    try {
      const transport = netbirdTransport(mock.ctx, () => {
        throw new Error("system netbird should not be spawned");
      });
      expect(await transport.claims(host.id)).toBe(true);
      const stream = await transport.open({
        id: host.id,
        ip: "100.64.0.2",
        port: 22,
      });
      const read = new Promise<Buffer>((resolve) => {
        stream.once("data", (chunk: Buffer) => resolve(chunk));
      });
      stream.write(Buffer.from("SSH"));
      expect((await read).toString()).toBe("SSH");
      stream.destroy();
    } finally {
      setEmbeddedAddressForTests(null);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
