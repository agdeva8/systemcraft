#!/usr/bin/env bash
# Shared helpers for deploy scripts.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FRONTEND_DIR="$ROOT/systemcraftUI-v3"

# Env names
PROD_FLY_APP="systemcraft-api"
STAGE_FLY_APP="systemcraft-api-stage"
PROD_FLY_TOML="$ROOT/backend/fly.toml"
STAGE_FLY_TOML="$ROOT/backend/fly.stage.toml"

# Stage URLs
STAGE_API_URL="https://systemcraft-api-stage.fly.dev"
PROD_API_URL="https://systemcraft-api.fly.dev"
STAGE_FRONTEND_ALIAS="systemcraft-stage.vercel.app"

log()  { printf "\033[1;36m>>> %s\033[0m\n" "$*"; }
warn() { printf "\033[1;33m!!  %s\033[0m\n" "$*" >&2; }
err()  { printf "\033[1;31mxx  %s\033[0m\n" "$*" >&2; }

require_clean_tree() {
  if [[ -n "$(git -C "$ROOT" status --porcelain)" ]]; then
    err "Working tree dirty. Commit or stash before deploying."
    exit 1
  fi
}

require_branch() {
  local want="$1"
  local have
  have=$(git -C "$ROOT" rev-parse --abbrev-ref HEAD)
  if [[ "$have" != "$want" ]]; then
    err "Wrong branch: on '$have', need '$want'. Run: git checkout $want"
    exit 1
  fi
}

fly_deploy() {
  local app="$1" toml="$2"
  log "fly deploy → $app"
  ( cd "$ROOT" && flyctl deploy \
      --app "$app" \
      --config "$toml" \
      --dockerfile backend/Dockerfile )
}

fly_health_check() {
  local url="$1"
  local attempts="${FLY_HEALTH_ATTEMPTS:-6}"
  local sleep_s="${FLY_HEALTH_SLEEP:-10}"
  log "health check: $url/health (up to $attempts attempts, ${sleep_s}s apart)"
  local i=1
  while [[ $i -le $attempts ]]; do
    if curl -sf -m 10 "$url/health" >/dev/null; then
      log "health OK (attempt $i)"
      return 0
    fi
    if [[ $i -lt $attempts ]]; then
      warn "health check attempt $i/$attempts failed — retrying in ${sleep_s}s"
      sleep "$sleep_s"
    fi
    i=$((i + 1))
  done
  err "health check failed after $attempts attempts — aborting"
  exit 1
}

vercel_deploy_prod() {
  log "vercel deploy --prod"
  ( cd "$FRONTEND_DIR" && vercel deploy --prod --yes )
}

vercel_deploy_stage() {
  log "vercel deploy (preview) → alias $STAGE_FRONTEND_ALIAS"
  local logf=/tmp/sc_deploy_stage_frontend.log
  ( cd "$FRONTEND_DIR" && vercel deploy --yes ) 2>&1 | tee "$logf"
  local url
  url=$(grep -Eo 'https://[A-Za-z0-9.-]+\.vercel\.app' "$logf" | tail -1)
  if [[ -z "$url" ]]; then
    err "Could not parse Vercel URL from output. See $logf"
    exit 1
  fi
  log "preview URL: $url"
  log "aliasing → https://$STAGE_FRONTEND_ALIAS"
  ( cd "$FRONTEND_DIR" && vercel alias set "$url" "$STAGE_FRONTEND_ALIAS" )
}
