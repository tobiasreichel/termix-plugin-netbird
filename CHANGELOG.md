# Changelog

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
