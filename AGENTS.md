# AGENTS.md

This repo is a [Termix](https://github.com/Termix-SSH/Termix) plugin. These notes are for AI coding tools.

## Read first

Before changing anything, read `node_modules/@termix-ssh/plugin-sdk/PLUGIN-GUIDE.md`. If it is missing, run `npm install`. If the guide and the SDK's TypeScript types disagree, the types are right.

Do not invent Termix or NetBird APIs. Hosts are created with `ctx.hosts.create` and `ctx.hosts.update`. NetBird is called with `ctx.fetch` (`network:outbound`). The access token is a user setting of type `secret` and must not be logged, returned to the browser, or committed.

## Commands

```bash
npm test
npm run typecheck
npm run validate
npm run build
npm run migrations
```

A push to a `dev-X.Y.Z` branch publishes that version through `.github/workflows/release.yml`. Use workflow_dispatch on that file for a beta or a dry run. `.github/workflows/install.yml` then installs that package on the Termix server. The API key is the `TERMIX_API_KEY` Actions secret. Never commit it.

## About this plugin

- Lists `GET /api/peers` with `Authorization: Token`. The URL is the management origin plus `/api/peers`.
- Imports name, overlay IP, SSH port (default 22) and SSH username (default `root`) on first import.
- Later syncs update name, overlay IP and the host setting `online` from NetBird `connected`.
- Links live in `p_netbird_links` so a sync updates the same host.
- `statusCheckEnabled` is left off. Termix's TCP probe is not the NetBird online flag.
