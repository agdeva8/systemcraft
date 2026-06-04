export const meta = {
  name: 'systemcraft-full-audit-and-fix',
  description: 'Multi-agent orchestration: scout all subsystems, gap analysis, fix planning, implementation, verification',
  phases: [
    { title: 'Scout', detail: 'Parallel deep-read of frontend, backend, infra, deployment configs' },
    { title: 'Analyze', detail: 'Synthesize findings, identify gaps, cross-reference with CLAUDE.md spec' },
    { title: 'Plan', detail: 'Prioritized fix plan with role assignments (content writer, PM, engineers, tech lead)' },
    { title: 'Implement', detail: 'Execute fixes across all subsystems in parallel' },
    { title: 'Verify', detail: 'End-to-end verification: tests, build, deploy readiness' },
  ]
};

// ─── Phase 1: Deep Scout (parallel across all subsystems) ───
phase('Scout');

const SCOUTS = [
  {
    key: 'backend-api',
    label: 'scout:backend-api',
    prompt: `You are a BACKEND ENGINEER scouting the SystemCraft FastAPI backend. Read and analyze these files thoroughly:

1. backend/main.py — all API endpoints, middleware, lifecycle
2. backend/session_manager.py — session lifecycle, boot process, state transitions
3. backend/metrics_collector.py — Prometheus metrics collection
4. backend/terminal_manager.py — WebSocket terminal handling
5. backend/catalog_data.py — scenario catalog and topology definitions
6. backend/persistence.py — session save/resume persistence

For each file, report:
- What it does (1-2 sentences)
- Any bugs, missing error handling, or edge cases
- Any hardcoded values that should be configurable
- Dependencies on other files
- Test coverage gaps

Also check:
- Do all endpoints from contract.json exist?
- Are there any TODO/FIXME comments?
- Any async/await misuse?
- Any potential race conditions?

Return a structured analysis.`
  },
  {
    key: 'backend-infra',
    label: 'scout:backend-infra',
    prompt: `You are an INFRASTRUCTURE ENGINEER scouting the SystemCraft backend infrastructure. Read and analyze:

1. backend/backends/docker_backend.py — Docker session backend
2. backend/backends/fly_backend.py — Fly.io session backend
3. backend/backends/component_lifecycle.py — component add/remove orchestration
4. backend/backends/docker_exec.py — Docker exec abstraction
5. backend/session_backend.py — abstract SessionBackend interface

Also check:
6. infra/component_registry.json — component definitions
7. infra/scenarios/stream_proc/state0_baseline/failure_spec.json
8. infra/scenarios/stream_proc/state1_kafka/failure_spec.json
9. infra/scenarios/url_shortener/state0_baseline/failure_spec.json
10. infra/scenarios/url_shortener/state1_cache/failure_spec.json
11. infra/images/stream_proc/init.sh — container init script

For each, report:
- What it does
- Any Docker/Fly API version compatibility issues
- Resource leak risks (containers, networks, volumes not cleaned up)
- Port conflict potential
- Any platform-specific code that should be abstracted
- Error handling gaps

Also verify:
- Do failure_spec.json files match the scenario topology?
- Are all component_registry.json entries valid?
- Does init.sh handle all edge cases (first boot, restart, env var changes)?`
  },
  {
    key: 'frontend-v3',
    label: 'scout:frontend-v3',
    prompt: `You are a FRONTEND ENGINEER scouting the SystemCraft UI (systemcraftUI-v3). Read and analyze:

1. systemcraftUI-v3/package.json — dependencies and scripts
2. systemcraftUI-v3/src/main.jsx — entry point
3. systemcraftUI-v3/src/App.jsx — main app component
4. systemcraftUI-v3/src/data.js — catalog data / constants
5. systemcraftUI-v3/src/theme.js — theme configuration
6. systemcraftUI-v3/src/design-tokens.css — CSS custom properties
7. systemcraftUI-v3/src/globals.css — global styles

Then explore ALL components in:
8. systemcraftUI-v3/src/components/ — every .jsx file
9. systemcraftUI-v3/src/panels/ — every .jsx file
10. systemcraftUI-v3/src/hooks/ — every .js file
11. systemcraftUI-v3/src/lib/ — every .js file

For each component, report:
- What it renders and its props
- Any missing loading/error/empty states
- Any hardcoded API URLs or constants that should come from env/config
- Accessibility issues
- Performance concerns (unnecessary re-renders, missing memo/useMemo)

Also check:
- Is vite.config.js properly configured (proxy, env vars)?
- Are there .env.example or environment variable docs?
- Any missing error boundaries?
- Does the UI handle: session boot progress, metrics SSE reconnection, terminal WebSocket reconnection, code apply errors?`
  },
  {
    key: 'deploy-config',
    label: 'scout:deploy-config',
    prompt: `You are a DEVOPS ENGINEER scouting SystemCraft deployment configuration. Read and analyze:

1. Check if fly.toml exists (backend Fly.io config)
2. Check if vercel.json exists (frontend Vercel config)
3. Check systemcraftUI-v3/.vercel/ directory for Vercel project config
4. Read memory files: /Users/deva/.claude/projects/-Users-deva-Documents-Projects-systemcraft/memory/ — all .md files for deployment patterns and bugs
5. Check infra/images/ directory structure for Docker image build contexts
6. Check backend/backends/fly_backend.py for Fly API usage patterns
7. Check if there's a Dockerfile for the backend API itself

Report:
- What deployment configs exist and are they valid?
- What's the image build + push flow?
- Are there CI/CD scripts?
- What env vars are required for deploy?
- Any known deployment bugs from memory files?
- What's the Fly.io app naming convention?
- How does Vercel connect to the Fly backend?`
  },
  {
    key: 'tests-coverage',
    label: 'scout:tests-coverage',
    prompt: `You are a QA ENGINEER scouting SystemCraft test coverage. Read ALL test files:

1. backend/tests/test_kafka_control_routes.py
2. backend/tests/test_kafka_internals_parser.py
3. backend/tests/test_metrics_parse.py
4. backend/tests/test_scenario_manifest.py
5. backend/tests/test_session_backend_contract.py

Also look for:
- Any frontend tests (systemcraftUI-v3/src/**/*.test.*)
- Any integration tests
- Any k6 load test scripts (infra/scenarios/**/k6_script.js)

For each test file, report:
- What scenarios/states are covered
- What's NOT covered (missing scenarios: write_scaling, fan_out, rate_limiting, blob_store, search, consistency)
- Test quality (assertions, edge cases, async handling)
- Any tests that would fail with current code

Also verify:
- Do the k6 scripts match their failure_spec.json expectations?
- Are there tests for both Docker AND Fly backends?
- Any test fixtures that need updating?`
  },
];

// Run all scouts in parallel
const scoutResults = await parallel(
  SCOUTS.map(s => () => agent(s.prompt, { label: s.label, schema: {
    type: 'object',
    properties: {
      subsystem: { type: 'string' },
      files_analyzed: { type: 'array', items: { type: 'string' } },
      critical_issues: { type: 'array', items: { type: 'object', properties: {
        file: { type: 'string' },
        issue: { type: 'string' },
        severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] },
        fix_hint: { type: 'string' }
      }, required: ['file', 'issue', 'severity'] }},
      warnings: { type: 'array', items: { type: 'string' } },
      missing_coverage: { type: 'array', items: { type: 'string' } },
      overall_health: { type: 'string', enum: ['healthy', 'concerning', 'broken'] }
    },
    required: ['subsystem', 'files_analyzed', 'critical_issues', 'overall_health']
  }}))
);

log(`Scout complete: ${scoutResults.filter(Boolean).length}/${SCOUTS.length} subsystems analyzed`);

// ─── Phase 2: Gap Analysis (synthesize findings) ───
phase('Analyze');

const gapAnalysis = await agent(
  `You are the PRODUCT MANAGER + TECH LEAD for SystemCraft. Synthesize these scout findings into a gap analysis.

SCOUT REPORTS:
${JSON.stringify(scoutResults.filter(Boolean), null, 2)}

Cross-reference with the project spec in CLAUDE.md:
- 8 scenarios promised, only 2 exist (url_shortener, stream_proc)
- 6 missing: write_scaling, fan_out, rate_limiting, blob_store, search, consistency
- Concept-first navigation should work via concept_catalog.json
- Both Docker (local) and Fly.io (deployed) backends must work
- Frontend should deploy to Vercel, backend to Fly.io
- Socratic loop with Claude Opus for /diagnose
- Terminal WebSocket for each datastore service
- Code panel with Monaco editor for applying fixes
- Metrics SSE stream from Prometheus
- k6 traffic generation with slider control

CRITICAL REQUIREMENTS for "completely working on my machine and fly app":
1. Backend starts, all API endpoints respond correctly
2. Frontend builds and deploys to Vercel, connects to backend
3. Session creation works on both Docker AND Fly backends
4. At minimum: url_shortener fully playable end-to-end (all 4 states)
5. stream_proc scenario fully playable (both states)
6. Terminal WebSocket works for postgres, redis, kafka, app
7. Metrics SSE streams correctly
8. Code apply + restart works
9. Traffic slider works (k6 on Docker, k6-as-machine on Fly)
10. Boot progress SSE works

Produce a prioritized gap list with:
- What's broken NOW (prevents local run)
- What's broken for deploy (prevents Fly/Vercel deploy)
- What's missing (features not yet built)
- Quick wins (fixes under 30 min)
- Large efforts (new scenarios, major features)

Return structured analysis.`,
  { label: 'analyze:gap-analysis', schema: {
    type: 'object',
    properties: {
      blockers_local: { type: 'array', items: { type: 'object', properties: {
        issue: { type: 'string' }, subsystem: { type: 'string' }, fix_effort: { type: 'string' }
      }, required: ['issue', 'subsystem', 'fix_effort'] }},
      blockers_deploy: { type: 'array', items: { type: 'object', properties: {
        issue: { type: 'string' }, subsystem: { type: 'string' }, fix_effort: { type: 'string' }
      }, required: ['issue', 'subsystem', 'fix_effort'] }},
      missing_features: { type: 'array', items: { type: 'string' } },
      quick_wins: { type: 'array', items: { type: 'object', properties: {
        task: { type: 'string' }, subsystem: { type: 'string' }, minutes: { type: 'number' }
      }, required: ['task', 'subsystem', 'minutes'] }},
      recommended_order: { type: 'array', items: { type: 'string' } },
      overall_status: { type: 'string', enum: ['ready', 'needs_fixes', 'broken'] }
    },
    required: ['blockers_local', 'blockers_deploy', 'recommended_order', 'overall_status']
  }}
);

log(`Gap analysis complete. Status: ${gapAnalysis?.overall_status || 'unknown'}`);
log(`Local blockers: ${gapAnalysis?.blockers_local?.length || 0}`);
log(`Deploy blockers: ${gapAnalysis?.blockers_deploy?.length || 0}`);
log(`Quick wins: ${gapAnalysis?.quick_wins?.length || 0}`);

// ─── Phase 3: Implementation Plan ───
phase('Plan');

const implementationPlan = await agent(
  `You are the TECH LEAD. Create a detailed implementation plan from this gap analysis:

GAP ANALYSIS:
${JSON.stringify(gapAnalysis, null, 2)}

SCOUT DETAILS:
${JSON.stringify(scoutResults.filter(Boolean).map(r => ({subsystem: r.subsystem, critical_issues: r.critical_issues, overall_health: r.overall_health})), null, 2)}

Create a plan with:
1. Content Writer tasks — documentation, KB content for missing scenarios, error messages
2. Frontend Engineer tasks — UI fixes, component implementation, API integration
3. Backend Engineer tasks — API fixes, parser implementation, bug fixes
4. Infra/DevOps tasks — Docker images, Fly config, Vercel config, deploy scripts
5. Tech Lead tasks — code review, architecture decisions, integration verification

Each task must have:
- Clear acceptance criteria
- Dependencies on other tasks
- Estimated effort (S/M/L/XL)
- File paths to modify

Prioritize: make it work LOCAL first, then deploy.

Return the full plan.`,
  { label: 'plan:implementation', schema: {
    type: 'object',
    properties: {
      phases: { type: 'array', items: { type: 'object', properties: {
        phase: { type: 'string' },
        goal: { type: 'string' },
        tasks: { type: 'array', items: { type: 'object', properties: {
          role: { type: 'string', enum: ['content_writer', 'frontend_engineer', 'backend_engineer', 'infra_devops', 'tech_lead'] },
          task: { type: 'string' },
          files: { type: 'array', items: { type: 'string' } },
          effort: { type: 'string', enum: ['S', 'M', 'L', 'XL'] },
          depends_on: { type: 'array', items: { type: 'string' } },
          acceptance: { type: 'string' }
        }, required: ['role', 'task', 'effort', 'acceptance'] }}
      }, required: ['phase', 'goal', 'tasks'] }},
      total_estimated_hours: { type: 'number' },
      critical_path: { type: 'array', items: { type: 'string' } }
    },
    required: ['phases', 'total_estimated_hours', 'critical_path']
  }}
);

log(`Plan created: ${implementationPlan?.phases?.length || 0} phases, ~${implementationPlan?.total_estimated_hours || '?'} hours`);

// ─── Phase 4: Implementation (pipeline critical fixes first, then parallel) ───
phase('Implement');

// Flatten all tasks from the plan
const allTasks = (implementationPlan?.phases || []).flatMap(p => 
  (p.tasks || []).map(t => ({ ...t, phase: p.phase }))
);

if (allTasks.length === 0) {
  log('No implementation tasks identified — system appears healthy');
} else {
  log(`Executing ${allTasks.length} tasks across ${implementationPlan?.phases?.length || 0} phases`);

  // Execute tasks in pipeline: each task runs, then its output feeds next if dependent
  const results = await pipeline(
    allTasks,
    async (task) => {
      const rolePrompt = {
        content_writer: `You are a CONTENT WRITER. Task: ${task.task}. Files: ${(task.files || []).join(', ')}. Acceptance: ${task.acceptance}. Write clear, accurate content.`,
        frontend_engineer: `You are a FRONTEND ENGINEER. Task: ${task.task}. Files: ${(task.files || []).join(', ')}. Acceptance: ${task.acceptance}. Write production-quality React code matching existing patterns. Use Tailwind CSS, match existing component structure.`,
        backend_engineer: `You are a BACKEND ENGINEER. Task: ${task.task}. Files: ${(task.files || []).join(', ')}. Acceptance: ${task.acceptance}. Write production-quality Python/FastAPI code matching existing patterns. Handle errors, add logging.`,
        infra_devops: `You are an INFRA/DEVOPS ENGINEER. Task: ${task.task}. Files: ${(task.files || []).join(', ')}. Acceptance: ${task.acceptance}. Write robust Docker, Fly, Vercel configs. Handle edge cases.`,
        tech_lead: `You are the TECH LEAD. Task: ${task.task}. Files: ${(task.files || []).join(', ')}. Acceptance: ${task.acceptance}. Review code quality, architecture decisions, ensure consistency.`,
      }[task.role] || `Task: ${task.task}. Acceptance: ${task.acceptance}`;

      const result = await agent(rolePrompt, {
        label: `${task.role}:${task.task.substring(0, 40)}`,
        schema: {
          type: 'object',
          properties: {
            task_completed: { type: 'boolean' },
            files_modified: { type: 'array', items: { type: 'string' } },
            summary: { type: 'string' },
            issues_found: { type: 'array', items: { type: 'string' } },
            needs_followup: { type: 'boolean' }
          },
          required: ['task_completed', 'summary']
        }
      });
      
      return { task: task.task, role: task.role, result };
    }
  );

  const completed = results.filter(Boolean).filter(r => r.result?.task_completed).length;
  const failed = results.filter(Boolean).filter(r => !r.result?.task_completed).length;
  log(`Implementation done: ${completed} completed, ${failed} need followup`);
}

// ─── Phase 5: Verification ───
phase('Verify');

const verification = await agent(
  `You are the TECH LEAD doing final verification. 

Review the implementation results and verify:

1. Can the backend start locally? Run: cd backend && python -c "from main import app; print('Backend imports OK')"
2. Can the frontend build? Check systemcraftUI-v3/package.json scripts
3. Are all critical scout issues resolved?
4. Is the system ready for local dev?
5. Is the system ready for Fly.io + Vercel deploy?

Scout findings:
${JSON.stringify(scoutResults.filter(Boolean).map(r => ({subsystem: r.subsystem, critical_issues: r.critical_issues?.length || 0, overall_health: r.overall_health})), null, 2)}

Gap analysis: ${gapAnalysis?.overall_status || 'unknown'}

Produce a final readiness report with:
- What's verified working
- What still needs attention
- Deploy readiness checklist
- Recommended next steps for the user

Be specific — reference exact files and commands.`,
  { label: 'verify:final-report', schema: {
    type: 'object',
    properties: {
      backend_ready: { type: 'boolean' },
      frontend_ready: { type: 'boolean' },
      local_dev_ready: { type: 'boolean' },
      deploy_ready: { type: 'boolean' },
      verified_working: { type: 'array', items: { type: 'string' } },
      still_needs_attention: { type: 'array', items: { type: 'object', properties: {
        issue: { type: 'string' }, priority: { type: 'string' }, who_should_fix: { type: 'string' }
      }, required: ['issue', 'priority'] }},
      deploy_checklist: { type: 'array', items: { type: 'object', properties: {
        step: { type: 'string' }, status: { type: 'string', enum: ['ready', 'pending', 'blocked'] }
      }, required: ['step', 'status'] }},
      next_steps: { type: 'array', items: { type: 'string' } }
    },
    required: ['backend_ready', 'frontend_ready', 'local_dev_ready', 'deploy_ready', 'next_steps']
  }}
);

log('=== FINAL VERIFICATION REPORT ===');
log(`Backend ready: ${verification?.backend_ready}`);
log(`Frontend ready: ${verification?.frontend_ready}`);
log(`Local dev ready: ${verification?.local_dev_ready}`);
log(`Deploy ready: ${verification?.deploy_ready}`);
log(`Working: ${(verification?.verified_working || []).length} items`);
log(`Needs attention: ${(verification?.still_needs_attention || []).length} items`);

return {
  scouts: scoutResults.filter(Boolean).map(r => ({
    subsystem: r.subsystem,
    health: r.overall_health,
    critical_count: r.critical_issues?.length || 0
  })),
  gap_analysis: gapAnalysis,
  plan: implementationPlan ? {
    phases: implementationPlan.phases?.length || 0,
    total_hours: implementationPlan.total_estimated_hours,
    critical_path: implementationPlan.critical_path
  } : null,
  verification: verification,
};
