# REPORT — Driving-feel retune and city visual upgrade

## Driving feel (the "it must drive better" pass)

Two layers on top of the raycast-vehicle rewrite:

1. **Merged the lost tuning work.** The full raycast-vehicle rewrite (shared driving model,
   retuned Rapier controller, chase camera) existed only in a staging folder and had never
   been committed. It is now merged and committed.
2. **Arcade retune on top** (`packages/vehicle/data/vehicles.json`):
   - Brakes 40–46 % stronger (sedan 11,000 → 15,500 N; sports 14,000 → 19,500 N;
     truck 14,000 → 20,500 N; bike 3,000 → 4,400 N).
   - Grip up ~28 % on all vehicles; tires hold through corners instead of plowing.
   - Steering 30 % faster to full lock, 36 % faster return to center, and lock holds to
     higher speeds before falling off.
   - New `downforcePerSpeedSquared` field: aerodynamic downforce presses the tires into the
     road at speed (Rapier-side), so high-speed cornering feels planted. Capped at 1.2× weight.
   - Handbrake: `HANDBRAKE_DECEL` lockup reduced 6 → 2 m/s² and rear grip cut deepened
     (sedan 0.40 → 0.12, bike 0.32 → 0.20, truck 0.55 → 0.35, sports 0.34 → 0.14) — the
     handbrake now produces a real, dramatic slide (bench: drift slip 61–66° at 20 m/s).
   - Chase camera tightened: follow rate 5.5 → 7.5, FOV kicks in from 45 m/s, pull-back
     reduced 2.2 → 1.2 m.

**Measured** (Rapier client, fixed bench loop, before → after):
sedan 0–60 mph 5.9 s → 4.3 s; sports 3.9 s → 3.1 s; lap time ~19.5 s → 18.3 s;
handbrake drift slip (sedan) 24° → 64°; braking in the bench stop test improved ~46 %.

**Spawn safety.** Cars spawned inside OSM building footprints and the solver ejected them
with wreck-level impacts. `placeAt` now probes rings of candidate offsets with a sphere
query and only spawns where the car is collision-free, plus a 2.5 s post-spawn damage grace.

## City visuals

`packages/world/src/chunk-geometry.ts` + `apps/web/src/world-renderer.ts`:

- **Roads** are near-black asphalt (`#191b1d`).
- **Markings**: solid white edge lines on both sides, yellow dashed center, and white dashed
  lane dividers on multi-lane roads, all as per-vertex colors on one mesh.
- **Sidewalks**: light concrete strips with a curb step along both sides of every street
  class that would have one (new `sidewalks` mesh).
- **Buildings**: per-building colors from a 12-tone palette keyed by feature id, dark roofs,
  and a canvas-generated window texture with per-wall UVs (one window per 3 m × 3.2 m floor),
  so buildings read as buildings instead of beige boxes.

## Fixes along the way

- The ledger module (`node:crypto`) leaked into the browser bundle through the shared barrel
  export and crashed the whole client at load. Ledger is now a server-only subpath export
  (`@openstreet-racer/shared/ledger`).
- The WASTED overlay card was present but never wired and, worse, its CSS overrode the
  `hidden` attribute so it covered the game permanently. It is now shown on the server
  `wrecked` message, hidden on the Respawn click, and CSS-correct when hidden.

## Checks

- 173/173 tests pass, typecheck and lint clean, production build succeeds.
- Benchmarked in `packages/vehicle/scripts/measure.bench.ts` (`BENCH_OUTPUT=… npx vitest bench --config vitest.bench.config.ts`).
- Verified in the browser: spawn → drive to 116 km/h → brake to 1 km/h; black streets with
  markings and sidewalks; buildings with window textures.
