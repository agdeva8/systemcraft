# SystemCraft E2E Tests

Playwright-based end-to-end test suite for SystemCraft.

## Quick Start

```bash
# Install dependencies and browsers (first time only)
cd e2e
npm install
npx playwright install --with-deps chromium

# Run the full suite
npm test

# Run smoke tests only
npm run test:smoke

# View the HTML report
npm run report

# Run in headed mode (watch browser)
npm run test:headed

# Run in debug mode (step through tests)
npm run test:debug
```

## Environment Variables

Copy `.env.example` to `.env` and adjust:

| Variable        | Default                  | Description                  |
|-----------------|--------------------------|------------------------------|
| `FRONTEND_URL`  | `http://localhost:5173`  | Vite dev server or Vercel URL|
| `BACKEND_URL`   | `http://localhost:8000`  | FastAPI dev server or Fly URL|
| `CI`            | (empty)                  | Set to `1` in CI environments|

## Test Structure

```
e2e/
  playwright.config.js        # Main config (full suite)
  playwright.smoke.config.js  # Smoke test config
  package.json                # Dependencies + scripts
  .env.example                # Environment template
  .gitignore
  README.md
  utils/
    helpers.js                # Shared Playwright utilities
    test-data.js              # Constants, selectors, scenarios
  fixtures/
    session-fixture.js        # Session boot + teardown fixture
  tests/
    smoke-ui.spec.js          # Fast UI smoke (landing page, nav)
    smoke-backend.spec.js     # Backend API smoke (health, catalog, create)
    full-session.spec.js      # Full lifecycle: create → boot → metrics → fix → scorecard
    url-shortener.spec.js     # URL shortener scenario smoke
    stream-proc.spec.js       # Kafka/stream processing scenario smoke
    traffic-control.spec.js   # Start/stop traffic button + slider
    terminal.spec.js          # Postgres + app shell terminal WS connections
    logs-panel.spec.js        # Logs toolbar: pause, regex, case toggle
    ui-components.spec.js     # UI panels: diagram, editor, tutor, sessions
    concept-navigation.spec.js # Concept-first nav /concept/[slug]
```

## Key Flows Covered

1. **Session create → boot → diagnose → fix → advance → scorecard** (`full-session.spec.js`, `url-shortener.spec.js`)
2. **Smoke tests for stream_proc and url_shortener** (`stream-proc.spec.js`, `url-shortener.spec.js`)
3. **Concept-first navigation** (`concept-navigation.spec.js`)
4. **Terminal WebSocket connections** (`terminal.spec.js`)
5. **Traffic start/stop** (`traffic-control.spec.js`)
6. **Logs panel interactivity** (`logs-panel.spec.js`)
7. **Backend API health** (`smoke-backend.spec.js`)
8. **UI component rendering** (`ui-components.spec.js`)

## Targets

### Local development
```bash
# Terminal 1: backend
cd backend && uvicorn main:app --reload

# Terminal 2: frontend
cd systemcraftUI-v3 && npm run dev

# Terminal 3: e2e tests
cd e2e && npm test
```

### CI / Staging
```bash
BACKEND_URL=https://staging-systemcraft-api.fly.dev \
FRONTEND_URL=https://staging-systemcraft-ui.vercel.app \
CI=1 \
npm test
```

## Notes

- Tests use a single Chromium worker to avoid Docker port conflicts.
- The `session-fixture.js` captures console errors per test and logs them.
- `bootedPage` fixture waits up to 120s for the Docker Compose session to boot.
- Backend API smoke tests gracefully handle 500 responses (no Docker in Fly staging).
