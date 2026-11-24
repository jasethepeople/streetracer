# Modding OpenStreetRacer

Mods are plain folders of data files (and optionally tiny scripts) that extend the game without touching its code. Drop a folder under the served `mods/` directory (in this repo: `apps/web/public/mods/`, copied to `apps/web/dist/mods/` at build time), add it to `mods/index.json`, and restart the game server.

```
apps/web/public/mods/
  index.json            # ["sample-rally/manifest.json", ...]
  sample-rally/
    manifest.json       # vehicles, missions, rules
```

- Every mod needs `manifest.json` with a `schemaVersion`, an `id` that **exactly matches its folder name**, a `name`, and a `version`.
- IDs must be lowercase letters, numbers, and hyphens. Vehicles and missions must use the `mod-<mod-id>-…` prefix so they can never collide with built-in content.
- The server validates every manifest at startup and skips (with a console warning) any folder that is invalid. A broken mod never breaks the game.
- Max 32 mods per server, 8 missions per mod, and every value is range-checked (see below). The server is always authoritative: mod scripts can nudge numbers, but the server clamps everything into safe bounds.

## Vehicle mods

A mod that only adds vehicles lists them under `vehicles`. See `apps/web/public/mods/sample-rally/manifest.json` for a complete example. Each vehicle needs unique `id`, display `name`, `category`, `costCents` (purchase price), a `visual` preset (`sedan`, `truck`, `sport`, `motorbike`) and `dimensions`/`handling` blocks. Validation lives in `packages/vehicle/src/catalog.ts`.

## Mission mods

A mod can also add `missions` that the server generates from real OSM places near every player:

```json
{
  "schemaVersion": 1,
  "id": "sample-rally",
  "name": "Sample Rally Pack",
  "version": "1.0.0",
  "missions": [
    {
      "id": "cafe-sprint",
      "kind": "time-trial",
      "title": "Rally cafe sprint",
      "rewardCents": 900,
      "timeMultiplier": 1.0,
      "placeCategories": ["restaurant", "shop"],
      "rules": {
        "rewardMultiplier": "(if (> distance 2500) 1.5 1)"
      }
    }
  ]
}
```

| Field             | Rules                                                                                                                                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`              | 1–48 chars `a-z0-9-`; the server uses `mod-<mod-id>-<entry-id>-<day-hash>` as the offer ID                                                                                                              |
| `kind`            | `delivery`, `taxi`, `time-trial`, or `checkpoint-race`                                                                                                                                                  |
| `title`           | 1–72 characters, shown in the mission list                                                                                                                                                              |
| `rewardCents`     | Integer 100–10000; the base payout before script multipliers                                                                                                                                            |
| `timeMultiplier`  | Number 0.5–3; scales the minimum time and time limit                                                                                                                                                    |
| `placeCategories` | Optional subset of `shop`, `park`, `school`, `restaurant`, `attraction`, `fuel station`. The mission is only generated when a matching place exists within ~7 km; otherwise it is skipped for that area |
| `rules`           | Optional scripts (below)                                                                                                                                                                                |

Mission offers are regenerated daily (the seed is the date), so completing one grants its reward once per day per player, like built-in missions.

## The mod script sandbox

`rules.rewardMultiplier` and `rules.timeLimitMultiplier` are tiny programs that scale payouts and time limits at offer time. They are written in **ModScript**, a deliberately small Lisp-style expression language evaluated by a purpose-built interpreter (`packages/game/src/mod-script.ts`).

**Why not Fennel, Janet, or plain JavaScript?** We evaluated all three:

- **Fennel or Janet compiled to WASM** are real languages with a hard sandbox, but each needs a 300 KB–1 MB runtime bundled into client and server, an FFI boundary for every call, and a build toolchain contributors must install — heavy for rules that are arithmetic and a couple of comparisons.
- **Restricted JavaScript** (`new Function` with shadowed globals) is familiar but cannot be truly isolated in-process: determined code reaches the real global scope through `Function` constructor escapes, and execution time cannot be bounded.
- **ModScript** (chosen) is a ~250-line interpreter with no `eval`, no closures, no loops, no property access, and no host objects reachable from script text. Termination is guaranteed by step/depth caps, evaluation is identical in the browser and on the server, and a script physically cannot touch the network, storage, or the DOM — the interpreter only ever passes numbers and strings. The trade-off is a small language; that is intentional for a first scripting layer.

Language reference:

```lisp
42  -3.5              numbers
"shop"                strings
distance speed damage elapsed missions place-category   context values (bare or as (distance))

(if cond then else)   condition, else optional (defaults to 0)
(and x ...) (or x ...) (not x)
(= a b) (!= a b) (< a b) (<= a b) (> a b) (>= a b)
(+ a ...) (- a ...) (* a ...) (/ a ...)   division by zero yields a huge finite number
(min a b) (max a b) (clamp x lo hi) (abs x) (floor x)
(category-is "shop")  1 when the destination place matches, else 0
```

Context values available to both hooks:

| Value            | Meaning                                                   |
| ---------------- | --------------------------------------------------------- |
| `distance`       | routed road distance of the mission, in meters            |
| `elapsed`        | estimated travel time of the route, in seconds            |
| `place-category` | destination place category (e.g. `"shop"`)                |
| `speed`          | 0 in offer-time rules; reserved for future run-time hooks |
| `damage`         | 0 in offer-time rules                                     |
| `missions`       | 0 in offer-time rules                                     |

Limits: 512 characters, 4,000 evaluation steps, nesting depth 48, 16 elements per list. Scripts must return a number; the server clamps `rewardMultiplier` to 0.5–2 and the combined time multiplier to 0.5–3, so even a hostile script cannot mint money or make a mission impossible. A script that throws is treated as a multiplier of 1.

Examples:

```lisp
;; long routes pay 1.5x, short ones pay standard
(if (> distance 2500) 1.5 1)

;; generous time limit for park missions, tighter elsewhere
(if (category-is "park") 1.4 (if (> distance 4000) 0.9 1.1))
```

## Tutorial: your first mod in ten minutes

1. Create a folder `apps/web/public/mods/my-first-mod/`.
2. Add `manifest.json`:

   ```json
   {
     "schemaVersion": 1,
     "id": "my-first-mod",
     "name": "My First Mod",
     "version": "1.0.0",
     "missions": [
       {
         "id": "school-run",
         "kind": "delivery",
         "title": "School run",
         "rewardCents": 600,
         "timeMultiplier": 1.2,
         "placeCategories": ["school"],
         "rules": {
           "rewardMultiplier": "(if (category-is \"school\") 1.2 1)"
         }
       }
     ]
   }
   ```

3. Add `"my-first-mod/manifest.json"` to `apps/web/public/mods/index.json`.
4. Start the stack (`pnpm dev`, or `pnpm build && pnpm serve` — see README) and drive near any school tagged in OSM. A "School run" mission appears in the Missions tab with a `1.2 ×` payout.
5. Check the server console: invalid mods are skipped there with the reason printed. Iterate on the manifest and restart the server to reload.

Vehicle + mission mods can live in the same folder; both loaders read the same `manifest.json`.

## Publishing and safety notes

- Mods are trusted content on a server, like a map pack: the server operator chooses what to install, and clients only receive already-validated, already-clamped data. Never install mods you have not read.
- Player-created races are a separate pipeline: they are published from the in-game menu, validated server-side (distance 300 m–7 km, ≤5 waypoints, ≥100 m spacing), and stored per server with its JSON profile data. See `docs/PROTOCOL.md` for the wire messages.
- Translations: menu strings live in paired `[English, Spanish]` tables inside `apps/web/src/game-menu.ts`. Add a language by extending the pairs and the `language` setting in `apps/web/src/progress-store.ts`; mod titles are plain strings the server operator can localize before install.
