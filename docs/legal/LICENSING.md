# Licensing stack

This document explains how the Mystreets platform (and the StreetRacer reference game) fits together legally. It is a summary for contributors and pack authors, **not legal advice** — the governance documents are templates pending counsel review (see placeholders in `[OWNER NAME]` / `[CONTACT EMAIL]`).

## The four layers

| Layer | License | Notes |
| --- | --- | --- |
| Code (all `apps/`, `packages/`, scripts) | **AGPL-3.0-or-later** | Copyleft applies to the running service, not just distributed binaries. See `LICENSE`. |
| OSM-derived data (`.roadpack` worlds, City Packs, cached tile extracts) | **ODbL** (inherited) | OpenStreetMap data is © OpenStreetMap contributors, ODbL 1.0. Derivatives keep attribution and share alike. |
| Contributed assets (vehicle models, textures, icons, audio) | **CC0 or CC-BY 4.0** | Author chooses. CC-BY requires a credit entry in `docs/CREDITS.md`. Nothing from commercial games. |
| Trademark ("Mystreets", logo, variants) | Controlled by policy, not copyright | See `TRADEMARKS.md`. Free sublicense for compatible forks; brand hijacking is not allowed. |

## Why AGPL

The game runs as a network service (browser client + authoritative server). The GNU Affero GPL closes the "SaaS loophole": anyone who runs a modified Mystreets server must offer its source to the users connecting to it. Contributions are licensed under the same terms (DCO attests you have the right to submit — see `CONTRIBUTING.md`).

## ODbL attribution requirements

Any `.roadpack` or City Pack built from OpenStreetMap must:

1. Credit "© OpenStreetMap contributors" where the pack is presented.
2. Document the extract source and date in the pack's `README.md`.
3. Distribute under ODbL-compatible terms (share-alike for derived databases).

The in-game attribution must remain visible in the client UI; do not remove or hide it.

## Street-level imagery

If a future feature renders street-level views, use imagery with open licenses only — **Mapillary, KartaView, and Panoramax** are examples of services whose imagery carries usable licenses (each with its own attribution terms; check at integration time).

**Never** ingest Google Street View or other proprietary imagery, and do not accept PRs containing scraped imagery or data.

## Trademark summary

Code is free; the name is controlled. "Mystreets" and the logo may be used under the free sublicense in `TRADEMARKS.md` (attribution, no endorsement, no challenge, quality floor). Forks should describe themselves as "built on Mystreets" and include the attribution legend from that document.

## Hygiene

- No ads, tracking, telemetry, or surveillance code — treated as a security/privacy issue (see `SECURITY.md`).
- No proprietary assets in the repository.
- SPDX headers (`// SPDX-License-Identifier: AGPL-3.0-or-later`) on primary source files.
