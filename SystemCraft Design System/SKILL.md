---
name: systemcraft-design
description: Use this skill to generate well-branded interfaces and assets for SystemCraft, either for production or throwaway prototypes/mocks/etc. Contains essential design guidelines, colors, type, fonts, assets, and UI kit components for prototyping. SystemCraft is a dual-mode (light + dark) distributed-systems trainer.
user-invocable: true
---

Read the `README.md` file within this skill, and explore the other available files.

If creating visual artifacts (slides, mocks, throwaway prototypes, etc), copy assets out and create static HTML files for the user to view. If working on production code, you can copy assets and read the rules here to become an expert in designing with this brand.

If the user invokes this skill without any other guidance, ask them what they want to build or design, ask some questions, and act as an expert designer who outputs HTML artifacts _or_ production code, depending on the need.

## Quick start
- **Foundations:** `colors_and_type.css` — all tokens (light + dark), semantic type roles (`.sc-display`, `.sc-h1`, `.sc-label`, `.sc-metric`, …), the `.sc-tag` tech helper, primitives (`.sc-btn`, `.sc-card`, `.sc-badge`), radii, spacing, elevation, motion. Link it and you have the whole system.
- **Dual mode:** set `data-theme="light"` or `data-theme="dark"` on `<html>`; both are first-class. Use `.theme-light` / `.theme-dark` to scope a mode to a container.
- **Type:** Schibsted Grotesk (UI + prose) + JetBrains Mono (all technical chrome). Both on Google Fonts.
- **Color:** quiet cool-neutral surfaces, one indigo accent (`--accent`), functional ok/warn/crit status, per-datastore tech dots. No purple gradients, no emoji.
- **Components & screens:** `ui_kits/app/` — copy `Components.jsx`, `Catalog.jsx`, `Session.jsx`, `Scorecard.jsx` and `data.js`; open `index.html` to see them composed into the live product (catalog → workspace → scorecard).
- **Brand:** `assets/logomark.svg`, `assets/logo-light.svg`, `assets/logo-dark.svg`.
- **Specimens:** `preview/` holds small cards for every token group.

## Voice
Terse, technical, confident. Lowercase mono chrome; sentence-case prose; Title Case concept names. Imperative second person. Name exact mechanisms and numbers. Middot `·` for metadata, arrow `→` for progression. Never pad, never use emoji.
