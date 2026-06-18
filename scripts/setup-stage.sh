#!/usr/bin/env bash
# One-time setup for stage env: seed safe defaults onto systemcraft-api-stage,
# then print the per-environment secrets you still need to set manually.
#
# Idempotent — safe to re-run.
set -euo pipefail
source "$(dirname "$0")/_common.sh"

APP="$STAGE_FLY_APP"

log "seeding stage defaults on $APP"
# SESSION_APP_PREFIX=scs isolates stage session apps (scs-<id>) from prod
# session apps (sc-<id>). Startup cleanup only matches its own prefix, so
# stage and prod can both run cleanup safely.
flyctl secrets set --app "$APP" --stage \
  SESSION_BACKEND=fly \
  SESSION_APP_PREFIX=scs \
  FLY_ORG=personal \
  FLY_REGION=iad \
  FLY_IMAGE_BASE=registry.fly.io/systemcraft-api
# --stage = don't trigger a deploy. Defaults are applied on next deploy.

cat <<'EOF'

────────────────────────────────────────────────────────────────────
Remaining secrets you must set MANUALLY (sensitive values):

  flyctl secrets set --app systemcraft-api-stage \
    FLY_API_TOKEN=$(flyctl tokens create org -x 8760h | tail -1) \
    ANTHROPIC_API_KEY=sk-ant-... \
    SUPABASE_URL=https://...supabase.co \
    SUPABASE_ANON_KEY=... \
    SUPABASE_JWT_SECRET=... \
    SUPABASE_SERVICE_ROLE_KEY=... \
    K6_SERVICE_URL=https://systemcraft-k6.fly.dev

Tips:
  - You can reuse the prod ANTHROPIC_API_KEY if you accept shared quota.
  - Use a SEPARATE Supabase project for stage so test users don't pollute prod.
  - K6_SERVICE_URL can point to the shared prod k6 app (it's stateless).
  - Session apps on stage are named `scs-<id8>`; prod stays `sc-<id8>`.
    Cleanup loops on each env only touch their own prefix, so SKIP_STARTUP_CLEANUP
    is NOT needed.

After secrets are set, deploy:
  ./scripts/deploy-stage.sh backend
  ./scripts/deploy-stage.sh frontend

Then keep stage at 1 machine (sessions are in-memory):
  flyctl scale count 1 --app systemcraft-api-stage
────────────────────────────────────────────────────────────────────
EOF
