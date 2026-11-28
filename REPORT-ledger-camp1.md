# REPORT.md — Task 02: Fix the verifier deviations, build the MOLT Ledger into the game

This is a resumed session. The previous session (killed by a host restart at
~02:24 UTC) had already copied the `ledger-return/` code into `source/`,
fixed the three verifier deviations, and completed the full game
integration. This session assessed the state against TASK.md, verified it
end to end, corrected the doc errors in `ledger-return/REPORT.md`, and
produced the deliverables. No work was started over.

## What changed (delta over `ledger-return/`)

### The three verifier deviations — each fixed with a named regression test

1. **Recomputed hash carried forward after a mismatch.**
   `packages/shared/src/ledger.ts` (`verifyLedgerFile`) now tracks a
   `previousRecomputed` variable: after a stored-hash mismatch it uses the
   RECOMPUTED hash of the failing event as the expected `prev_hash` for the
   next event, never the event's claimed hash. One tampered event now fails
   alone; a verifier can distinguish one tampered event from a broken chain.
   Regression test: **`carries the recomputed hash forward after a hash
   mismatch so only the tampered event fails`**
   (`packages/shared/src/ledger.test.ts`).

2. **Non-canonical JSONL lines rejected byte-for-byte.**
   `verifyLedgerFile` re-canonicalizes each parsed line with the RFC 8785
   canonicalizer and compares the result byte-for-byte with the original
   line text; any difference (reordered keys, extra whitespace, non-canonical
   number form) is a verification failure for that event.
   Regression test: **`rejects JSONL lines that are not canonical RFC 8785
   JSON byte-for-byte`** (`packages/shared/src/ledger.test.ts`).

3. **Actor-to-public-key bindings wired through `GET /ledger/verify`.**
   `apps/server/src/ledger-service.ts` builds an `actorKeys` map from the
   server's own Ed25519 key plus every player key in the player store, and
   the `/ledger/verify` route passes it into `verifyLedgerFile`. Signatures
   are now checked against the key the actor is *supposed* to use, not
   whatever key the envelope happens to claim.
   Regression test: **`rejects through /ledger/verify an event signed with
   the wrong key for its actor`** (`apps/server/tests/ledger-server.test.ts`).

### Doc correction (in `ledger-return/REPORT.md`)

The return's REPORT.md wrongly described the body as `{actor, data, seq,
ts, type}`, the envelope as nine other field names, and `seq` as zero-based.
Corrected to the CAMP1-REFERENCE.md authority: five-field body
`{seq, ts, type, payload, actor}`, nine-field envelope
`{seq, ts, type, payload, actor, prev_hash, hash, sig, pubkey}`, one-based
`seq`. A correction note marks the edit in place.

### Full game integration (already present from the prior session, verified this session)

- **All five event types fire on real code paths.** `drive.session` on
  session start, `garage.changed` on buy/select/repair, `mission.completed`
  on mission completion, `race.result` on race finish, `mod.installed` at
  startup for each loaded vehicle/mission mod
  (`apps/server/src/index.ts`). Verified by the live-play test **`records
  drive.session, garage.changed, mission.completed, and race.result from
  live play, and /ledger/verify passes`** (which also asserts
  `types[0] === 'mod.installed'` from startup loading) and by the live
  server run below, where all five types appear in the ledger.
- **Restart survival.** Events append to `<dataDir>/ledger.jsonl`; on start
  the ledger reloads and continues the chain from the last event (same
  `prev_hash`, next `seq`). Tests: **`survives a restart: a fresh Ledger
  continues the same chain without forking`** (shared) and **`survives a
  restart: a fresh LedgerService continues the same chain without forking`**
  (server).
- **Live `GET /ledger/verify`.** Returns
  `{valid, events, headHash, firstFailure, failures}` for the ledger file
  the live server writes, with actor bindings wired in (deviation 3).
- **Ledger never blocks gameplay.** Append failures are caught, logged, and
  never propagate; the server keeps playing. Tests: **`keeps appends
  non-fatal when the ledger directory cannot be written`** (shared) and
  **`keeps gameplay working when the ledger cannot write`** (server).
- **Observatory view.** Server-rendered `GET /ledger` page: green/red verify
  badge, event count, head hash, and a table of recent events (seq, type,
  actor, UTC time, hash). Test: **`serves an observatory page with a verify
  badge and recent events`**.

## Test commands and exact results (all run by this session)

All commands run in `source/` at the resumed-session check-out of the
previous session's work.

- `pnpm test` → **30 test files, 146 tests, all passed** (128 pre-existing
  streetracer tests + 18 ledger tests: 12 unit in
  `packages/shared/src/ledger.test.ts`, 6 integration in
  `apps/server/tests/ledger-server.test.ts`). The ledger suite includes the
  original 11 return tests (rewritten where the verifier semantics changed),
  the three named regression tests above, restart-survival tests at both
  layers, and the failure-isolation and observatory tests.
- `pnpm typecheck` → exit 0 (all workspace packages Done).
- `pnpm lint` → exit 0 (`eslint . --max-warnings=0`).
- `pnpm build` → exit 0 (server and web builds complete; one harmless Vite
  note about a dynamic import in `ledger.ts`).

## Live server verification (real run, this session)

- `pnpm --filter @openstreet-racer/server start` →
  `OpenStreetRacer server listening on 127.0.0.1:3001 (WS /ws)`.
- `GET /ledger/verify` →
  `{"valid":true,"events":59,"firstFailure":null,"failures":[],"headHash":"212424294e5ba1cec4dfea189941e72b4b300e6a2d0e1046b08619d4c1509f99"}`
  — a real result against the ledger file the live server is writing (the
  59 events include the startup `mod.installed` rows and live-play events
  recorded through the server's real code paths).
- `GET /ledger` → Observatory HTML: `VERIFY: PASS` badge, 59 events, head
  hash, and a table of recent events showing all five event types with
  server and player actors.
- `GET /` (web client) → HTTP 200.

## Camp 1 compliance

The frozen format was not changed: five-field bodies, nine-field envelopes,
one-based `seq`, `hash = SHA-256(UTF-8(prev_hash_hex_text) ||
UTF-8(RFC 8785 canonical JSON(body)))`, genesis `prev_hash` of 64 ASCII
zeros, Ed25519 signatures over the 32 raw hash bytes, verification checks in
the reference order stopping at / reporting the first failure. All extra
game data lives inside `payload`; the envelope carries nothing beyond the
nine fields.

## Deliberately left out

- No key rotation, revocation, or key recovery (single Ed25519 keypair per
  data dir, reused) — out of scope per CAMP1-REFERENCE.md.
- No replay/state derivation from events — records only.
- The observatory is intentionally minimal (no pagination, no filtering).
- No commits, pushes, or deploys anywhere; all work stayed in this
  directory.
