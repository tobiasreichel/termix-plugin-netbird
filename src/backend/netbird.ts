export const DEFAULT_API_URL = "https://api.netbird.io";
export const DEFAULT_SSH_PORT = 22;
export const DEFAULT_SSH_USERNAME = "root";
export const NETBIRD_FOLDER = "NetBird";

export interface NetbirdPeer {
  id: string;
  name: string;
  /** Overlay address from the management API. Empty when the peer has none. */
  ip: string;
  /** Peer to management connection, NetBird's `connected` field. */
  connected: boolean;
}

export class NetbirdRequestError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(code);
    this.name = "NetbirdRequestError";
  }
}

/** https URL of GET /api/peers, with no userinfo and no query string. */
export function peersUrl(apiUrl: string): string {
  const trimmed = apiUrl.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new NetbirdRequestError("invalid_api_url", 400);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new NetbirdRequestError("invalid_api_url", 400);
  }
  if (url.username || url.password) {
    throw new NetbirdRequestError("credentials_in_url", 400);
  }
  let path = url.pathname.replace(/\/+$/, "");
  if (path.endsWith("/api/peers")) {
    // Already the peers collection.
  } else if (path.endsWith("/api")) {
    path = `${path}/peers`;
  } else {
    path = `${path}/api/peers`;
  }
  url.pathname = path || "/api/peers";
  url.search = "";
  url.hash = "";
  return url.toString();
}

export function privateHost(apiUrl: string): string {
  return new URL(peersUrl(apiUrl)).hostname;
}

export function parsePeers(body: unknown): NetbirdPeer[] {
  if (!Array.isArray(body)) {
    throw new NetbirdRequestError("invalid_peers", 502);
  }
  const peers: NetbirdPeer[] = [];
  for (const item of body) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const id = typeof row.id === "string" ? row.id.trim() : "";
    if (!id) continue;
    const named =
      typeof row.name === "string" && row.name.trim()
        ? row.name.trim()
        : typeof row.hostname === "string" && row.hostname.trim()
          ? row.hostname.trim()
          : id;
    const ip = typeof row.ip === "string" ? hostAddress(row.ip) : "";
    peers.push({
      id: id.slice(0, 255),
      name: named.slice(0, 255),
      ip,
      connected: row.connected === true,
    });
  }
  return peers;
}

/**
 * The address Termix should dial. NetBird sometimes sends the overlay prefix
 * (`100.64.0.2/16`); the host field is the address on its own.
 */
export function hostAddress(value: string): string {
  const bare = value.trim().split("/")[0]?.trim() ?? "";
  if (!isIp(bare)) return "";
  return bare.slice(0, 64);
}

function isIp(value: string): boolean {
  const octets = value.split(".");
  if (octets.length === 4) {
    return octets.every((part) => {
      if (!/^\d{1,3}$/.test(part)) return false;
      const n = Number(part);
      return n >= 0 && n <= 255;
    });
  }
  return (
    value.includes(":") && value.length <= 45 && /^[0-9a-fA-F:]+$/.test(value)
  );
}

export function clampPort(value: unknown): number | null {
  const port = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return port;
}

export function cleanUsername(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const username = value.trim();
  if (!username || username.length > 64) return null;
  return username;
}
