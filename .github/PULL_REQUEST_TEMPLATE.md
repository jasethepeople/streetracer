# Summary

<!-- One or two sentences: what changed and why. -->

## What

<!-- Bullet list of changes. Note explicitly if anything in gameplay, rendering, physics, or multiplayer protocol changed — protocol changes require an RFC (see GOVERNANCE.md). -->

## Why

<!-- Link the issue, RFC, or motivation. -->

## How to test

<!-- Commands run and what you saw: pnpm lint, pnpm typecheck, pnpm test, pnpm build. Include manual steps if relevant. -->

## Checklist

- [ ] `pnpm lint && pnpm typecheck && pnpm test` pass locally
- [ ] Every commit in this PR is signed off (`git commit -s`) — DCO requirement
- [ ] No Google Street View / proprietary map imagery or scraped data is included
- [ ] Any contributed assets are CC0 or CC-BY with attribution in `docs/CREDITS.md`
- [ ] OpenStreetMap attribution remains visible and untouched
- [ ] No ads, tracking, or telemetry code added
- [ ] Server-validated rules (missions, economy, races) cannot be bypassed by clients

## DCO

All commits must include `Signed-off-by: Real Name <email>` (use `git commit -s`).

- [ ] All commits are signed off under the Developer Certificate of Origin (`DCO 1.1`).
