# Alload — Every game. One library. One place to manage it all.

Alload is a universal PC game library and launcher manager. This repository is the **foundation build (v0.1)**:
a real, working application core with a local database, UI, safe launching and a store-adapter architecture.
It is **not** feature-complete — see the honest status tables below.

## Stack decision (and why it differs from the brief)

The brief prefers Tauri 2 + Rust. The environment this was built in has **no network package access, no
Tauri/Rust crates and no WebKit**, so a Tauri app could not be built or tested. Rather than ship untestable code,
Alload is built on what could be compiled and verified:

| Layer | Choice |
|---|---|
| Core / services | TypeScript on Node 22 |
| Storage | SQLite via Node's built-in `node:sqlite`, with versioned migrations and constraints |
| App shell | Local HTTP API bound to `127.0.0.1`, per-session token, Host/Origin checks |
| UI | React 19, bundled with esbuild, custom dark design system |
| Tests | `node:test` (unit + integration) and a headless-Chromium UI smoke test |

The core and UI are shell-agnostic. **Wrapping them in Tauri 2 (or Electron) is planned and NOT built or tested.**
Today Alload opens in its **own application window** (Edge, or Chrome/Brave, in "app mode": no tabs, no address bar, own
profile) and quits when you close that window. It is not a standalone Electron/Tauri binary and has no installer.

## Run it

Requirements: Node 22.13+ (for `node:sqlite`), Windows 10/11 for the full feature set.

```bash
npm install          # react, react-dom, esbuild, typescript
npm run build        # typecheck backend + bundle UI into dist/ui
npm start            # opens the Alload window (use --no-open to skip, --browser <exe> to pick one)
npm run start:demo   # same, with clearly-labelled FICTIONAL demo data loaded
npm test             # 62 tests
```

Data lives in `%APPDATA%\Alload` (Windows), `~/Library/Application Support/Alload` (macOS) or
`~/.local/share/alload` (Linux). Override with `ALLOAD_DATA_DIR`. `ALLOAD_PORT` fixes the port.

UI smoke test (needs Playwright + Chromium): start the app, then
`node scripts/ui-smoke.mjs http://127.0.0.1:<port> ./shots`.

### As a desktop app (Windows)

1. Double-click `start-alload.bat` once (builds the interface if needed).
2. Double-click `install-shortcut.bat` to put an **Alload** icon on the Desktop and in the Start menu. It starts
   `Alload.vbs`, which launches the app with no console window (errors go to `%APPDATA%\Alload\alload.log`).

**Status:** the launcher/supervisor, window opening and closing, and restart were tested on Linux with real Chrome in app
mode (under a virtual display). The Windows pieces (`Alload.vbs`, `install-shortcut.*`, `alload.ico`, finding Edge) were
written to the documented Windows behaviour but **have not been run on Windows by me**. Tell me if anything fails.

## Updates (no more re-downloading the zip)

* **While developing / after edits:** Alload watches its own files. If the interface changed, a bar says *Reload*; if the
  server code changed, it says *Restart now* and restarts itself and reloads the page. Tested in a real browser.
* **Releases:** `node --experimental-strip-types scripts/make-release.mjs release "notes"` builds a signed `release/`
  folder (manifest + files). Upload that folder to any static HTTPS host and enter its address in **Settings -> Updates**
  (or set `ALLOAD_UPDATE_URL`). Alload checks on start and every 6 h, and installs on request.
* **Safety:** the manifest must be signed with Alload's Ed25519 release key (public key embedded), each file is
  SHA-256 checked, only app code paths are allowed (never your data), files are staged first, the old version is backed up
  in the data folder, and any failure rolls back. Tested: wrong key, tampered file, path traversal, mid-install failure,
  downgrade, bad URLs. The private key is NOT in this package; without it nobody (including a hijacked host) can push code.
* **Not tested:** against a real HTTPS host (tests use a local HTTP server).


## New in 0.5

| Feature | Status |
|---|---|
| Store accounts: Steam accounts found on this PC, others (Epic, Riot, Battle.net, …) added by name / login hint; never passwords | Implemented, tested |
| Install templates: store + account + games + drive; per-PC plan (installed / missing / size vs free space, wrong Steam account warning, which Steam library folder to choose); Install hands each game to Steam | Implemented, tested with sample Steam files; other stores open their launcher |
| One "Check for games" button (Games and Game updates) scanning Steam + Epic | Implemented, tested |
| Games sub-menu only shown inside Games | Implemented |

## New in 0.4

| Feature | Status |
|---|---|
| Desktop app (Electron): own window, tray icon, keeps running in the tray, bundled Node.js, NSIS installer built by GitHub Actions (`.github/workflows/desktop.yml`) | Packaged and run on Linux; Windows installer is built in CI, **not yet run on Windows** |
| Alload accounts (Firebase Authentication, e-mail + password, 16+, e-mail confirmation, password reset, delete account) | Implemented; security rules tested against the official emulator in CI (`firebase/rules.test.mjs`); sign-up against the live project not tested from my sandbox |
| Friends: add by username, accept/decline, remove, block, report | Implemented, rules tested |
| Spark: global shortcut (desktop app) takes a screenshot, sends it to chosen friends; view-once inbox; expires after 24 h; Sparks = days in a row both friends sent one | Implemented; capture tested on Linux; images are stored in Firestore (no Cloud Storage, so no paid plan needed) |

## New in 0.3

| Feature | Status |
|---|---|
| Only the signed-in Steam account's installs (appmanifest `LastOwner` + `loginusers.vdf`), selectable in Settings; "Not my game" hides any game | Implemented, tested with sample Steam files (not on a real Windows PC yet) |
| Tabs: Home / Games / Live Streams / Download Manager / Spark | Implemented; Spark is a "coming soon" page |
| Playtime measured by Alload (checks every 30 s whether a program inside a game's install folder runs) | Implemented, tested with simulated process lists; Windows uses `Get-CimInstance Win32_Process` (untested on Windows) |
| News from Steam's official news API for starred / recently played / installed Steam games | Implemented, tested with mocked responses |
| Live Streams: Twitch via official Helix API, Device Code sign-in (no password, no client secret), followed live channels sorted by viewers (most/least), starred streamers first, starred-offline list, watch time counted in the embedded player | Implemented, tested with a mocked Twitch; needs a Twitch Client ID (Public client) in the app; not tested against live Twitch |
| Twitch tokens stored with Windows DPAPI (current user); elsewhere in a file readable only by you | Implemented; DPAPI path untested on Windows |
| Download Manager: queue (3 at once), pause/resume with HTTP Range, restart when the server has no Range support, cancel, safe file names, never overwrites | Implemented, tested against a local server |
| YouTube / Kick streams, browser extension for the download manager | Planned |

## Design

Monochrome grey/white interface inspired by Cyberpunk 2077's angular HUD: cut corners, thin 1px lines, uppercase
technical labels, hazard-stripe accents. **No shadows, glow, blur or colour accents** anywhere; status is shown by
shape, fill pattern and text (solid white = positive, striped = warning, dashed = error). The browser smoke test
enforces this by failing if any element has a shadow, filter/blur or non-grey colour. Logo: `assets/logo-source.png`,
flattened to transparent white PNGs by `node scripts/make-logo.mjs`, which also corrects the source's "ALLOUD" typo to "ALLOAD" (outputs: `assets/logo-alload-*.png`). Colours live in the `:root` tokens of
`src/ui/styles.css`.

## Integration capability matrix

Levels: **Official client** = Alload asks the official launcher to act; **Library only** = Alload can only find/open
the launcher; **Manual** = you point Alload at an executable.

| Platform | Level | Detect installed | Import owned | Launch | Install | Update | Verify update status | Status |
|---|---|---|---|---|---|---|---|---|
| Steam | Official client | ✅ local manifests | ✅ official Web API (your key + SteamID64; mocked tests only) | ✅ `steam://rungameid` | ✅ `steam://install` | ⚠️ only opens Steam's Downloads window; Valve documents no command to start an update | ⚠️ only flags "update required" reported by Steam's manifest; never claims "up to date" | Implemented; tested on fixtures + fake OS opener |
| Epic Games | Official client | ✅ launcher manifests (Windows) | ❌ | 🧪 `com.epicgames.launcher://` (undocumented by Epic) | ❌ | ❌ | ❌ | Detection tested on fixtures; launch experimental |
| Riot / GOG / Ubisoft / EA / Battle.net / Amazon / itch.io / Xbox | Library only | ❌ | ❌ | ❌ (opens launcher only) | ❌ | ❌ | ❌ | **Not implemented.** Launcher detection by default path is best-effort and untested. Add games manually. |
| Manual | Manual | — | — | ✅ direct exe, validated, no shell | — | — | — | Implemented; real launch tested; playtime tracked locally |

**Nothing in Alload has been run against a real Steam, Epic or any other launcher.** Tests use fixture files and a
fake OS "open URL" runner. Real-world confirmation on a Windows PC with Steam installed is the first thing to do.

## What is implemented, tested, or planned

| Feature | Status |
|---|---|
| SQLite schema (games, editions, platforms, accounts, ownerships, jobs, reviews, playtime, collections, settings, sync history) with migrations + constraints | Implemented, tested |
| Library: manual add, search, filters, sort, favourites, collections, cross-store duplicate merge | Implemented, tested (API + browser) |
| Detail page, user rating/notes/completion, "where you own it" table | Implemented, browser-tested |
| Demo mode (fictional games and scores, labelled, removable, cannot launch/install) | Implemented, tested |
| Safe launching (URI allowlist, no shell, validated absolute exe paths) | Implemented, tested |
| Install/update requests handed to the official client; shown as "requested", completed only when **you** confirm | Implemented, tested |
| Duplicate/conflicting jobs blocked by a DB unique index | Implemented, tested |
| Storage page, missing-folder detection, open folder (recorded paths only) | Implemented, browser-checked |
| Edit game details (validated), add/update/remove store links, set executable later | Implemented, tested (API + browser) |
| Open a store's launcher, measure an install folder, free space per drive of installs | Implemented, tested (launcher opening with a fake OS opener only) |
| Backup of the library DB (`VACUUM INTO`) and JSON export of your own data | Implemented, tested |
| Restore: merge a JSON export back in (additive; never overwrites existing data, store links or deletes anything) | Implemented, tested. Restoring a raw `.sqlite` backup is manual: stop Alload and replace `alload.sqlite`. |
| Log redaction of secrets | Implemented, tested |
| Local, private "from your backlog" recommendations | Implemented |
| **Account sign-in (OAuth) and OS credential storage** | **Planned.** No account can be connected; the UI says so. |
| Steam owned-library import (official Web API, key via `ALLOAD_STEAM_API_KEY`) | Implemented, tested with mocked responses only; **not verified against the live API** |
| Import for other stores | **Planned** |
| Steam user reviews (% positive, count, link, 24h cache, keeps old score on failure) | Implemented, tested with mocked responses only; **not verified against the live endpoint** |
| OpenCritic, IGDB | **Planned** (need API keys). Metacritic has no public API and will not be scraped. |
| **External catalog, popular/upcoming, wishlist, price tracking** | **Planned** (IGDB needs a free Twitch developer account) |
| Real download progress/speed, pause/resume | **Not possible** through other launchers; not shown rather than faked |
| Own app window (Edge/Chrome app mode), single instance, restart | Implemented; tested on Linux with real Chrome, **not on Windows** |
| Signed self-update + stale-page/stale-server detection | Implemented, tested (see Updates) |
| Standalone binary, MSI/EXE installer, tray icon, OS notifications | **Planned** (Tauri 2 / Electron; impossible to build in my sandbox) |
| Linux/macOS | Core paths are OS-aware; untested |
| UI type-checking | The backend is type-checked (`npm run typecheck`); the React UI is bundled but not type-checked here (no `@types/react` offline) |

## Architecture

```
src/core/
  types.ts                 shared domain types
  database/                migrations, db open/backup, Library repository
  integrations/            PlatformAdapter contract + steam, epic, library-only stubs, registry
  launcher/                safe URI/exe launching (no shell)
  services/                AppService (sync, launch, jobs, storage), demo data, logger
src/server/                local HTTP API + static server
src/ui/                    React app (pages/, components.tsx, styles.css)
tests/                     database, adapters, launcher, API tests
scripts/                   build-ui.mjs, ui-smoke.mjs
```

Adding a store = implement `PlatformAdapter` (`src/core/integrations/adapter.ts`), register it in `registry.ts`,
and state its **real** capabilities. The UI renders capabilities straight from the adapter.

## Security notes

- API listens on `127.0.0.1` only, requires a random per-run token, and rejects foreign `Host`/`Origin` headers.
- Only `steam://` and `com.epicgames.launcher://` URIs (strict charset) are ever passed to the OS, via `rundll32`/`open`/`xdg-open` with an argument array, never a shell.
- Executables must be absolute, existing files (`.exe`/`.com` on Windows, executable bit elsewhere).
- Deleting a game only removes Alload's record and needs explicit confirmation; game files are never touched.
- No passwords are stored or requested. `accounts.credential_ref` is reserved for an OS credential-store key.

## Configuration for future integrations (not wired yet)

- Steam Web API key: https://steamcommunity.com/dev/apikey
- IGDB: free Twitch developer app → client id/secret
- OpenCritic: API key via RapidAPI
Keys will be read from environment variables / the OS credential store, never committed.

## Building an installer

Not available yet (use `install-shortcut.bat` for now), because there is no native shell. The intended path is wrapping `dist/ui` plus the Node core in
Tauri 2 (`cargo tauri build` produces an MSI/NSIS installer on Windows) or Electron.
