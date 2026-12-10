import { describe, expect, it } from "vitest";
import {
  NetbirdRequestError,
  clampPort,
  cleanUsername,
  hostAddress,
  parsePeers,
  peersUrl,
  privateHost,
} from "../../src/backend/netbird.js";

describe("peers URL", () => {
  it("adds /api/peers to a management origin", () => {
    expect(peersUrl("https://api.netbird.io")).toBe(
      "https://api.netbird.io/api/peers",
    );
    expect(peersUrl("https://netbird.example.com:33073/")).toBe(
      "https://netbird.example.com:33073/api/peers",
    );
  });

  it("does not duplicate an /api prefix", () => {
    expect(peersUrl("https://api.netbird.io/api")).toBe(
      "https://api.netbird.io/api/peers",
    );
    expect(peersUrl("https://api.netbird.io/api/peers")).toBe(
      "https://api.netbird.io/api/peers",
    );
  });

  it("drops a query string so a token cannot ride on the URL", () => {
    expect(peersUrl("https://api.netbird.io/api/peers?token=secret")).toBe(
      "https://api.netbird.io/api/peers",
    );
  });

  it("refuses userinfo and non-http URLs", () => {
    expect(() => peersUrl("https://user:secret@api.netbird.io")).toThrow(
      NetbirdRequestError,
    );
    expect(() => peersUrl("file:///etc/passwd")).toThrow(NetbirdRequestError);
    expect(() => peersUrl("not a url")).toThrow(NetbirdRequestError);
  });

  it("names the host a private management API is allowed to reach", () => {
    expect(privateHost("http://10.1.2.3:33073")).toBe("10.1.2.3");
  });
});

describe("parse peers", () => {
  it("keeps the overlay IP and the management connection flag", () => {
    const peers = parsePeers([
      {
        id: "peer-1",
        name: "edge",
        ip: "100.64.0.2",
        connection_ip: "203.0.113.8",
        connected: true,
      },
      { id: "peer-2", hostname: "lab", ip: "", connected: false },
    ]);
    expect(peers).toEqual([
      { id: "peer-1", name: "edge", ip: "100.64.0.2", connected: true },
      { id: "peer-2", name: "lab", ip: "", connected: false },
    ]);
  });

  it("drops a prefix so the host address is the overlay IP", () => {
    expect(hostAddress("100.64.0.2/16")).toBe("100.64.0.2");
    expect(hostAddress("100.64.0.2")).toBe("100.64.0.2");
    expect(hostAddress("not-an-ip")).toBe("");
    const peers = parsePeers([
      { id: "peer-1", name: "edge", ip: "100.64.0.2/16", connected: true },
    ]);
    expect(peers[0]?.ip).toBe("100.64.0.2");
  });

  it("refuses a body that is not a list", () => {
    expect(() => parsePeers({ peers: [] })).toThrow(NetbirdRequestError);
  });
});

describe("ssh defaults", () => {
  it("accepts port 22 and a short username", () => {
    expect(clampPort(22)).toBe(22);
    expect(clampPort(0)).toBeNull();
    expect(clampPort(70000)).toBeNull();
    expect(cleanUsername(" root ")).toBe("root");
    expect(cleanUsername("")).toBeNull();
  });
});
