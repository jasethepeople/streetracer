# OpenStreetRacer

An original, open-source browser driving game on real OpenStreetMap streets. Phase 1 is a small 2D arcade prototype: the map follows a top-down car, roads gently guide it back toward rendered road centerlines, and leaving the road slows it down. No GTA assets, names, sounds, or code are used.

## Run locally

Requirements: Node.js 22 and pnpm 10.

```sh
pnpm install
pnpm dev
```

Open the local URL Vite prints. The game starts in Denver as a fallback and asks for browser location; allow it to start near you, or search for a city. The page works without API keys. OpenFreeMap's Liberty vector style supplies the map; Nominatim city lookup runs only after an explicit search submission, is debounced, cached in a bounded in-memory map, and rate-limited to at most one request per second.

Controls:

- **W / ↑** accelerate
- **S / ↓** brake or reverse
- **A / ←** steer left
- **D / →** steer right
- **Space** handbrake
- On touchscreens, use the on-screen joystick.

The map includes visible `© OpenStreetMap contributors` attribution. OpenFreeMap also supplies the style's own attribution. The browser controls its User-Agent; the search request uses the page origin as its Referer. Nominatim's public service is for low-volume use, so the app uses explicit form submissions rather than autocomplete and keeps a bounded in-memory result cache.

## Workspace

- `apps/web` — Vite app that orchestrates the simulation and renders the MapLibre world.
- `packages/game` — plain-data game state and fixed 60 Hz simulation entry points.
- `packages/vehicle` — deterministic vehicle movement logic that consumes player inputs.
- `packages/world` — local coordinate math, rendered-road geometry, snapping, and off-road slowdown.
- `packages/ui` — read-only HUD rendering and keyboard/touch input sampling.
- `packages/shared` — shared input, state, and map data types/constants.

Useful commands:

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm preview
```

## GitHub Pages

The repository includes CI, a `main`-branch Pages deploy, and pull-request previews. After creating a GitHub repository and pushing `main`, set **Settings → Pages → Build and deployment → Source** to **Deploy from a branch**, choose `gh-pages` and `/ (root)`. The first deployment is triggered by a push to `main`. Pull-request previews are posted as comments for same-repository PRs; GitHub does not grant write tokens to workflows triggered by fork PRs.

## Map and geocoding services

OpenFreeMap's public Liberty vector style needs no key. Nominatim is queried only on explicit city-search submission; requests are delayed, cached in memory, and limited to at most one per second. Browsers cannot set a custom `User-Agent`, so the app sends its origin as the `Referer` and the normal browser User-Agent. If Nominatim changes its policy or blocks browser searches, the geocoder can be replaced without changing the map or game packages.

## License and data

The code is licensed under **GNU AGPL-3.0-or-later**; see `LICENSE`. OpenStreetMap data is © OpenStreetMap contributors and is available under the ODbL. MapLibre GL JS is BSD-3-Clause. OpenFreeMap's own attribution remains visible alongside the required OSM credit.
