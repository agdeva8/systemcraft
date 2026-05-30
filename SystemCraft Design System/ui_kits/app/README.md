# SystemCraft — Web App UI Kit (dual-mode)

A high-fidelity, interactive recreation of the SystemCraft web app. Click-through, cosmetic-only (no real Docker), and fully themeable in **light and dark** via the toggle in the header.

## Run
Open `index.html`. It loads React 18 + Babel (CDN), `colors_and_type.css`, and the component files below.

## Flow
1. **Catalog** — header, hero, the six-step loop strip, and a three-tab catalog (By concept / By scenario / By technology). Click any card or **Start a session** →
2. **Session workspace** — a Dockview-style IDE: a **resizable, maximizable** split with a **tabbed left dock** (Socratic Tutor / Live Console / Code Editor) and the **Architecture** graph on the right. Drag the divider to resize; use the ↗ on either dock header to maximize it. Set the load with the slider and click **Start** to boot the stack and run traffic — metrics climb and Postgres turns red. Add the Redis service in the Architecture panel (**+ Add cache**), then **Reload app** in the editor to recover and unlock the **Scorecard** →
3. **Scorecard** — score ring, before→after deltas, tier ladder, concepts touched, and next-ups. **Run it again** loops back.

## Files
| File | What it holds |
|---|---|
| `index.html` | Harness — theme bootstrap, script loads, `App` router (catalog/session/scorecard). |
| `data.js` | Product copy — concepts, shelves, technologies, scenarios, the loop. `window.SC_DATA`. |
| `Components.jsx` | Shared primitives: `Icon` (Lucide-style set), `Logo`, `Btn`, `Tag`, `Tier`, `ThemeToggle`, `Dot`. Exported to `window`. |
| `Catalog.jsx` | `Header`, `Hero`, `LoopStrip`, `ConceptCard`, `TechCard`, `ScenarioCard`, `Catalog`. |
| `Session.jsx` | The dock: header, step bar + cost meter, mission strip, load bar with boot dots, a resizable/maximizable split — tabbed left dock (`Editor` with file explorer + python highlighter, `ConsoleBody`, `TutorBody`) and the `Architecture` node graph. State machine: `idle → degraded → fixed`. |
| `Scorecard.jsx` | Run-complete summary. |

## Notes
- Components share scope via `window` (each Babel `<script>` is isolated) — see the `Object.assign(window, …)` at the bottom of each file.
- Theme persists to `localStorage('sc-theme')` and is restored before paint.
- This is a **recreation for design reuse**, not production code — implementations are simplified to be mainly cosmetic. Lift the visuals, not the logic.
