<div align="center">

<img src="https://termix.site/img/logo.svg" width="120" alt="Termix Logo" />

<h1>NetBird</h1>

<p>Import NetBird peers as SSH hosts in <a href="https://github.com/Termix-SSH/Termix">Termix</a></p>

<p>
  <a href="https://scorecard.dev/viewer/?uri=github.com/tobiasreichel/termix-plugin-netbird"><img alt="OpenSSF Scorecard" src="https://img.shields.io/ossf-scorecard/github.com/tobiasreichel/termix-plugin-netbird?label=OpenSSF%20Scorecard&style=flat&color=F39044&labelColor=1a1a1a" /></a>
</p>

</div>

<br />

## Overview

NetBird lists peers from a NetBird management API and imports or syncs them as Termix hosts.

Each host is stored with:

- the peer's name
- the peer's NetBird IP (the overlay `ip`, not its public address)
- SSH port 22, unless you set another port before the first import
- online status from NetBird's `connected` field (the peer's connection to management)

The access token is saved as a Termix user secret. It is not written into the repository, the host, or responses sent back to the browser.

See [docs/index.md](docs/index.md) for day-to-day use.

<br />

## Install

Needs Termix 26.11.2 or newer.

1. In Termix, open **Plugins**.
2. Install this plugin from the community registry once it is listed, **or** download `netbird-1.0.0.tmxplug` from [Releases](https://github.com/tobiasreichel/termix-plugin-netbird/releases) and use **Install from file**. Install from file needs **Plugin developer mode** (Settings → General) until the plugin is in a registry.
3. Open **NetBird** from the sidebar.
4. Press **Connection**, enter the management API URL and access token, and press **Save**.
5. Press **Sync** to create or update hosts, or **Import** on one peer.

You can also set the same fields under the plugin's user settings. The token field there is a Termix secret.

The **Use NetBird** permission is granted to the built-in admin and user roles on install. Each person has their own URL and token.

<br />

## NetBird permissions

The plugin calls `GET /api/peers` on the management API with `Authorization: Token <token>`. That is the [peers list](https://docs.netbird.io/api/resources/peers) from NetBird's public API. A self-hosted management service uses the same path. If you followed NetBird's advanced install, the API may be on port `33073`.

Cloud's default URL is `https://api.netbird.io`.

The token needs to be allowed to read peers. In NetBird's [user roles](https://docs.netbird.io/manage/team/user-roles) (as documented in November 2026):

| Role          | Peers                                             | Can create a personal access token |
| ------------- | ------------------------------------------------- | ---------------------------------- |
| Owner         | Full                                              | Yes                                |
| Admin         | Full                                              | Yes                                |
| Network Admin | Read                                              | Yes                                |
| Auditor       | Read                                              | No                                 |
| User          | Only peers they own and peers they may connect to | No                                 |
| Billing Admin | No                                                | No                                 |

A personal access token has the same permissions as the user who created it. Owner, Admin and Network Admin create one under Users → their user → Access Tokens.

For a read-only token that is not tied to a person, an Owner or Admin creates a service user with the Auditor role and an access token for that service user. See [service users and tokens](https://docs.netbird.io/manage/public-api).

A User token, when that user is allowed to create one through a service user, only returns the peers that user can see. Sync then only imports those peers.

The plugin does not change NetBird. It does not need permission to create peers, setup keys or users.

<br />

## This server as a node

The Termix server has to be a NetBird peer before it can reach imported hosts. An admin registers it from the NetBird tab with **Register this server**.

The plugin ships NetBird's client and runs it in userspace, the same idea as Tailscale's userspace mode. Nothing is installed on the host, and it does not need root. **Register this server** enrolls that built-in node with a setup key, which is how a headless server joins without a browser login.

Leave the setup key blank to create a one-off key from the saved access token (the token's role must be allowed to create setup keys). Paste a key from NetBird when it cannot. The node remembers its identity after the first registration.

A build that does not include the connector falls back to `netbird up` on the machine. That needs the NetBird client installed, and the Termix user has to be able to run it.

## Connecting

A peer with NetBird SSH enabled (`ssh_enabled` on the peers API) does not accept an SSH password. Termix connects through `netbird ssh proxy` on the Termix server, which is the same hop OpenSSH uses. The NetBird client has to be installed and connected on that server. A container that is not itself a NetBird peer cannot reach the overlay.

The SSH username has to be a local account on the peer. NetBird SSH refuses root unless that peer allows it. The first connection can open a browser sign-in; Termix notifies you with the link.

Press Sync after upgrading so hosts imported by 1.0.1 pick up this login. A password or key you already set on a host is left as it is.

A peer without NetBird SSH is still imported with no password. Set the login on the host in Termix. That connection goes through the built-in node.

Online status is the peer's connection to NetBird management, shown on the host and in the peer list. Termix leaves its own TCP status check off for these hosts, because that probe only succeeds when the Termix server can route to the NetBird IP. Turn the host's status check on yourself when this server is on the network.

<br />

## Release

Cut a release from a `dev-X.Y.Z` branch with the [Release](https://github.com/tobiasreichel/termix-plugin-netbird/actions/workflows/release.yml) workflow. Stable publishes `X.Y.Z`, merges that branch into `main`, and attaches `netbird-X.Y.Z.tmxplug`. Beta publishes `X.Y.Z-beta.N`. A published release does not change, so a fix is a new version.

No secret is required. `TERMIX_PAT` is only needed when that dev branch changes `.github/workflows`. `TERMIX_PLUGIN_SIGNING_KEY` adds your own signature next to GitHub build provenance.

When that release succeeds, the [Install](https://github.com/tobiasreichel/termix-plugin-netbird/actions/workflows/install.yml) workflow downloads the package and installs it on the Termix server. It reads the `TERMIX_API_KEY` Actions secret. Plugin developer mode has to be on.

<br />

## Develop

Node 22.12 or newer (Node 24 matches the Termix plugin guide).

```bash
npm install
npm test
npm run typecheck
npm run validate
npm run build
```

To try it on a Termix server you administer, turn on Plugin developer mode, create an API key, then:

```bash
npx termix-plugin dev --server http://localhost:8080 --key tmx_your_key
```

<br />

## License

Apache License 2.0. See [LICENSE](LICENSE).
