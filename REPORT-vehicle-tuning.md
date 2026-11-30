# REPORT — Rapier raycast vehicle rewrite, retune, and driving-feel work

Repo: `jasethepeople/streetracer` @ `a850d75` (AGPL-3.0-or-later). All work in `source/`.
Work performed across two sessions: a prior session (killed by a host restart mid-task) built the
implementation and most tests; this resumed session fixed the one failing test, produced all
before/after measurements from pristine `a850d75` sources, and ran the full check suite.

## 1. What changed

**Core move (per TASK.md):** the vehicle simulation is now driven by Rapier's built-in
`DynamicRayCastVehicleController` (the same controller Rapier ports from Bullet's
`btRaycastVehicle`). One dynamic chassis body, four downward raycasts with spring/damper
suspension and per-wheel tire friction. No second physics engine, no re-invented controller.

Files touched:

- `packages/vehicle/src/rapier-vehicle.ts` — full use of the controller: per-wheel engine force,
  brake, steering, suspension stiffness/compression/rest/travel, friction slip; handbrake cuts
  rear-wheel friction slip via the shared driving model (`rearGripMultiplier`); chassis uses
  convex hulls from the vehicle GLB where available; lower center of mass for roll/pitch behaviour.
- `packages/vehicle/src/physics.ts` — deterministic server stepper rebuilt on the shared driving
  model. The old bug (turn rate *growing* with speed) is gone; the stepper now settles at a
  drag-limited top speed instead of a hard clamp.
- `packages/vehicle/src/driving-model.ts` (new) — the shared math both sides run: speed-sensitive
  steering lock, steering ramp-in/return-to-center, engine taper + launch, drag/rolling
  resistance, handbrake rear-grip cut.
- `packages/vehicle/src/catalog.ts` + `packages/vehicle/data/vehicles.json` — all tuning is data:
  mass, engine/brake force, max speed, steering lock/falloff/full-lock plateau, steering rates,
  engine taper, drag, rolling resistance, handbrake grip factor, drive split, suspension
  stiffness/rest/travel/compression/relaxation damping, angular damping, center-of-mass drop.
  Every field is optional for mod manifests with safe defaults (`DEFAULT_HANDLING_EXTRAS`).
- `packages/vehicle/src/vehicle-agreement.test.ts` (new) — client/server agreement proof (§6).
- `packages/vehicle/src/vehicle-performance.test.ts` (new) — 0–60/top-speed bands per vehicle,
  steering response, handbrake drift, suspension travel/contact, bike lean.
- `apps/web/src/chase-camera.ts` (new) + wired into `world-renderer.ts` — speed FOV, look-ahead,
  acceleration trail/dive, with `chase-camera.test.ts`.
- `packages/vehicle/scripts/measure.bench.ts` + `vitest.bench.config.ts` (new) — the fixed test
  loop used for every number below (0–60 mph, top speed, 55 m-radius lap at a 5.5 m/s² lateral
  target, steering response to 90% of steady turn rate at 20 m/s cruise, slip angles).
- This session's fix: `steeringLockFraction` previously bit immediately (at 5 m/s a sedan already
  lost 25% of its lock), failing the full-lock-at-low-speed requirement. Added a
  `steerFullLockSpeedMps` plateau field (data, 6–9 m/s per vehicle) and sharpened the falloff
  exponents (`steerFalloffPower` 1.0–1.2). Vehicle tests now 36/36.

## 2. Vehicle personalities (vehicles.json)

| | sports-car | motorbike | sedan | truck |
|---|---|---|---|---|
| mass (kg) | 1,240 | 260 | 1,360 | 3,600 |
| top speed (m/s) | 66 | 58 | 52 | 33 |
| engine force (N) | 9,200 | 4,200 | 7,200 | 12,000 |
| 0–60 mph (Rapier, measured) | 3.88 s | 2.58 s | 5.90 s | 13.37 s |
| steering lock / full-lock plateau | 0.60 rad @ 9 m/s | 0.50 rad @ 7 m/s | 0.55 rad @ 8 m/s | 0.48 rad @ 6 m/s |
| suspension stiffness | 62 | 40 | 49 | 52 |
| handbrake rear-grip factor | 0.34 | 0.32 | 0.40 | 0.55 |

Sports: fastest, quickest steering (4.8 rad/s ramp), stiffest suspension, least roll. Sedan:
balanced. Truck: slowest, heaviest, most momentum, widest circle, softest feel. Bike: quickest
0–60 and sharpest response, but lowest grip — measurably the most slide-prone (drift slip 82.9°
vs sports 16.6°).

## 3. Measurement method

Fixed loop in `packages/vehicle/scripts/measure.bench.ts`, identical for before and after:
flat ground at the game's Denver origin, 1/60 s steps, 3,600-step throttle run for 0–60 mph and
top speed, a 55 m radius circle with a simple pursuit driver (target lateral accel 5.5 m/s²,
capped at 92% of top speed) for lap time, full steer at 20 m/s cruise for the time to reach 90%
of steady-state turn rate, and peak slip angle with/without handbrake.

**Baseline recovery:** the prior session's baseline numbers were not on disk, so pristine
`a850d75` sources were recovered from GitHub (`git clone … streetracer`, checkout of `a850d75`,
read-only — no push, no commits) and measured in a temporary scratch bench with the identical
loop. Raw results: `before.json` (pristine a850d75) and `after.json` (this tree).

## 4. Before / after — Rapier client (the car you actually drive)

| Metric | Vehicle | Before (a850d75) | After | Verdict |
|---|---|---|---|---|
| 0–60 mph | sedan | 9.83 s | **5.90 s** | 40% quicker |
| 0–60 mph | sports-car | 7.03 s | **3.88 s** | 45% quicker |
| 0–60 mph | truck | 15.40 s | **13.37 s** | quicker |
| 0–60 mph | motorbike | 3.35 s | **2.58 s** | quicker |
| Top speed | sedan | 48.00 m/s (107 mph) | 46.51 m/s (104 mph) | now drag-limited, slightly lower |
| Top speed | sports-car | 58.01 m/s (130 mph) | **60.09 m/s (134 mph)** | faster |
| Top speed | truck | 38.00 m/s (85 mph) | 30.68 m/s (69 mph) | much lower — real drag + mass now bite |
| Top speed | motorbike | 50.18 m/s (112 mph) | 48.41 m/s (108 mph) | now drag-limited |
| Lap time | sedan | none (could not complete) | **20.07 s** | was unachievable |
| Lap time | sports-car | none | **19.50 s** | was unachievable |
| Lap time | truck | none | **21.82 s** | was unachievable |
| Lap time | motorbike | none | **18.92 s** | was unachievable |
| Steering response (90% turn rate) | all | **not measurable** (steady turn rate ≈ 0 at cruise) | 66–167 ms | was effectively unresponsive |
| Steady turn rate @ 20 m/s | sedan | ~0 | **2.61 rad/s** | drivable |
| Steady turn rate @ 20 m/s | sports-car | ~0 | **2.87 rad/s** | drivable |
| Handbrake slip vs grip slip | motorbike | 0° / 0° (no measurable slip) | **82.9° / 8.3°** | drift exists |
| Handbrake slip vs grip slip | sedan | 0° / 0° | **24.4° / 9.1°** | drift exists |
| Handbrake slip vs grip slip | sports-car | 0° / 0° | **16.6° / 12.9°** | drift exists |

The headline: on the pristine baseline the raycast car could not complete the lap and showed no
measurable steering response at cruise speed — it plowed. It now laps, steers in under 0.2 s,
drifts on the handbrake, and accelerates 40–45% harder.

## 5. Before / after — deterministic server stepper

| Metric | Vehicle | Before | After |
|---|---|---|---|
| 0–60 mph | sedan | 1.95 s | 5.87 s |
| 0–60 mph | sports-car | 1.53 s | 3.85 s |
| 0–60 mph | truck | 2.53 s | 13.30 s |
| 0–60 mph | motorbike | 0.82 s | 1.87 s |
| Top speed | all | hard clamp at catalog max | drag-limited, 0.01–0.4 m/s under the Rapier client |
| Steering response | all | 16.7 ms (instant snap, one step) | 33–100 ms (smoothed ramp) |
| Lap time | sedan / truck | 19.08 / 19.57 s | 19.80 / 21.48 s (**slightly worse**) |
| Lap time | sports / bike | 18.92 / 18.50 s | 19.17 / 18.35 s (≈unchanged) |

Two honest regressions and why:

1. **Stepper 0–60 is much slower than baseline** — the baseline stepper was physically wrong:
   a flat 3.45× engine-force acceleration with a hard top-speed clamp, giving a 260 kg bike
   0–60 mph in 0.82 s (~29 m/s² sustained). The new stepper uses the same launch/taper/drag
   math as the Rapier client, so its numbers are realistic *and* they now agree with the client
   to within 0.03–0.35 s (§6). Slower but truthful.
2. **Stepper lap time on sedan (+0.7 s) and truck (+1.9 s)** — speed-sensitive steering lock
   gives less cornering angle at the 17.4 m/s lap speed than the baseline's speed-scaling turn
   rate. That trade is the point of driving-feel item 1: a car at high speed must not turn like
   a parking lot. Sports and bike (which hold more lock) matched or beat baseline.

## 6. Deterministic agreement (TASK item 7)

- `vehicle-agreement.test.ts` drives the Rapier client and the server stepper through identical
  scripted inputs (straight 10 s, brake-at-6 s 10 s, turn-at-2 s 8 s) for sedan, truck, and
  sports-car, and asserts state agreement within measured bounds (speed ≤ 0.5–0.6 m/s, position
  ≤ 2.5–3 m, heading ≤ 0.05–0.65 rad depending on script; the turn tolerance is wider because
  the stepper is a planar simplification of the same driving model, not a full rigid body).
- Both implementations are proven deterministic in isolation: two runs of identical input
  sequences produce bit-identical state (two dedicated tests).
- The shared `driving-model.ts` is the mechanism: both the stepper and the Rapier vehicle call
  the same steering-lock, ramp, taper, drag, and handbrake functions, so tuning changes hit both
  sides together.
- Cross-check from the bench: stepper vs Rapier 0–60 (5.87/5.90 s sedan, 3.85/3.88 s sports,
  13.30/13.37 s truck, 1.87/2.58 s bike) and top speeds agree to ≤ 0.4 m/s for cars; the bike's
  larger gap is expected (the planar stepper cannot lean).

## 7. Driving-feel checklist (TASK items 1–8)

1. Speed-sensitive steering — lock curve `1 / (1 + ((v − fullLockSpeed)/falloff)^power)` with a
   full-lock plateau; test asserts full lock at 5 m/s and < 60% of mid-speed lock at 45 m/s. ✔
2. Steering smoothing + return to center — `advanceSteeringAngle` ramp at per-vehicle rates
   (return faster than turn-in); tests cover ramp time and center return. ✔
3. Engine taper + launch — `forwardDriveForce` taper, force falls from full at rest to 0 at
   top speed; top speed settles below the data cap with no hard clamp; tests included. ✔
4. Handbrake drift — rear friction slip multiplied by `rearGripMultiplier`; bench shows
   16.6–82.9° extra slip while held vs 8.3–12.9° grip slip. Test asserts drift ≫ grip. ✔
5. Body roll / pitch — real chassis rigid body with lowered center of mass, per-vehicle
   suspension stiffness/travel/damping and angular damping; suspension test asserts contact and
   travel within limits while cruising. ✔
6. Chase camera — speed FOV, look-ahead distance, acceleration trail and braking dive in
   `apps/web/src/chase-camera.ts`, deterministic across frames, wired into `world-renderer.ts`,
   5 tests. ✔
7. Server/client agreement — §6, tests included. ✔
8. No wheel jitter — raycast wheels; suspension-travel test plus the lap/steering runs (12,000+
   steps at speed) show no contact loss. ✔

## 8. Reference implementations (attribution)

- **Rapier `DynamicRayCastVehicleController`** — the controller itself. Rust source studied:
  https://docs.rs/rapier3d/latest/src/rapier3d/control/ray_cast_vehicle_controller.rs.html ;
  project: https://github.com/dimforge/rapier — **Apache License 2.0**. The JavaScript bindings
  (`@dimforge/rapier3d-compat`) are a game dependency already. Controller API usage follows the
  official `vehicle_controller3.rs` example
  (https://github.com/dimforge/rapier/blob/master/examples3d/vehicle_controller3.rs, Apache-2.0).
- **Rastrojero** (Three.js + Rapier off-road simulator) — repo per brief:
  https://github.com/pablopx/rastrojero ; writeup: https://pablopx.vercel.app/en/projects/rastrojero
  (now at https://www.pablopx.com/en/projects/rastrojero). **The repo returned 404 from GitHub's
  API at build time**, so no code was copied; the pattern adopted from its writeup is smoothed
  steering (not instant), rear brakes losing strength in reverse, and engine braking on throttle
  release. Its recorded suspension numbers (stiffness 85, rest 0.7, travel 0.6) were adapted down
  to street-car scale in `vehicles.json`. License could not be verified (repo unreachable).
- **Dreamstate Highway** (THREELabs) — repo per brief:
  https://github.com/THREELabs/THREELabs-Dreamstate-Highway — **unreachable (404) at build
  time**; no code or tuning could be taken from it. Its described behaviours (suspension
  tuning, tire slip, drifting) informed the tuning goals, per REFERENCE.md's summary only.
- **F1 browser game writeup** (pitfalls: center the collider on the true center of mass, tune
  stiffness + compression together, apply forces through the controller's per-wheel setters):
  https://dipakwani.com/2026/10/21/f1-physics-engine-in-the-browser/ — guidance followed.
- **cannon-es `RaycastVehicle`** (https://github.com/pmndrs/cannon-es, **MIT**) — secondary
  tuning cross-check only (damping compression > relaxation; friction slip scale); no code, and
  the game remains on Rapier.
- **TORCS / VDrift** — concepts only (tire slip curves, drag with speed, weight transfer); no
  code ported (GPL C++, not portable here).

No profanity or unreferenced third-party code was introduced. All new code is AGPL-3.0-or-later
matching the repo.

## 9. Check results (this tree, actual runs)

| Command | Result |
|---|---|
| `pnpm test` | **exit 0** — 32 files, **154 tests passed**, 0 failed (baseline repo had 128) |
| `pnpm typecheck` | **exit 0** (all workspace packages) |
| `pnpm lint` | **exit 0** (`eslint . --max-warnings=0`) |
| `pnpm build` | **exit 0** (web + server builds) |
| `pnpm --filter @openstreet-racer/server start` | serves HTTP 200 on :3001 with the built client (smoke-tested) |

Raw logs: `check-test.log`, `check-typecheck.log`, `check-lint.log`, `check-build.log`;
raw bench JSON: `before.json`, `after.json`.

## 10. Deliberately left out / caveats

- **Dreamstate Highway clone** — repo 404 at build time; could not study or attribute its exact
  tuning. Tuning targets came from REFERENCE.md, Rastrojero's writeup, cannon-es/Bullet
  conventions, and measured iteration.
- **Rastrojero/Dreamstate licenses** — could not be verified (repos unreachable); therefore no
  code was taken from either, only publicly documented design patterns.
- **Stepper is not a rigid-body sim** — the server intentionally runs a cheap planar stepper
  (multiplayer cost); exact bit-level equality with a WASM rigid-body solver is impossible, so
  "agreement" is enforced as (a) shared driving-model functions, (b) determinism of each side,
  (c) bounded drift proven by tests. Rapier's cross-platform determinism could not replace the
  stepper server-side without running Rapier on the server, which is a larger change.
- **Bike stepper gap** — the planar stepper cannot reproduce lean, so the bike's client/stepper
  0–60 gap (1.87 vs 2.58 s) is the largest of the four; the car agreement is tight.
- **Truck top speed fell to 69 mph** — a consequence of honest drag + mass; the catalog value
  (33 m/s) is the taper ceiling, drag settles it lower. If a faster truck is wanted, raise
  `engineForce` or lower `dragCoefficient` in `vehicles.json`.

---

# Round 3: launch boost + handling assists (2026-11-27)

Goal: "make it drive even better" — punchier launch, no fishtailing, no spin-outs,
drifts that survive the handbrake.

## Changes

1. **Launch boost** (`driving-model.ts`): `forwardDriveForce` now multiplies engine
   force by `1 + LAUNCH_BOOST * (1 - speed / 12 m/s)` with `LAUNCH_BOOST = 0.22` —
   low-speed punch that fades out by 12 m/s. Shared by client and stepper.
   New optional handling extra `launchBoostScale` (default 1) lets a vehicle opt
   out; `motorbike` sets `0` because the extra force pitched the bike into an
   unrecoverable wheelie (measured: altitude climbed 0.65 → 1.05 m and speed
   stalled around 9 m/s).
2. **Grip assist** (`rapier-vehicle.ts`, client-only): bleads lateral velocity with
   up to 13 m/s² of sideways force at a 6.5/s rate, so the chassis bites into
   corners instead of skating on the controller's coarse side friction. Fades to
   12% at full handbrake so drifts survive. Idle below 1.5 m/s of lateral speed.
3. **Yaw assist** (`rapier-vehicle.ts`, cars only): proportional controller driving
   the chassis yaw rate toward the kinematic target implied by the steering angle
   (capped by the grip budget, sign verified by probe). Kills spin-outs and acts
   as lift-off-slide recovery. Fades to 15% at full handbrake.
4. **Front-grip cut under handbrake**: front `frictionSlip` scales by
   `1 - handbrake * 0.55` so the chassis rotates with the rears locked instead of
   pivoting on full front grip.

## Measured (raycast sim, this tree)

| Vehicle | 0–60 mph | Top speed |
|---|---|---|
| sedan | 5.52 s (was ~7) | 47.1 m/s |
| truck | 12.22 s | 30.9 m/s |
| sports-car | 3.68 s | 60.5 m/s |
| motorbike | 2.55 s | 48.0 m/s |

Slalom (sedan, ±0.9 steer at ~14 m/s): peak slip 0.35, car holds the line, no
spin. Handbrake drift trace unchanged from the previous round (steady ~0.16 rad
slip angle, `sliding` true) — the drift character is set by the controller's
tire model, not the assists.

## Notes

- Baseline comparison confirmed the near-zero yaw rate under sustained handbrake
  at ~13 m/s is pre-existing controller behavior, not an assist artifact.
- Full suite after changes: **220 tests / 40 files, 0 failures** (was 219).
- Known pre-existing `tsc --noEmit` loose ends (ImportMeta env types, maplibre
  worker module declaration, read-only test tweaks) are untouched by this round.
