import type { PluginContext } from "@termix-ssh/plugin-sdk/backend";
import { readConnection } from "./connection.js";
import { syncPeers } from "./sync.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LinksTable = any;

export function registerOperations(
  ctx: PluginContext,
  linksTable: LinksTable,
): void {
  if (typeof ctx.operations?.register !== "function") return;

  ctx.operations.register("netbird.sync", {
    run: async () => {
      const userId = ctx.currentActor() as string;
      const connection = await readConnection(ctx, userId);
      const result = await syncPeers(ctx, linksTable, connection);
      return {
        summary: `Created ${result.created}, updated ${result.updated}`,
        changed: result.created > 0 || result.updated > 0,
        data: result,
      };
    },
  });
}
