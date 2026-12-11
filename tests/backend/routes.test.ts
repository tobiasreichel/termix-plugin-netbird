import http from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import express, { type Router } from "express";
import {
  createMockCtx,
  createTestDb,
  type MockPluginContext,
  type TestDb,
} from "@termix-ssh/plugin-sdk/testing";
import type { PluginManifest } from "@termix-ssh/plugin-sdk/manifest";
import manifestJson from "../../manifest.json";
import { activate } from "../../src/backend/index.js";

const pluginDir = fileURLToPath(new URL("../..", import.meta.url));
const manifest = manifestJson as unknown as PluginManifest;

const TOKEN = "nbp_test_token";

let db: TestDb;
let mock: MockPluginContext;
let server: http.Server;
let port: number;
let requested: Array<{ url: string; authorization: string; allow: unknown }>;

const PEERS: Array<{
  id: string;
  name: string;
  ip: string;
  connection_ip?: string;
  connected: boolean;
  ssh_enabled?: boolean;
}> = [
  {
    id: "peer-1",
    name: "edge",
    ip: "100.64.0.2/16",
    connection_ip: "203.0.113.8",
    connected: true,
  },
  {
    id: "peer-2",
    name: "store",
    ip: "100.64.0.3",
    connected: false,
  },
];

beforeEach(async () => {
  requested = [];
  db = await createTestDb(pluginDir);
  db.sqlite
    .prepare("INSERT INTO users (id, username) VALUES (?, ?)")
    .run("user-1", "user-1");

  let router: Router | null = null;
  mock = createMockCtx({
    pluginId: manifest.id,
    manifest,
    sandbox: true,
    capabilities: manifest.capabilities,
    db: db.database,
    router: () => (router = express.Router()),
    permissions: ["netbird.use"],
    fetch: async (url, init) => {
      requested.push({
        url,
        authorization: init?.headers?.Authorization ?? "",
        allow: init?.allowPrivateHosts,
      });
      if (url.startsWith("https://rejected.example")) {
        return new Response("no", { status: 401 });
      }
      return new Response(JSON.stringify(PEERS), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  await activate(mock.ctx);

  const app = express();
  app.use(express.json());
  app.use((_req, _res, next) => {
    mock.setActor("user-1");
    next();
  });
  app.use((req, res, next) => router!(req, res, next));
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  port = (server.address() as AddressInfo).port;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
});

async function request(method: string, path: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: response.status, body: parsed, text };
}

async function saveConnection(apiUrl = "https://api.netbird.io") {
  return request("PUT", "/connection", {
    apiUrl,
    token: TOKEN,
    sshPort: 22,
    sshUsername: "root",
  });
}

describe("netbird connection", () => {
  it("starts unconfigured and never returns the token", async () => {
    const before = await request("GET", "/connection");
    expect(before.status).toBe(200);
    expect(before.body).toEqual({
      apiUrl: "https://api.netbird.io",
      hasToken: false,
      sshPort: 22,
      sshUsername: "root",
    });

    const saved = await saveConnection();
    expect(saved.status).toBe(200);
    expect(saved.body.hasToken).toBe(true);
    expect(saved.text).not.toContain(TOKEN);

    const after = await request("GET", "/connection");
    expect(after.text).not.toContain(TOKEN);
    expect(after.body.hasToken).toBe(true);
  });

  it("keeps a saved token when the field is omitted", async () => {
    await saveConnection();
    const again = await request("PUT", "/connection", {
      apiUrl: "https://netbird.example.com",
      sshPort: 2222,
      sshUsername: "admin",
    });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({
      apiUrl: "https://netbird.example.com",
      hasToken: true,
      sshPort: 2222,
      sshUsername: "admin",
    });
  });

  it("refuses a URL with a secret in it", async () => {
    const saved = await request("PUT", "/connection", {
      apiUrl: "https://user:secret@api.netbird.io",
      token: TOKEN,
    });
    expect(saved.status).toBe(400);
    expect(saved.body.error).toBe("credentials_in_url");
  });
});

describe("netbird peers and hosts", () => {
  it("lists peers and imports one as a host", async () => {
    await saveConnection("http://10.1.2.3:33073");
    const listed = await request("GET", "/peers");
    expect(listed.status).toBe(200);
    expect(listed.body.peers).toEqual([
      {
        id: "peer-1",
        name: "edge",
        ip: "100.64.0.2",
        connected: true,
        hostId: null,
      },
      {
        id: "peer-2",
        name: "store",
        ip: "100.64.0.3",
        connected: false,
        hostId: null,
      },
    ]);
    expect(listed.text).not.toContain(TOKEN);
    expect(requested[0]).toMatchObject({
      url: "http://10.1.2.3:33073/api/peers",
      authorization: `Token ${TOKEN}`,
      allow: ["10.1.2.3"],
    });

    const imported = await request("POST", "/import", { peerIds: ["peer-1"] });
    expect(imported.status).toBe(200);
    expect(imported.body.created).toBe(1);
    expect(imported.body.updated).toBe(0);

    const hosts = await mock.ctx.hosts.listOwned();
    expect(hosts).toHaveLength(1);
    expect(hosts[0]).toMatchObject({
      name: "edge",
      ip: "100.64.0.2",
      port: 22,
      username: "root",
      folder: "NetBird",
      authType: "none",
      statusCheckEnabled: false,
    });
    expect(await mock.ctx.settings.getHost(hosts[0].id, "peerId")).toBe(
      "peer-1",
    );
    expect(await mock.ctx.settings.getHost(hosts[0].id, "online")).toBe(true);
    expect(await mock.ctx.settings.getHost(hosts[0].id, "netbirdSsh")).toBe(
      false,
    );

    const again = await request("GET", "/peers");
    expect(again.body.peers[0].hostId).toBe(hosts[0].id);
  });

  it("sync updates the NetBird IP and online flag without a second host", async () => {
    await saveConnection();
    await request("POST", "/import", { peerIds: ["peer-2"] });
    PEERS[1].ip = "100.64.0.9";
    PEERS[1].connected = true;

    const synced = await request("POST", "/sync");
    expect(synced.body).toMatchObject({
      created: 1,
      updated: 1,
      failed: 0,
    });

    const hosts = await mock.ctx.hosts.listOwned();
    const store = hosts.find((host) => host.name === "store");
    expect(store).toMatchObject({ ip: "100.64.0.9", port: 22 });
    expect(await mock.ctx.settings.getHost(store!.id, "online")).toBe(true);
    expect(hosts).toHaveLength(2);

    PEERS[1].ip = "100.64.0.3";
    PEERS[1].connected = false;
  });

  it("imports a NetBird SSH peer through the netbird login", async () => {
    PEERS[0].ssh_enabled = true;
    await saveConnection();
    const imported = await request("POST", "/import", { peerIds: ["peer-1"] });
    expect(imported.status).toBe(200);

    const hosts = await mock.ctx.hosts.listOwned();
    expect(hosts[0]).toMatchObject({
      name: "edge",
      authType: "netbird",
    });
    expect(await mock.ctx.settings.getHost(hosts[0].id, "netbirdSsh")).toBe(
      true,
    );

    await mock.ctx.hosts.update(hosts[0].id, { authType: "password" });
    PEERS[0].ssh_enabled = true;
    await request("POST", "/sync");
    const kept = (await mock.ctx.hosts.listOwned()).find(
      (host) => host.name === "edge",
    );
    expect(kept?.authType).toBe("password");
    expect(await mock.ctx.settings.getHost(hosts[0].id, "netbirdSsh")).toBe(
      false,
    );
    delete PEERS[0].ssh_enabled;
  });

  it("skips a peer with no overlay address", async () => {
    PEERS.push({
      id: "peer-3",
      name: "bare",
      ip: "",
      connected: true,
    });
    await saveConnection();
    const synced = await request("POST", "/sync");
    expect(synced.body.skipped).toBe(1);
    expect(synced.body.created).toBe(2);
    PEERS.pop();
  });

  it("refuses to register the server without the node permission", async () => {
    const response = await request("POST", "/node", {
      setupKey: "EXAMPLE-SETUP-KEY",
    });
    expect(response.status).toBe(403);
    expect(response.text).not.toContain("EXAMPLE-SETUP-KEY");
  });

  it("reports a missing token and a rejected token", async () => {
    const missing = await request("GET", "/peers");
    expect(missing.status).toBe(400);
    expect(missing.body.error).toBe("not_configured");

    await saveConnection("https://rejected.example");
    const rejected = await request("GET", "/peers");
    expect(rejected.status).toBe(401);
    expect(rejected.body.error).toBe("not_authenticated");
    expect(rejected.text).not.toContain(TOKEN);
  });
});

describe("sync operation", () => {
  it("runs the same sync as the route", async () => {
    await saveConnection();
    mock.setActor("user-1");
    const outcome = await mock.ctx.operations.run("netbird.sync");
    expect(outcome.status).toBe("success");
    expect(outcome.changed).toBe(true);
    expect(await mock.ctx.hosts.listOwned()).toHaveLength(2);
  });
});
