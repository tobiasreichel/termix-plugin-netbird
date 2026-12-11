import { and, eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type {
  PluginContext,
  PluginHostRecord,
} from "@termix-ssh/plugin-sdk/backend";
import type { StoredConnection } from "./connection.js";
import { requireToken } from "./connection.js";
import {
  NETBIRD_FOLDER,
  NETBIRD_SSH_SETTING,
  NetbirdRequestError,
  type NetbirdPeer,
  loginForPeer,
  parsePeers,
  peersUrl,
  privateHost,
} from "./netbird.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LinksTable = any;

export interface SyncResult {
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  errors: string[];
}

interface LinkRow {
  id: number;
  userId: string;
  peerId: string;
  hostId: number;
}

const EMPTY: SyncResult = {
  created: 0,
  updated: 0,
  skipped: 0,
  failed: 0,
  errors: [],
};

export async function listPeers(
  ctx: PluginContext,
  connection: StoredConnection,
): Promise<NetbirdPeer[]> {
  const token = requireToken(connection);
  const url = peersUrl(connection.apiUrl);
  let response: Response;
  try {
    response = await ctx.fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Token ${token}`,
      },
      timeoutMs: 20_000,
      allowPrivateHosts: [privateHost(connection.apiUrl)],
    });
  } catch (error) {
    const code = error instanceof Error ? error.name : "error";
    ctx.log.warn(`NetBird peers request failed (${code})`);
    throw new NetbirdRequestError("netbird_unreachable", 502);
  }

  if (response.status === 401) {
    throw new NetbirdRequestError("not_authenticated", 401);
  }
  if (response.status === 403) {
    throw new NetbirdRequestError("forbidden", 403);
  }
  if (!response.ok) {
    ctx.log.warn(`NetBird peers request was refused (${response.status})`);
    throw new NetbirdRequestError("netbird_error", 502);
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new NetbirdRequestError("invalid_peers", 502);
  }
  return parsePeers(body);
}

export async function syncPeers(
  ctx: PluginContext,
  linksTable: LinksTable,
  connection: StoredConnection,
  peerIds?: string[],
): Promise<SyncResult> {
  const peers = await listPeers(ctx, connection);
  const wanted =
    peerIds === undefined
      ? peers
      : peers.filter((peer) => peerIds.includes(peer.id));
  const result: SyncResult = { ...EMPTY, errors: [] };

  if (peerIds) {
    const found = new Set(wanted.map((peer) => peer.id));
    for (const id of peerIds) {
      if (!found.has(id)) {
        result.failed += 1;
        result.errors.push(`peer_not_found:${id.slice(0, 255)}`);
      }
    }
  }

  const userId = ctx.currentActor() as string;
  const db = await ctx.db.client<BetterSQLite3Database>();
  const links = (await db
    .select()
    .from(linksTable)
    .where(eq(linksTable.userId, userId))) as LinkRow[];
  const linkByPeer = new Map(links.map((link) => [link.peerId, link]));
  const ownedHosts = await ctx.hosts.listOwned();
  const ownedIds = new Set(ownedHosts.map((host) => host.id));

  let folderReady = false;
  for (const peer of wanted) {
    if (!peer.ip) {
      result.skipped += 1;
      result.errors.push(`no_ip:${peer.name}`);
      continue;
    }
    try {
      const link = linkByPeer.get(peer.id);
      const linked = link && ownedIds.has(link.hostId) ? link.hostId : null;
      const existing =
        linked ??
        ownedHosts.find((host) => ownsPeer(host, peer.ip))?.id ??
        null;
      if (existing === null) {
        if (!folderReady) {
          folderReady = true;
          try {
            await ctx.hosts.folders.ensure(NETBIRD_FOLDER, {
              icon: "Waypoints",
            });
          } catch (error) {
            ctx.log.warn(
              `NetBird folder was not prepared (${failureText(error)})`,
            );
          }
        }
        const login = loginForPeer(peer, null);
        const created = await ctx.hosts.create({
          name: peer.name,
          ip: peer.ip,
          port: connection.sshPort,
          username: connection.sshUsername,
          authType: login.authType,
          folder: NETBIRD_FOLDER,
          tags: ["netbird"],
          enableSsh: true,
          statusCheckEnabled: false,
        });
        await remember(
          ctx,
          db,
          linksTable,
          userId,
          peer,
          created.id,
          link,
          login.proxy,
        );
        ownedIds.add(created.id);
        ownedHosts.push(created);
        result.created += 1;
      } else {
        const current = ownedHosts.find((host) => host.id === existing);
        const login = loginForPeer(peer, current?.authType);
        const updated = await ctx.hosts.update(existing, {
          name: peer.name,
          ip: peer.ip,
          authType: login.authType,
        });
        if (!updated) {
          result.failed += 1;
          result.errors.push(`host_missing:${peer.name}`);
          continue;
        }
        const known = ownedHosts.findIndex((host) => host.id === updated.id);
        if (known >= 0) ownedHosts[known] = updated;
        await remember(
          ctx,
          db,
          linksTable,
          userId,
          peer,
          updated.id,
          link,
          login.proxy,
        );
        result.updated += 1;
      }
    } catch (error) {
      result.failed += 1;
      const detail = failureText(error);
      result.errors.push(`${peer.name}: ${detail}`);
      ctx.log.warn(`NetBird host sync failed for ${peer.id} (${detail})`);
    }
  }

  if (result.created > 0 || result.updated > 0) {
    await ctx.db.persist();
  }
  return result;
}

function ownsPeer(host: PluginHostRecord, ip: string): boolean {
  const tags = (host.tags ?? "")
    .split(",")
    .map((tag) => tag.trim().toLowerCase());
  const address = host.ip.split("/")[0]?.trim();
  return (
    address === ip &&
    (tags.includes("netbird") || host.folder === NETBIRD_FOLDER)
  );
}

function failureText(error: unknown): string {
  const message = error instanceof Error ? error.message : "error";
  return message.replace(/\s+/g, " ").slice(0, 160);
}

async function stamp(
  ctx: PluginContext,
  peer: NetbirdPeer,
  host: PluginHostRecord,
  proxy: boolean,
): Promise<void> {
  await ctx.settings.setHost(host.id, "enabled", true);
  await ctx.settings.setHost(host.id, "peerId", peer.id);
  await ctx.settings.setHost(host.id, "online", peer.connected);
  await ctx.settings.setHost(host.id, NETBIRD_SSH_SETTING, proxy);
}

async function remember(
  ctx: PluginContext,
  db: BetterSQLite3Database,
  linksTable: LinksTable,
  userId: string,
  peer: NetbirdPeer,
  hostId: number,
  previous: LinkRow | undefined,
  proxy: boolean,
): Promise<void> {
  const now = new Date().toISOString();
  if (previous) {
    await db
      .update(linksTable)
      .set({ hostId, updatedAt: now })
      .where(
        and(eq(linksTable.id, previous.id), eq(linksTable.userId, userId)),
      );
  } else {
    await db.insert(linksTable).values({
      userId,
      peerId: peer.id,
      hostId,
      createdAt: now,
      updatedAt: now,
    });
  }
  try {
    await stamp(ctx, peer, { id: hostId } as PluginHostRecord, proxy);
  } catch (error) {
    ctx.log.warn(
      `NetBird host settings were not saved for ${peer.id} (${failureText(error)})`,
    );
  }
}

export async function linkedHostIds(
  ctx: PluginContext,
  linksTable: LinksTable,
): Promise<Map<string, number>> {
  const userId = ctx.currentActor() as string;
  const db = await ctx.db.client<BetterSQLite3Database>();
  const rows = (await db
    .select()
    .from(linksTable)
    .where(eq(linksTable.userId, userId))) as LinkRow[];
  return new Map(rows.map((row) => [row.peerId, row.hostId]));
}
