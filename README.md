<p align="center">
  <img src="logo-preview.png" alt="IsoLink Browser" width="640">
</p>

# IsoLink Browser

A desktop browser built for running **many accounts of the same site at the same time** — something regular browsers cannot do, because all their tabs share one session.

Every **Container** in IsoLink is a fully isolated session (its own cookies, cache and logins). Open WhatsApp account A in one container, account B in a second, account C in a third — all live at once. Tabs inside a container share that container's accounts, and per-service **linking rules** let you share one account (e.g. Google) across all containers, or tie a service to one specific container.

![IsoLink interface](screenshot-start.png)

## Features

- **Isolated containers** — unlimited containers, each a separate persistent profile. Logins survive restarts.
- **Account linking per service** — for Google, Facebook, WhatsApp and Instagram choose per service:
  - **Own** — a separate account in every container
  - **Shared** — one account for all containers
  - **Linked** — always use one specific container's account
- **Psono built in** — the official [Psono Password Manager](https://psono.com) extension (open source) is bundled and loaded into **every** container, so one vault covers all accounts.
- **Session restore** — close the browser and every tab reopens exactly where you left it. `Ctrl+Shift+T` reopens a closed tab.
- **Chrome extensions** — add unpacked extensions per container or for all containers (Settings → Extensions).
- **Per-container proxy / VPN** — each container can use its own HTTP/HTTPS/SOCKS5 proxy, and you can import your own OpenVPN (`.ovpn`) or WireGuard (`.conf`) profiles and link them to containers.
- Tabs with favicons, address bar with search, downloads, popup windows routed to the correct container.

## Run it

```bash
npm install
npm start
```

## Build an installer (Windows / macOS / Linux)

```bash
npm run dist
```

## Tech

Electron (Chromium) — each container maps to a persistent Electron session partition; linking rules resolve which partition a service's tab runs in.

## Notes

- Link/proxy changes apply to newly opened tabs; reopen a tab to move it to a new session.
- Bundled Psono extension © its respective authors (open-source project, psono.com). All other code in this repository is the project owner's.
