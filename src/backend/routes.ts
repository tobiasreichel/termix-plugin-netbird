import type { Request, Response, Router } from "express";
import type { PluginContext } from "@termix-ssh/plugin-sdk/backend";
import {
  readConnection,
  toView,
  writeConnection,
  type ConnectionInput,
} from "./connection.js";
import { enrollServer, readServerNode } from "./node.js";
import { NetbirdRequestError } from "./netbird.js";
import { linkedHostIds, listPeers, syncPeers } from "./sync.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LinksTable = any;

export function registerRoutes(
  router: Router,
  ctx: PluginContext,
  linksTable: LinksTable,
): void {
  router.use(ctx.rbac.require("use") as never);

  const actor = () => ctx.currentActor() as string;

  function fail(res: Response, error: unknown) {
    if (error instanceof NetbirdRequestError) {
      return res.status(error.status).json({
        error: error.code,
        ...(error.detail ? { detail: error.detail } : {}),
      });
    }
    const code = error instanceof Error ? error.name : "error";
    ctx.log.warn(`NetBird route failed (${code})`);
    return res.status(500).json({ error: "internal" });
  }

  /**
   * @openapi
   * /plugin-api/netbird/connection:
   *   get:
   *     summary: Show the signed-in user's NetBird connection, without the token
   *     tags:
   *       - NetBird
   *     responses:
   *       200:
   *         description: API URL, whether a token is saved, SSH port and username
   */
  router.get("/connection", async (_req: Request, res: Response) => {
    const connection = await readConnection(ctx, actor());
    res.json(toView(connection));
  });

  /**
   * @openapi
   * /plugin-api/netbird/connection:
   *   put:
   *     summary: Save the signed-in user's NetBird API URL, token and SSH defaults
   *     tags:
   *       - NetBird
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               apiUrl:
   *                 type: string
   *               token:
   *                 type: string
   *                 description: Omit to keep the saved token. An empty string clears it.
   *               sshPort:
   *                 type: integer
   *               sshUsername:
   *                 type: string
   *     responses:
   *       200:
   *         description: Saved connection, without the token
   *       400:
   *         description: Invalid URL, port, username or token
   */
  router.put("/connection", async (req: Request, res: Response) => {
    try {
      const saved = await writeConnection(
        ctx,
        actor(),
        (req.body ?? {}) as ConnectionInput,
      );
      res.json(toView(saved));
    } catch (error) {
      fail(res, error);
    }
  });

  /**
   * @openapi
   * /plugin-api/netbird/peers:
   *   get:
   *     summary: List NetBird peers for the signed-in user
   *     tags:
   *       - NetBird
   *     responses:
   *       200:
   *         description: Peers with name, NetBird IP, online status and linked host id
   *       400:
   *         description: No access token saved
   *       401:
   *         description: NetBird rejected the token
   *       403:
   *         description: The token cannot read peers
   *       502:
   *         description: NetBird could not be reached or returned an unexpected body
   */
  router.get("/peers", async (_req: Request, res: Response) => {
    try {
      const connection = await readConnection(ctx, actor());
      const peers = await listPeers(ctx, connection);
      const links = await linkedHostIds(ctx, linksTable);
      res.json({
        peers: peers.map((peer) => ({
          id: peer.id,
          name: peer.name,
          ip: peer.ip,
          connected: peer.connected,
          hostId: links.get(peer.id) ?? null,
        })),
      });
    } catch (error) {
      fail(res, error);
    }
  });

  /**
   * @openapi
   * /plugin-api/netbird/sync:
   *   post:
   *     summary: Create or update a Termix host for every NetBird peer
   *     tags:
   *       - NetBird
   *     responses:
   *       200:
   *         description: How many hosts were created, updated, skipped or failed
   *       400:
   *         description: No access token saved
   *       401:
   *         description: NetBird rejected the token
   *       403:
   *         description: The token cannot read peers
   *       502:
   *         description: NetBird could not be reached
   */
  router.post("/sync", async (_req: Request, res: Response) => {
    try {
      const connection = await readConnection(ctx, actor());
      const result = await syncPeers(ctx, linksTable, connection);
      res.json(result);
    } catch (error) {
      fail(res, error);
    }
  });

  /**
   * @openapi
   * /plugin-api/netbird/import:
   *   post:
   *     summary: Import the chosen NetBird peers as Termix hosts
   *     tags:
   *       - NetBird
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - peerIds
   *             properties:
   *               peerIds:
   *                 type: array
   *                 items:
   *                   type: string
   *     responses:
   *       200:
   *         description: How many hosts were created, updated, skipped or failed
   *       400:
   *         description: Missing peer ids, or no access token saved
   */
  router.post("/import", async (req: Request, res: Response) => {
    const peerIds = Array.isArray(req.body?.peerIds)
      ? req.body.peerIds.filter(
          (id: unknown): id is string =>
            typeof id === "string" && id.trim() !== "",
        )
      : null;
    if (!peerIds || peerIds.length === 0) {
      return res.status(400).json({ error: "peer_ids_required" });
    }
    if (peerIds.length > 100) {
      return res.status(400).json({ error: "too_many_peers" });
    }
    try {
      const connection = await readConnection(ctx, actor());
      const result = await syncPeers(ctx, linksTable, connection, peerIds);
      res.json(result);
    } catch (error) {
      fail(res, error);
    }
  });

  /**
   * @openapi
   * /plugin-api/netbird/node:
   *   get:
   *     summary: Whether this Termix server is registered as a NetBird node
   *     tags:
   *       - NetBird
   *     responses:
   *       200:
   *         description: Local client status, without setup keys or peer secrets
   */
  router.get("/node", async (_req: Request, res: Response) => {
    try {
      res.json(await readServerNode(ctx));
    } catch (error) {
      fail(res, error);
    }
  });

  /**
   * @openapi
   * /plugin-api/netbird/node:
   *   post:
   *     summary: Register this Termix server as a NetBird node
   *     tags:
   *       - NetBird
   *     requestBody:
   *       required: false
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               setupKey:
   *                 type: string
   *                 description: Omit to create a one-off key from the saved access token, or to reuse a saved key.
   *               hostname:
   *                 type: string
   *     responses:
   *       200:
   *         description: Local client status after registration
   *       400:
   *         description: Missing client, or the setup key or hostname is invalid
   *       403:
   *         description: The caller cannot register this server, or the token cannot create a setup key
   */
  router.post("/node", async (req: Request, res: Response) => {
    if (!(await ctx.rbac.has("node"))) {
      return res.status(403).json({ error: "forbidden" });
    }
    try {
      const body = (req.body ?? {}) as {
        setupKey?: unknown;
        hostname?: unknown;
      };
      res.json(
        await enrollServer(ctx, {
          setupKey: body.setupKey,
          hostname: body.hostname,
        }),
      );
    } catch (error) {
      fail(res, error);
    }
  });
}
