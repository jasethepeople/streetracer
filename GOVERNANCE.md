# Governance

The Mystreets platform (and its first game/distro, StreetRacer) is an open-source project with a Linux-like governance path: strong founder stewardship now, distributed maintainership as the community grows, and a neutral foundation holding the assets when the project is mature.

## Phase 1 — BDFL (current)

During the prototype phase, **[OWNER NAME]** (placeholder) is the project's benevolent dictator: final decision-maker on scope, architecture, releases, and the `.roadpack` core format. The BDFL may delegate anything but retains the last word.

In practice the BDFL operates like any other maintainer: code review on every PR, tests required, and decisions explained in PR descriptions and issues. Anyone can propose RFCs and drive them; the BDFL ratifies.

**Exit criterion for Phase 1:** when regular contributors outside the founder sustain review across at least two of the Phase-2 domains below, maintainers are appointed and the BDFL's role narrows to tie-breaks and direction.

## Phase 2 — Maintainers

Maintainers are appointed by the BDFL for a domain, may merge within their domain, and are listed here as they are added:

| Domain | Scope | Maintainer |
| --- | --- | --- |
| Rendering | `apps/web` Three.js/MapLibre rendering, chunk streaming, visual quality | *(unfilled)* |
| Physics & vehicles | `packages/vehicle`, Rapier tuning, driving model | *(unfilled)* |
| OSM / data pipeline | `packages/world`, `.roadpack` ingestion, tile processing | *(unfilled)* |
| Game logic & simulation | `packages/game`, traffic, missions, wanted system | *(unfilled)* |
| Server & federation | `apps/server`, protocol validation, community content, federation | *(unfilled)* |
| Assets & accessibility | CC0/CC-BY assets, vehicle models, i18n, UI | *(unfilled)* |
| Legal & licensing | Licensing stack, trademark policy, compliance | *(unfilled)* |
| Community & moderation | Discussion spaces, CoC enforcement, city-pack submissions | *(unfilled)* |

Maintainer status is earned by consistent, reviewed contribution to the domain and is revisited after 6 months of inactivity. Removal requires the BDFL plus a majority of other maintainers.

## Phase 3 — Mystreets Foundation (placeholder)

When the community matures, ownership of the trademark, domains, repositories, and infrastructure transfers to the **Mystreets Foundation** — a neutral non-profit (legal form: placeholder, e.g. US 501(c)(3), French association loi 1901, or Belgian non-profit) that holds assets on behalf of the community. Foundation board seats are expected to include maintainers, contributors, and independent members; a concrete charter is out of scope until Phase 2 is functioning.

## RFC process

The **`.roadpack` core world format** is the platform's contract between games, city packs, and tooling. It is deliberately stable and changes only through RFCs. Modules, plugins, city packs, and game-level features can move fast without RFCs.

An RFC is a markdown document in `docs/rfcs/NNNN-title.md` (numbered sequentially). Process:

1. **Draft** — author opens a PR adding the RFC with status `Draft`, covering motivation, spec, compatibility impact, and alternatives.
2. **Discussion** — at least 14 days for format RFCs; anyone may comment on the PR. Breaking changes to `.roadpack` require an implementation sketch (reference reader/writer) before ratification.
3. **Ratification** — during Phase 1 the BDFL ratifies (`Accepted`/`Rejected` with reasons recorded in the RFC); from Phase 2 on, ratification requires consensus among the relevant domain maintainers, with objections heard. Silence from domain maintainers for 14 days counts as no objection.
4. **Implementation** — RFCs carry through to implementation PRs that reference the RFC number.

`.roadpack` versioning: format versions are additive where possible; a breaking version bump requires a ratified RFC, a migration tool or dual-reader in the reference implementation, and a deprecation window.

## Decision records

Decisions that change architecture, protocol, licensing, or governance are recorded in PR descriptions and RFCs — not chat threads. If a decision isn't written down somewhere in the repository, it didn't happen.

## Conflict resolution

Escalation path: PR discussion → domain maintainer → BDFL (Phase 1/2) → foundation board (Phase 3). The Code of Conduct (see `CODE_OF_CONDUCT.md`) applies to all project spaces.

---

*Phase names and criteria are the live roadmap; amend them through an RFC when the project's shape changes.*
