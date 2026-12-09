import type { PluginContext } from "@termix-ssh/plugin-sdk/backend";
import {
  DEFAULT_API_URL,
  DEFAULT_SSH_PORT,
  DEFAULT_SSH_USERNAME,
  NetbirdRequestError,
  clampPort,
  cleanUsername,
  peersUrl,
} from "./netbird.js";

export interface ConnectionInput {
  apiUrl?: unknown;
  token?: unknown;
  sshPort?: unknown;
  sshUsername?: unknown;
}

export interface ConnectionView {
  apiUrl: string;
  hasToken: boolean;
  sshPort: number;
  sshUsername: string;
}

export interface StoredConnection extends ConnectionView {
  token: string | null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export async function readConnection(
  ctx: PluginContext,
  userId: string,
): Promise<StoredConnection> {
  const apiUrl =
    asString(await ctx.settings.getUser(userId, "apiUrl")) || DEFAULT_API_URL;
  const token = asString(await ctx.settings.getUser(userId, "token"));
  const sshPort =
    clampPort(await ctx.settings.getUser(userId, "sshPort")) ??
    DEFAULT_SSH_PORT;
  const sshUsername =
    cleanUsername(await ctx.settings.getUser(userId, "sshUsername")) ??
    DEFAULT_SSH_USERNAME;
  return {
    apiUrl,
    token: token || null,
    hasToken: token.length > 0,
    sshPort,
    sshUsername,
  };
}

export function toView(connection: StoredConnection): ConnectionView {
  return {
    apiUrl: connection.apiUrl,
    hasToken: connection.hasToken,
    sshPort: connection.sshPort,
    sshUsername: connection.sshUsername,
  };
}

export async function writeConnection(
  ctx: PluginContext,
  userId: string,
  input: ConnectionInput,
): Promise<StoredConnection> {
  const current = await readConnection(ctx, userId);
  const apiUrl =
    input.apiUrl === undefined ? current.apiUrl : asString(input.apiUrl);
  if (!apiUrl) {
    throw new NetbirdRequestError("invalid_api_url", 400);
  }
  // Rejects a bad scheme, userinfo, or a value that is not a URL.
  peersUrl(apiUrl);

  const sshPort =
    input.sshPort === undefined ? current.sshPort : clampPort(input.sshPort);
  if (sshPort === null) {
    throw new NetbirdRequestError("invalid_ssh_port", 400);
  }
  const sshUsername =
    input.sshUsername === undefined
      ? current.sshUsername
      : cleanUsername(input.sshUsername);
  if (!sshUsername) {
    throw new NetbirdRequestError("invalid_ssh_username", 400);
  }

  await ctx.settings.setUser(userId, "apiUrl", apiUrl);
  await ctx.settings.setUser(userId, "sshPort", sshPort);
  await ctx.settings.setUser(userId, "sshUsername", sshUsername);

  if (input.token !== undefined) {
    const token = asString(input.token);
    if (token.length > 4096) {
      throw new NetbirdRequestError("invalid_token", 400);
    }
    // An empty token clears the saved secret. Omitting the field keeps it.
    await ctx.settings.setUser(userId, "token", token || null);
  }

  return readConnection(ctx, userId);
}

export function requireToken(connection: StoredConnection): string {
  if (!connection.token) {
    throw new NetbirdRequestError("not_configured", 400);
  }
  return connection.token;
}
