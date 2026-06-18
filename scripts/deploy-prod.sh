#!/usr/bin/env bash
# Deploy to PROD. Strict: must be on `main` with a clean tree.
# Use promote-to-prod.sh if you want to fast-forward develop → main first.
#   ./scripts/deploy-prod.sh            # backend + frontend
#   ./scripts/deploy-prod.sh backend
#   ./scripts/deploy-prod.sh frontend
set -euo pipefail
source "$(dirname "$0")/_common.sh"

target="${1:-all}"

require_branch main
require_clean_tree

deploy_backend_prod() {
  fly_deploy "$PROD_FLY_APP" "$PROD_FLY_TOML"
  fly_health_check "$PROD_API_URL"
}

deploy_frontend_prod() {
  vercel_deploy_prod
}

case "$target" in
  backend)  deploy_backend_prod ;;
  frontend) deploy_frontend_prod ;;
  all)      deploy_backend_prod; deploy_frontend_prod ;;
  *) err "usage: $0 [backend|frontend|all]"; exit 1 ;;
esac

log "prod deploy complete"
log "  api:      $PROD_API_URL"
log "  frontend: https://systemcraft.app  (or whatever your prod alias is)"
