import type { Router } from "express";
import type { PluginContext } from "@termix-ssh/plugin-sdk/backend";
import { registerOperations } from "./operations.js";
import { registerRoutes } from "./routes.js";
import { links } from "./tables.js";
import {
  NetbirdRequestError,
  clampPort,
  cleanUsername,
  peersUrl,
} from "./netbird.js";

export async function activate(ctx: PluginContext) {
  const linksTable = await ctx.db.define(links);
  registerRoutes(ctx.http.router<Router>(), ctx, linksTable);
  registerOperations(ctx, linksTable);

  ctx.settings.onValidate("user", (values) => {
    const errors: Record<string, string> = {};
    if (typeof values.apiUrl === "string" && values.apiUrl.trim()) {
      try {
        peersUrl(values.apiUrl);
      } catch (error) {
        errors.apiUrl =
          error instanceof NetbirdRequestError ? error.code : "invalid_api_url";
      }
    }
    if (values.sshPort !== undefined && clampPort(values.sshPort) === null) {
      errors.sshPort = "invalid_ssh_port";
    }
    if (
      values.sshUsername !== undefined &&
      cleanUsername(values.sshUsername) === null
    ) {
      errors.sshUsername = "invalid_ssh_username";
    }
    if (typeof values.token === "string" && values.token.length > 4096) {
      errors.token = "invalid_token";
    }
    return errors;
  });
}

export async function deactivate() {
  // Everything registered through ctx is disposed by core.
}
