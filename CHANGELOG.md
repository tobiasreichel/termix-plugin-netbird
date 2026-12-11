# Changelog

## 1.0.2

### Added

- Register this Termix server as a NetBird node. The plugin runs NetBird's own client in userspace, so the server joins with a setup key and does not need a separate NetBird install or root. SSH to an imported host goes through that node.

### Fixed

- Connect to a peer that runs NetBird SSH. Termix uses its own SSH client, so NetBird's OpenSSH proxy never ran and the login was refused. Those hosts now go through `netbird ssh proxy` on the Termix server.
- A later sync switches an imported host to that login when the peer has NetBird SSH, and leaves a password or key you set yourself.

## 1.0.1

### Fixed

- Import a peer when NetBird sends the overlay address with a prefix, such as `100.64.0.2/16`
- Create the Termix host without a password login, since NetBird does not provide one
- Keep the imported host when its NetBird settings cannot be saved, and show why an import failed

## 1.0.0

### Added

- NetBird tab to save a management API URL and access token
- Peer list with name, NetBird IP and online status
- Import and sync of peers as Termix SSH hosts on port 22
- Host online flag from the peer's NetBird connection status
