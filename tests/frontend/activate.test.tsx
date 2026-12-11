import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import {
  renderWithApp,
  type RenderedPluginApp,
} from "@termix-ssh/plugin-sdk/testing";
import type { PluginManifest } from "@termix-ssh/plugin-sdk/manifest";
import * as plugin from "../../src/frontend/index";
import manifestJson from "../../manifest.json";
import locales from "../../locales/en.json";

const manifest = manifestJson as unknown as PluginManifest;

let rendered: RenderedPluginApp | null = null;

afterEach(async () => {
  await rendered?.deactivate();
  rendered = null;
});

function apiFor(hasToken: boolean) {
  return {
    get: vi.fn(async (url: string) => {
      if (url === "/node") {
        return {
          data: {
            installed: false,
            registered: false,
            connected: false,
            daemonStatus: null,
            ip: null,
            fqdn: null,
            hasSetupKey: false,
          },
        };
      }
      if (url === "/connection") {
        return {
          data: {
            apiUrl: "https://api.netbird.io",
            hasToken,
            sshPort: 22,
            sshUsername: "root",
          },
        };
      }
      return {
        data: {
          peers: [
            {
              id: "peer-1",
              name: "edge",
              ip: "100.64.0.2",
              connected: true,
              hostId: null,
            },
          ],
        },
      };
    }),
  };
}

describe("netbird activate", () => {
  it("registers the rail item and tab", async () => {
    rendered = await renderWithApp(plugin, { manifest, locales });
    expect(rendered.registered.tabs()).toEqual(["netbird"]);
    expect(rendered.registered.railItems()).toEqual([
      expect.objectContaining({
        id: "netbird",
        permission: "netbird.use",
      }),
    ]);
  });

  it("lists a peer with its NetBird IP and online status", async () => {
    rendered = await renderWithApp(plugin, {
      manifest,
      locales,
      api: apiFor(true) as never,
    });
    rendered.renderTab("netbird", { isVisible: true });
    expect(await screen.findByText("edge")).toBeTruthy();
    expect(screen.getByText("100.64.0.2")).toBeTruthy();
    expect(screen.getByText(locales.status.online)).toBeTruthy();
    expect(screen.getByText(locales.node.title)).toBeTruthy();
    expect(screen.getByText(locales.node.notInstalled)).toBeTruthy();
  });

  it("asks for a connection when no token is saved", async () => {
    rendered = await renderWithApp(plugin, {
      manifest,
      locales,
      api: apiFor(false) as never,
    });
    rendered.renderTab("netbird", { isVisible: true });
    expect(await screen.findByText(locales.tab.notConfigured)).toBeTruthy();
    fireEvent.click(
      screen.getAllByRole("button", { name: locales.tab.connection })[0],
    );
    expect(await screen.findByText(locales.form.title)).toBeTruthy();
  });
});
