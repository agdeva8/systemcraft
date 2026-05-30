# SystemCraft — Design System

> **Practice the systems behind the systems.**
> SystemCraft is real-time infrastructure for practicing system-design concepts and the technologies behind them. Learners boot genuinely broken infra, watch real metrics turn red, form a hypothesis, get a Socratic question back (never the answer), fix real code, and verify the fix holds — then advance.

This repository is the **design system**: the brand's visual foundations (color, type, spacing, motion), content voice, iconography, and high-fidelity **UI kit** recreation of the product. It is built as a **dual-mode** system — every token, component, and screen is designed to look classy and precise in **both light and dark mode**.

> **Note on direction.** The system was reverse-engineered from the product's source (a dark, IDE-only theme) and then **intentionally evolved** into a calmer, more premium dual-mode aesthetic at the user's request: a refined cool-neutral spine, one confident indigo signal, and the Schibsted Grotesk + JetBrains Mono pairing. The *product semantics* (the learning loop, tech tags, tiers, metrics, Socratic tutor) are preserved exactly; the *visual skin* is new.

---

## 1. The product, in one breath

SystemCraft is a **distributed-systems trainer**. It is not a video course or a quiz app — it is a live, IDE-grade workspace wired to real Docker containers. Each lesson is a *scenario* (URL Shortener, Bank Transfer, API Gateway…) running a *vehicle* app, booted into a deliberately broken *state*. The learner's loop is the spine of the whole product:

```
Boot broken infra → Watch metrics turn red → Form hypothesis
   → Socratic question back → Apply fix in editor → Verify → advance
```

The catalog is browsable three ways: **By Concept** (cache-aside, thundering herd, token bucket…), **By Scenario** (URL Shortener, Bank Transfer…), and **By Technology** (Redis, Postgres, Kafka, Cassandra, Elasticsearch, S3). Concepts are tiered **T1 Beginner / T2 Intermediate / T3 Advanced**.

### Surfaces represented
1. **Landing / Catalog** — header, hero, the six-step loop strip, and the three-tab concept catalog.
2. **Session workspace** — the core: a four-panel IDE — ① **Live Console** (terminal), ② **Architecture** (diagram), ③ **Socratic Tutor** (chat), ④ **Code Editor** — plus a live metrics bar, a step tracker, and a load generator.
3. **Scorecard** — run-complete summary: before/after metric deltas, a score ring, tier ladder, concepts touched, and adjacent next-ups.

---

## 2. Sources

This design system was reverse-engineered from the product's own source code. The reader is encouraged to explore the repository directly to build higher-fidelity SystemCraft designs:

- **GitHub:** [`agdeva8/systemcraft`](https://github.com/agdeva8/systemcraft) @ `main` — specifically the **`systemcraftUI-v2/`** subtree (Vite + React 18 + Tailwind 3 + Dockview + Monaco + xterm + React Flow).

Key files mined: `src/theme.js`, `tailwind.config.js`, `src/globals.css`, `src/components/{Landing,Session,Scorecard,ConceptBootPage}.jsx`, `src/panels/{TutorPanel,AiPanel,TerminalPanel}.jsx`, and `src/data.js` (concept titles, descriptions, scenarios, technology facts).

> The source repo ships no image/logo asset files — the original mark was CSS-drawn. The new mark (a network-node glyph) lives in `assets/` as SVG.

---

## 3. Content fundamentals (voice & tone)

SystemCraft writes like a **sharp senior engineer who refuses to hand you the answer**. The copy is terse, technical, confident, and occasionally wry. It never pads.

**Tone & vibe.** Declarative and punchy; short fragments are deliberate. Copy assumes a technical reader and never over-explains.

**Casing.** The single most distinctive rule:
- **UI chrome is lowercase, monospace.** Labels, nav, badges, metadata, console: `live infrastructure · docker`, `vehicle: url_shortener`, `← catalog`, `run load`, `no cache yet`.
- **Headings and prose are sentence case:** *"You diagnosed thundering herd."* *"Practice the systems behind the systems."*
- **Field labels are UPPERCASE + tracked mono:** `P99 LATENCY`, `TIER LADDER`, `BEFORE → AFTER`.
- **Concept / scenario titles are Title Case:** *Cache-Aside Pattern, Thundering Herd, Two-Phase Commit*.

**Person.** Mostly **imperative second person** — the product talks *to* the learner: *"Boot broken infrastructure."* *"Form a hypothesis."* The Socratic Tutor asks rather than tells: *"What does that combination tell you about where the bottleneck lives?"*

**Technical specificity is the personality.** Copy names exact mechanisms and numbers, never vague benefits: *"Single-threaded — one hot key saturates an entire core."* *"500 requests slam Postgres at the same instant."* *"Default refresh_interval=1s means 1s write-to-search latency."* Numbers are concrete (847ms, 94/100, 3.2%, 92.3%).

**Punctuation signatures.** Middot `·` separates inline metadata (`12 concepts · 6 scenarios · no setup needed`); em-dash `—` carries wry asides; arrow `→` signals progression and CTAs (`Practice → 6 concepts`, `Run it again`); ellipsis `…` marks in-progress states (`bringing up postgres…`, `running…`).

**Emoji.** **None.** The evolved system deliberately drops the product's datastore emoji in favor of **per-technology colored dots** for a cleaner, classier read. Do not introduce emoji.

---

## 4. Visual foundations

A **calm, precise, premium** aesthetic that holds up in both modes. The interface rests on a quiet cool-neutral surface stack; the only saturated brand color is a single indigo signal, reserved for action and identity. Status color (green/amber/red) stays strictly functional — it tells you what's healthy or on fire.

**Dual mode.** Light is the default; dark activates via `data-theme="dark"` on `<html>` or by system preference. Both palettes are tuned independently (the accent brightens from `indigo-600 #4f46e5` in light to `indigo-400 #837ff5` in dark for contrast). See `colors_and_type.css` for the full token set and the `.theme-light` / `.theme-dark` scoping classes used for side-by-side specimens.

**Color.**
- **Surfaces** step through a quiet 4-stop ramp. Light: `bg #fafbfc` → `surface #ffffff` → `surface-2 #f4f5f8` → `surface-3 #eceef2`. Dark: `bg #0b0c10` → `surface #131520` → `surface-2 #1a1d2b` → `surface-3 #232739`.
- **Hairlines** are quiet 1px borders (`border` → `border-2` → `border-strong`).
- **Ink** ramps brightest→dimmest (`ink` headings → `ink-2` body → `ink-3` labels → `ink-4` meta).
- **Accent** is the one brand hue — indigo — tinted as `accent-soft` (8–12% fill) and `accent-line` (30% border), used for primary CTAs, the logo, active tabs, links, and focus rings. **No purple gradients.**
- **Status:** `ok` / `warn` / `crit`, each with a soft 10–12% variant, reserved for metrics, health dots, and the architecture diagram.
- **Tech identity:** each datastore owns one hue, rendered as a small colored dot on a neutral capsule (`.sc-tag`).

**Type.** Two families, no more.
- **Schibsted Grotesk** — UI, headings, and prose. A modern, slightly characterful grotesk; weights 400/500/600/700/800. Headings are tight (`-0.02` to `-0.035em` tracking).
- **JetBrains Mono** — *all* technical chrome: labels, badges, metrics, code, metadata, console, timestamps. The sans/mono contrast is the system's strongest tell. Hierarchy comes from weight + size + family contrast, not decoration.

**Spacing & layout.** 4px base scale. Generous page gutters (`clamp(20px, 5vw, 64px)`). The catalog uses auto-fill grids; the workspace is a fixed-chrome shell (header → step tracker → metrics bar → a 2×2 panel grid). Micro-labels mark sections.

**Backgrounds.** Flat surfaces, never gradient-as-decoration. The single ambient motif is a **faint radial accent wash** behind the hero (`--wash`), ~6% in light, ~10% in dark. No textures, no patterns, no full-bleed photos.

**Borders & corners.** Everything is bordered (1px). Radii are modern and softly rounded: inputs/buttons/tags tight (6–10px), cards and panels generous (14–18px), hero containers 24px, status pills fully round.

**Shadows & elevation.** Light mode uses **soft, layered shadows** (`shadow-sm/md/lg`) for a premium float; dark mode keeps shadows deep + subtle and leans on borders and surface steps. The primary CTA carries a colored `shadow-accent` glow in both modes. Cards rest on `shadow-sm` and lift to `shadow-md` on hover.

**Hover / press.** Quiet and consistent: interactive cards lift **2px** (`translateY(-2px)`), border brightens to `accent-line`, shadow deepens one step. Buttons shift to `accent-hover` / `surface-2`. Press settles back with a `0.5px` nudge — **no bounce, no shrink, no spring**.

**Motion.** Smooth and restrained — 130–280ms on a signature gentle ease-out (`--ease: cubic-bezier(0.32, 0.72, 0, 1)`). Transitions cover color, border, shadow, and small transforms only. Functional keyframes: `sc-pulse` (live status heartbeat) and `sc-blink` (terminal cursor). Metrics recolor smoothly as infra degrades and recovers.

**Cards.** The canonical card: `surface` fill, 1px `border`, `radius-lg` (14px), `shadow-sm`. On hover (if interactive): border → `accent-line`, 2px lift, `shadow-md`.

---

## 5. Tokens & type roles → `colors_and_type.css`

All color tokens (light + dark + scoped `.theme-*` classes), semantic type roles (`.sc-display`, `.sc-h1`, `.sc-label`, `.sc-metric`, …), the tech-tag helper, primitives (`.sc-btn`, `.sc-card`, `.sc-badge`), radii, spacing, elevation, and motion live in [`colors_and_type.css`](./colors_and_type.css).

---

## 6. Iconography

Functional and lightweight — no custom icon font, no illustration set.

- **Brand mark:** a small **indigo rounded-square tile** containing a white three-node network glyph (representing distributed systems), set beside the `SystemCraft` wordmark (Schibsted Grotesk 700, with `Craft` in accent). It's a simple geometric SVG — see [`assets/logomark.svg`](./assets/logomark.svg), [`assets/logo-light.svg`](./assets/logo-light.svg), [`assets/logo-dark.svg`](./assets/logo-dark.svg). The kit renders it from CSS vars so it recolors per mode.
- **Primary icon set: [Lucide](https://lucide.dev)-style line icons** — 1.8px stroke, drawn inline in `Components.jsx` (`Icon`). Used at 14–18px in `ink-3`, brightening to `accent`/`ink` on active. For production, link the real `lucide` package — these are exact-style matches.
- **Datastore identity = colored dots**, one hue per technology (`.sc-tag`), replacing the product's original emoji.
- **Unicode glyphs** still carry chrome: arrows `→ ↗ ←`, check `✓`, middot `·`, circled step numbers.
- **No emoji, no PNG icons, no sprite sheet.**

---

## 7. Index / manifest

Root files:
- **`README.md`** — this file.
- **`colors_and_type.css`** — all tokens (light + dark), type roles, tech-tag helper, primitives, radii, spacing, elevation, motion.
- **`SKILL.md`** — Agent-Skill manifest for use in Claude Code.
- **`assets/`** — `logomark.svg`, `logo-light.svg`, `logo-dark.svg`.
- **`preview/`** — Design System tab cards (type, color, spacing, components, brand). Foundational cards show light & dark side by side.
- **`ui_kits/app/`** — the SystemCraft UI kit (below).

### UI kit
- **`ui_kits/app/`** — high-fidelity, dual-mode recreation of the SystemCraft web app: `index.html` (interactive click-through: catalog → session workspace → scorecard, with a live light/dark toggle) plus modular files: `data.js` (product copy), `Components.jsx` (logo, icons, buttons, tags, theme toggle), `Catalog.jsx`, `Session.jsx`, `Scorecard.jsx`. See [`ui_kits/app/README.md`](./ui_kits/app/README.md).

---

## 8. Caveats / substitutions
- **Schibsted Grotesk is a deliberate NEW choice**, not a faithful match to the product's IBM Plex Sans. It was selected for a sleeker, more premium feel per the user's direction. If you'd rather keep IBM Plex Sans (or pick another face), say so and it's a one-line swap in `colors_and_type.css`. Both Schibsted Grotesk and JetBrains Mono load from the Google Fonts CDN.
- **Icons** are inline Lucide-style SVGs (no dependency). Swap for the real `lucide` set in production.
- **No official brand assets** (logo, photography) exist in the source repo; the mark is an original geometric SVG. If SystemCraft has official brand assets, share them and they'll replace the placeholders in `assets/`.
- The evolved palette and type are an **interpretation** — the strongest area to iterate. See the bold ask at the end of the build.
