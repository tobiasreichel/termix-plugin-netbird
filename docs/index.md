NetBird lists the peers in a NetBird network and imports them as Termix SSH hosts. Each host gets the peer's name, its NetBird IP, SSH port 22 unless you change it first, and the peer's online status.

## Turn it on

1. Install NetBird from the Plugins tab, or install a `.tmxplug` from a release while Plugin developer mode is on.
2. Open **NetBird** from the sidebar.
3. Press **Connection**. Enter the management API URL and an access token, then **Save**.

Using the tab needs the **Use NetBird** permission, which admins and users get by default. Each person saves their own URL and token.

## Import and sync

**Sync** creates a host for every peer that has a NetBird IP, and updates hosts you already imported. **Import** on a row does that for one peer.

The first import sets:

- Name, from the peer name
- IP, the NetBird overlay address (`ip`), not the peer's public address
- SSH port, 22 unless you changed **SSH port** before the import
- SSH username, `root` unless you changed **SSH username** before the import
- Online, whether the peer is connected to NetBird management

A later sync updates the name, the NetBird IP and the online flag. It leaves the SSH port and username alone, so a change you make on the host stays.

The access token is a Termix user secret. The browser is not sent it again after you save it. Termix calls NetBird with `Authorization: Token` and does not put the token in the URL.

## Reachability

Online here means the peer is connected to NetBird (`connected` on the peers API). Termix does not turn on its own port check for these hosts, because that check only works when this Termix server can route to the NetBird IP. Turn status checks on for a host if this server is on the NetBird network and you want that probe too.

SSH to an imported host also needs a path to that NetBird IP, from the Termix server or from a desktop app that is itself a peer. Set the SSH password or key on the host in Termix. NetBird does not provide those.

## Token

Create the token in NetBird under Users. Cloud management is `https://api.netbird.io`. A self-hosted management URL works too, including port `33073` when that is how you published the API.

The token needs permission to list peers. Read [the README](../README.md) for which NetBird roles can do that.
