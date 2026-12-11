import type { Router } from "express";
import type { PluginContext } from "@termix-ssh/plugin-sdk/backend";
import { registerOperations } from "./operations.js";
import { registerRoutes } from "./routes.js";
import { registerSsh } from "./ssh.js";
import { resumeEmbedded, stopEmbedded } from "./connector.js";
import { links } from "./tables.js";
import {
  NetbirdRequestError,
  clampPort,
  cleanHostname,
  cleanSetupKey,
  cleanUsername,
  peersUrl,
} from "./netbird.js";

export async function activate(ctx: PluginContext) {
  const linksTable = await ctx.db.define(links);
  registerRoutes(ctx.http.router<Router>(), ctx, linksTable);
  registerOperations(ctx, linksTable);
  registerSsh(ctx);
  void resumeEmbedded(ctx);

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
    if (typeof values.netbirdPath === "string" && values.netbirdPath.trim()) {
      const bin = values.netbirdPath.trim();
      if (bin.length > 255 || /[\0\r\n]/.test(bin) || bin.includes("..")) {
        errors.netbirdPath = "invalid_netbird_path";
      }
    }
    return errors;
  });

  ctx.settings.onValidate("admin", (values) => {
    const errors: Record<string, string> = {};
    if (typeof values.setupKey === "string" && values.setupKey.trim()) {
      if (cleanSetupKey(values.setupKey) === null) {
        errors.setupKey = "invalid_setup_key";
      }
    }
    if (typeof values.nodeHostname === "string" && values.nodeHostname.trim()) {
      if (cleanHostname(values.nodeHostname) === null) {
        errors.nodeHostname = "invalid_hostname";
      }
    }
    return errors;
  });
}

export async function deactivate() {
  await stopEmbedded();
}
