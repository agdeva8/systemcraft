# SystemCraft — Design Documents

This folder is the canonical reference for anyone (human or AI agent) contributing to SystemCraft. Read these before touching code.

## Index

| File | What it covers |
|---|---|
| [vision.md](vision.md) | What the product is, the core problem, the learning philosophy, competitive landscape |
| [design-decisions.md](design-decisions.md) | Every major architectural/product choice with the reasoning behind it |
| [ui-ux.md](ui-ux.md) | Layout, components, interaction model, what each screen looks and behaves like |
| [progress.md](progress.md) | What is built, what works, what is next — updated as work lands |
| [agent-context.md](agent-context.md) | AI-agent orientation guide: file map, contribution rules, how to pick up a task |

## One-sentence orientation

SystemCraft teaches distributed systems concepts by putting engineers inside real Docker infrastructure that breaks — one concept at a time, diagnosed through a Socratic loop, fixed through a real terminal and code editor.

## Where the authoritative specs live

| Concern | File |
|---|---|
| Architecture + build order | `CLAUDE.md` (root) |
| Detailed build instructions | `systemcraft_plan.md` |
| API contract (never changes) | `contract.json` |
| Product vision (long-form) | `systemcraft_complete.md` |
| Week-by-week timeline | `systemcraft_build_plan.md` |
| Concept routing table | `knowledge-base/concept_catalog.json` |
| Socratic prompt | `llm/socratic_system_prompt.txt` |
| `SessionBackend` Protocol | `backend/session_backend.py` (foundation of the portability story) |
| `failure_spec.json` schema | `infra/failure_spec.schema.json` (portable subset only) |

## Production architecture — one-paragraph orientation

Production runs on **Fly Machines** (one Fly app per session, machines per component on a private 6PN network). Local dev runs on **Docker** via the Docker Engine REST API (no Python SDK). Both go through a single Python `Protocol` — `SessionBackend` — implemented by `DockerBackend` and `FlyBackend`. A contract test suite parametrized over backends is the portability guarantee: adding a future `K8sBackend` is "write the class, append `'k8s'` to the fixture, all tests run." The backend is hosted on Fly (co-located with session machines for sub-10ms API latency), the frontend on Cloudflare Pages (free, unlimited bandwidth, free WAF). Auth and user metadata go through Supabase. See [design-decisions.md](design-decisions.md) for the full rationale.
