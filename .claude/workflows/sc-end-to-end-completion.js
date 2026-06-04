export const meta = {
  name: 'sc-end-to-end-completion',
  description: 'Complete SystemCraft end-to-end: fix all wiring, enable concepts, verify local, deploy, verify deployed',
  phases: [
    { title: 'Audit', detail: 'Deep audit of backend, frontend, infra, deploy readiness' },
    { title: 'Fix Backend', detail: 'Fix all backend wiring, tests, API endpoints' },
    { title: 'Fix Frontend', detail: 'Fix all frontend wiring, enable concepts, build verification' },
    { title: 'Infra Verify', detail: 'Verify Docker infrastructure boots and runs correctly' },
    { title: 'Deploy', detail: 'Deploy backend to Fly.io and frontend to Vercel' },
    { title: 'Verify', detail: 'End-to-end verification of deployed app' },
  ]
}

// ── Phase 1: Deep Audit ──────────────────────────────────────────────
phase('Audit')

const auditBackend = await agent(
  `Audit the SystemCraft backend at /Users/deva/Documents/Projects/systemcraft/backend/
  
Read these files and report EVERY bug, missing feature, broken wiring, or incomplete implementation:
1. main.py - all endpoints, check against contract.json
2. session_manager.py - session lifecycle
3. session_backend.py - Protocol definition
4. backends/docker_backend.py - local Docker backend
5. backends/fly_backend.py - Fly.io backend  
6. metrics_collector.py - metrics parsing
7. catalog_data.py - concept catalog data
8. All test files

For each issue found, report:
- file + line
- severity (critical/high/medium/low)
- what's wrong
- what the fix should be

Be exhaustive. Check that:
- All API endpoints in contract.json are implemented
- Session lifecycle is complete (create, boot, resume, destroy, transition)
- Metrics parsing handles all datastores
- Error handling is comprehensive
- Tests cover all critical paths`,
  { label: 'audit:backend', phase: 'Audit' }
)

const auditFrontend = await agent(
  `Audit the SystemCraft frontend at /Users/deva/Documents/Projects/systemcraft/systemcraftUI-v3/src/
  
Read these files and report EVERY bug, missing feature, broken wiring, or incomplete implementation:
1. App.jsx - routing, catalog, session creation flow
2. components/Session.jsx - the main simulation UI
3. lib/api.js - API client functions
4. lib/scenarioConfig.js - scenario configuration
5. data.js - concept catalog data (check which concepts are enabled vs disabled)
6. panels/TutorPanel.jsx
7. panels/DiagramPanel.jsx
8. panels/LoadConsolePanel.jsx
9. panels/CodePanel.jsx
10. panels/TerminalPanel.jsx
11. components/ErrorBoundary.jsx
12. components/Scorecard.jsx

For each issue found, report:
- file + line
- severity (critical/high/medium/low)
- what's wrong
- what the fix should be

Be exhaustive. Check:
- Which concepts are enabled: true vs enabled: false in data.js
- Whether enabled concepts have working API calls
- Whether routing works for all paths
- Whether Session.jsx properly connects to backend
- Error handling
- Missing features vs CLAUDE.md spec`,
  { label: 'audit:frontend', phase: 'Audit' }
)

const auditInfra = await agent(
  `Audit the SystemCraft infrastructure at /Users/deva/Documents/Projects/systemcraft/infra/
  
Check:
1. infra/scenarios/ - which scenarios have Docker Compose files? Which states exist?
2. infra/images/ - which Docker images are built and ready?
3. infra/component_registry.json - are all components properly defined?
4. scripts/build-images.sh - does it cover all existing states?
5. scripts/deploy.sh - does it cover all existing states?

For each scenario (url_shortener, stream_proc, write_scaling, fan_out, rate_limiting, blob_store, search, consistency):
- List which states exist on disk
- List which Dockerfiles exist
- Check if failure_spec.json, k6_script.js, docker-compose.yml exist for each state

Report:
- What's complete and ready
- What's partially built
- What's missing entirely
- Specific files that need to be created or fixed`,
  { label: 'audit:infra', phase: 'Audit' }
)

const auditDeploy = await agent(
  `Audit the SystemCraft deployment readiness:
  
Check:
1. /Users/deva/Documents/Projects/systemcraft/scripts/deploy.sh - is it complete?
2. /Users/deva/Documents/Projects/systemcraft/backend/fly.toml - Fly.io config
3. /Users/deva/Documents/Projects/systemcraft/backend/Dockerfile - backend Docker image
4. /Users/deva/Documents/Projects/systemcraft/systemcraftUI-v3/vercel.json - Vercel config
5. /Users/deva/Documents/Projects/systemcraft/.github/workflows/ - CI/CD
6. /Users/deva/Documents/Projects/systemcraft/backend/fly.staging.toml - staging config

Also try to check (read-only):
- Is fly CLI available? (run: which flyctl)
- Is vercel CLI available? (run: which vercel)
- Check if ANTHROPIC_API_KEY is set in environment

Report deployment readiness and any blockers.`,
  { label: 'audit:deploy', phase: 'Audit' }
)

const findings = {
  backend: auditBackend,
  frontend: auditFrontend,
  infra: auditInfra,
  deploy: auditDeploy,
}

log(`Audit complete. Backend: ${auditBackend?.length || 'see report'} chars, Frontend: ${auditFrontend?.length || 'see report'} chars, Infra: ${auditInfra?.length || 'see report'} chars, Deploy: ${auditDeploy?.length || 'see report'} chars`)

return { phase: 'audit', findings }