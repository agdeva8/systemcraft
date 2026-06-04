# SystemCraft UI v3

Frontend for the SystemCraft distributed systems trainer. React + Vite + Tailwind.

## Deployments

**Production:** [systemcraft-ui-v2.vercel.app](https://systemcraft-ui-v2.vercel.app)

This is a public demo application. Vercel Deployment Protection is **disabled** (`deploymentProtection: false` in `vercel.json`) so that the demo URL is accessible to anyone without authentication.

### Why deployment protection is disabled

SystemCraft is a public training tool linked from the open-source README. Requiring Vercel authentication to view it would block new users from trying the demo. The application has no sensitive endpoints -- the Vercel frontend is a static SPA that connects to a separate Fly.io backend for sessions.

## Local development

```bash
npm install
npm run dev        # Vite dev server at localhost:5173
npm run build      # Production build to dist/
npm test           # Vitest test runner
```

The dev server proxies to a local backend at `localhost:8000`. Set `VITE_API_BASE` to override.

## Project structure

```
src/
  App.jsx              -- Routes and top-level layout
  components/          -- Shared UI (diagram, toolbar, settings, terminal)
  panels/              -- Dockview panels (chat, code, metrics, scorecard)
  lib/                 -- API client, WebSocket helpers, scenario config
  hooks/               -- useMetrics, useWebSocket, etc.
  design-tokens.css    -- CSS custom properties (theme)
  globals.css          -- Tailwind directives + global resets
```

## Related

- [SystemCraft root README](../README.md) -- full project overview
- Backend: `/backend` (FastAPI + Docker session orchestration)
- Infra: `/infra/scenarios/` (Docker Compose states + k6 load scripts)
