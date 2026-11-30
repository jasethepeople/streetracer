# Contributing

Thanks for helping make **Mystreets** — the open platform for real-world driving games built on OpenStreetMap — and **StreetRacer**, its first reference game/distro. Keep contributions small, readable, and scoped. The core loop is live: 3D driving, traffic, missions, an economy, multiplayer, community races, and mods.


## Development

Use Node.js 22 and pnpm 10:

```sh
pnpm install
pnpm dev
```

Before opening a pull request, run:

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Add tests for coordinate conversions and road constraints in `packages/world`, for game logic in `packages/game`, and for server validation in `apps/server/tests`. Do not commit build output, map tiles, API keys, or personal location data. Keep Nominatim use user-initiated, cached, and below one request per second. Preserve visible OpenStreetMap attribution.

Pull requests run CI and, for same-repository branches, receive a GitHub Pages preview comment. The project is licensed under AGPL-3.0-or-later; contributions are submitted under that license.

## Developer Certificate of Origin (DCO)

Every commit must be signed off. This certifies that you wrote the change or have the right to submit it under the project license — the same lightweight process the Linux kernel uses:

```sh
git commit -s -m "Your commit message"
```

That adds a `Signed-off-by: Name <email>` trailer to the commit message. CI verifies every PR commit carries it; unsigned commits block the merge until rebased with `git commit -s --amend` (or an interactive rebase). Do **not** use a corporate email you lack permission to contribute under.
A GitHub Actions check (`.github/workflows/dco.yml`) verifies every commit in each PR using the standard DCO action; unsigned commits fail CI. Amending someone's commit? Re-sign-off with `git commit --amend -s`. Use your real name and a reachable email — no anonymous sign-offs.

The project uses a **DCO, not a CLA**: you keep copyright, and there is no contributor license agreement to sign today. A CLA may be introduced later for large commercial partners only; that decision goes through the governance process in [GOVERNANCE.md](GOVERNANCE.md).



## Good first issues by audience

- **Coders** — add a third language to the string table, extend the mission generator in `packages/game`, or harden the community-race store. Look for tests named in `apps/server/tests` and match their style.
- **Artists / digital artists** — CC0/CC-BY vehicle models, building facades, road-surface textures, and UI icons. Submit under `assets/` (or as a mod folder) with a `docs/CREDITS.md` entry; no game-branded or scraped imagery.
- **Legal/docs contributors** — sharpen `TRADEMARKS.md`, `GOVERNANCE.md`, and `docs/legal/LICENSING.md`, translate docs, or expand the modding guide. Flag anything that reads like legal advice and needs counsel review.
- **Data wranglers** — build and validate City Packs (see above), document extract recipes, or improve `packages/world` import performance.


## Adding your city (City Packs)

A Mystreets City Pack turns any OSM-mapped place into shareable, loadable world content on the `.roadpack` format:

1. **Pick a boundary.** Choose a bbox or admin polygon for your area — start small (a neighborhood runs fine; a full metro may need tile trimming).
2. **Build the pack.** Use the world pipeline in `packages/world` to turn OSM vector-tile data for that area into a `.roadpack` (road graph, buildings, elevation, chunks) — see `docs/MODDING.md` and the `.roadpack` notes in `docs/PROTOCOL.md`.
3. **Validate offline.** The server validates road constraints and coordinates the same way for packs as for live tile data — run the local server and drive your city before submitting.
4. **Ship it.** City Packs are ODbL-derived data: submit a PR adding the pack under `city-packs/<city>/` with a README noting the OSM extract date and attribution, or publish the pack from your own fork/server.
5. **Name it honestly.** A pack is "a Mystreets City Pack for <city>"; follow `TRADEMARKS.md` for attribution wording.

Checklist per pack: valid `.roadpack` header, OSM extract timestamp, ODbL attribution preserved, no proprietary imagery, `pnpm test` green with the pack loaded.

## Architecture in one paragraph

`packages/game` holds plain-data game state and the fixed-step simulation plus the mod-script sandbox. `packages/world` turns OSM vector tiles into road graphs, routes, and chunk geometry. `packages/vehicle` holds the vehicle catalog and Rapier physics. `apps/server` is the authoritative Node WebSocket service: interest management, missions, economy, leaderboards, community content, and ambient-world simulation. `apps/web` is the browser client: MapLibre + Three.js rendering, input, menus, and networking. Renderers only read state; inputs are sampled into objects that game logic consumes.

## Contributor roadmap

Picked from BUILD_PLAN.md "What's next", roughly easiest first:

1. **Translations.** The driver menu speaks English and Spanish via paired strings in `apps/web/src/game-menu.ts` (see "Translating" below). New languages are small, self-contained PRs.
2. **Vehicle mods with community 3D models and performance upgrades.** The mod format and loaders accept data-only definitions today (see docs/MODDING.md); glTF model support and upgrade parts are open.
3. **Player props and ramps.** The race builder and waypoint pipeline are the template: drop geometry at real coordinates, validate on the server, store per cell, stream like chunks.
4. **Vote-based moderation.** Reports, hidden-until-reviewed content, and an admin panel over the community race store.
5. **Federation.** Implement the directory service sketched in docs/FEDERATION.md, starting with an in-game server URL field and reconnect flow.
6. **Production hardening.** Transactional shared database for profiles and community content, production-grade OSM pipeline, HTTPS/WSS deployment, and `ALLOWED_ORIGINS` configuration.
7. **Real-device performance.** Verify 60 FPS and hitch-free chunk streaming on a physical mid-range phone.

## Translating

The driver menu is translated with paired strings. In `apps/web/src/game-menu.ts`, the `t()` method reads a table of `[English, Español]` pairs keyed by string id. To add a language:

1. Change the pair type to `[English, Español, Français]` (or refactor to a keyed record of locales).
2. Extend `GameSettings.language` in `apps/web/src/progress-store.ts` with the new code and update the settings screen choices.
3. Set `root.lang` in `GameMenu.render()` accordingly.
4. Translate every entry; missing entries fall back to English.

Keep translations short — many labels render next to game HUD elements.
