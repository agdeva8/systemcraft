#!/usr/bin/env bash
# Deploy current branch (or whatever's in the tree) to STAGE.
#   ./scripts/deploy-stage.sh            # backend + frontend
#   ./scripts/deploy-stage.sh backend
#   ./scripts/deploy-stage.sh frontend
#
# Stage targets:
#   backend  → Fly app systemcraft-api-stage  (fly.stage.toml)
#   frontend → Vercel preview, aliased to systemcraft-stage.vercel.app
#
# Branch hint: stage is meant to track `develop`, but we don't hard-require it
# so you can push experiments. Use deploy-prod.sh for prod, which IS strict.
set -euo pipefail
source "$(dirname "$0")/_common.sh"

target="${1:-all}"

deploy_backend_stage() {
  fly_deploy "$STAGE_FLY_APP" "$STAGE_FLY_TOML"
  fly_health_check "$STAGE_API_URL"
}

deploy_frontend_stage() {
  vercel_deploy_stage
}

case "$target" in
  backend)  deploy_backend_stage ;;
  frontend) deploy_frontend_stage ;;
  all)      deploy_backend_stage; deploy_frontend_stage ;;
  *) err "usage: $0 [backend|frontend|all]"; exit 1 ;;
esac

log "stage deploy complete"
log "  api:      $STAGE_API_URL"
log "  frontend: https://$STAGE_FRONTEND_ALIAS"
