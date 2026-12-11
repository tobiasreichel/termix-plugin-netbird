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

A later sync updates the name, the NetBird IP and the online flag. It leaves the SSH port and username alone, so a change you make on the host stays. It also switches the login to NetBird SSH when the peer has that turned on, unless you already set a password or a key on the host.

The access token is a Termix user secret. The browser is not sent it again after you save it. Termix calls NetBird with `Authorization: Token` and does not put the token in the URL.

## This server as a node

Termix reaches NetBird peers from the machine it runs on, so that machine has to be a NetBird node. The plugin includes NetBird's client and runs it in userspace. That is the same approach as Tailscale's userspace networking: the node lives in the plugin, it does not need root, and it does not add an address to the host. On a server there is no browser login, so registration uses a [setup key](https://docs.netbird.io/manage/peers/register-machines-using-setup-keys).

As an admin, open **NetBird** and press **Register this server**.

- Leave the setup key blank to create a one-off key from the saved access token. The token needs to be allowed to create setup keys (Owner or Admin).
- Paste a setup key when the token cannot create one. Create that key in NetBird under Settings → Setup Keys, or from Peers → Add Peer.

The key is stored as a server secret when you paste one. It is handed to the connector through a file that is deleted once the connector has read it. The connector keeps its own identity after that, so the next start of Termix joins again without a new key.

The node uses the same management service as the API URL. An API on port `33073` is registered against port `443` on that host, which is how a split self-hosted install is laid out. Cloud stays `https://api.netbird.io:443`.

SSH to an imported host with a password or a key goes through this node. A peer that uses NetBird SSH still needs the NetBird client installed on the Termix server, because that login is a user session (`netbird ssh proxy`), not the server's node.

A package built without the connector falls back to `netbird up`. That needs the client on the machine, and the user Termix runs as has to be able to start it.

## Connecting

NetBird SSH is a login inside the NetBird client. OpenSSH on the Termix server is pointed at it by a config file Termix does not read, because Termix connects with its own SSH client.

For a peer with NetBird SSH enabled, this plugin starts `netbird ssh proxy` on the Termix server and connects through that. That needs:

- the NetBird client installed on the machine that runs Termix, and `netbird up` already done there
- the same machine joined to the NetBird network (a Termix container that is not a peer cannot reach the overlay)
- the SSH username set to a local account on the peer. NetBird SSH refuses `root` unless that peer allows root login

The first connection can ask you to sign in in a browser. Termix shows a notification with the link. After that, NetBird caches the login.

Press **Sync** once after upgrading so hosts imported earlier pick up this login.

A peer that does not run NetBird SSH is imported with no password. Set the SSH password or key on that host in Termix. The connection goes through the built-in node, so the NetBird address does not have to be configured on the host's network interfaces.

## Reachability

Online here means the peer is connected to NetBird (`connected` on the peers API). Termix does not turn on its own port check for these hosts, because that check only works when this Termix server can route to the NetBird IP. Turn status checks on for a host if this server is on the NetBird network and you want that probe too.

## Token

Create the token in NetBird under Users. Cloud management is `https://api.netbird.io`. A self-hosted management URL works too, including port `33073` when that is how you published the API.

The token needs permission to list peers. Read [the README](../README.md) for which NetBird roles can do that.
