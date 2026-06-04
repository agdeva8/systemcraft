#!/usr/bin/env bash
set -euo pipefail

# ──────────────────────────────────────────────
# SystemCraft Deploy Script
# Usage: ./deploy.sh [--rebuild-app] [--ci] {target...}
#
# Targets:
#   frontend              Deploy systemcraftUI-v3 to Vercel (production)
#   backend               Deploy systemcraft-api to Fly.io (production)
#   images                Build + push datastore images to Fly registry
#   stream-proc-images    Tag + push stream_proc images (no rebuild)
#   write-scaling-images  Tag + push write_scaling images (no rebuild)
#   rate-limiting-images  Tag + push rate_limiting images (no rebuild)
#   fan-out-images        Tag + push fan_out images (no rebuild)
#   search-images         Tag + push search images (no rebuild)
#   consistency-images    Tag + push consistency images (no rebuild)
#   all                   Deploy backend + frontend (production)
#
#   staging-backend       Deploy to staging-systemcraft-api (Fly)
#   staging-frontend      Deploy frontend preview to Vercel
#   staging-all           Deploy both to staging
#   staging-smoke         Run smoke tests against staging
#
#   smoke                 Run smoke tests against production
#   rollback-backend      Rollback Fly backend to a prior release
#   rollback-frontend     Rollback Vercel frontend to previous deploy
#
# Flags:
#   --rebuild-app    Rebuild + push url-shortener-app-latest (DANGER: see IPv6 note).
#                    Without this flag, deploy_images() pushes only datastore images.
#   --ci             Run in CI mode — skip interactive prompts, use env vars for auth.
#   --json           Output results as JSON (for CI parsing).
#
# ══ IPv6 entrypoint: why --rebuild-app is gated ══
#
# The deployed app image (registry.fly.io/systemcraft-api:url-shortener-app-latest)
# runs uvicorn with `--host ::` (IPv6) so k6 can reach it over Fly's 6PN (private
# IPv6 network). The source Dockerfile at infra/images/url_shortener/app/Dockerfile
# currently binds `uvicorn --host 0.0.0.0` (IPv4 only). Rebuilding from source
# without updating the entrypoint to `--host ::` will:
#   (a) bind 0.0.0.0 only → k6's raw-IPv6 target becomes unreachable
#   (b) regress all url_shortener scenarios on Fly
#
# Also note: docker buildx builder instances must be configured to listen on IPv6
# when building from an IPv6-only environment (e.g., a Fly machine). If buildx
# fails with "connection refused," the builder may need `docker buildx create --use
# --driver-opt network=host` to share the host's IPv6 stack.
#
# Only pass --rebuild-app after verifying the app Dockerfile entrypoint binds :: and
# the buildx builder is IPv6-capable.
# ──────────────────────────────────────────────

SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
CYAN='\033[0;36m'
NC='\033[0m'

die()  { echo -e "${RED}ERROR:${NC} $*" >&2; exit 1; }
info() { echo -e "${CYAN}══>${NC} $*"; }
ok()   { echo -e "${GREEN}✓${NC} $*"; }
warn() { echo -e "${YELLOW}⚠${NC}  $*"; }

# ── flag parsing ──────────────────────────────
REBUILD_APP=false
CI_MODE=false
JSON_OUTPUT=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    --rebuild-app)
      REBUILD_APP=true
      shift
      ;;
    --ci)
      CI_MODE=true
      shift
      ;;
    --json)
      JSON_OUTPUT=true
      shift
      ;;
    -h|--help)
      echo "Usage: $0 [--rebuild-app] [--ci] {target...}"
      echo ""
      echo "Production targets:"
      echo "  frontend            Deploy systemcraftUI-v3 to Vercel (production)"
      echo "  backend             Deploy systemcraft-api to Fly.io (production)"
      echo "  images                Build + push datastore images to Fly registry"
      echo "  stream-proc-images    Tag + push stream_proc images (no rebuild)"
      echo "  write-scaling-images  Tag + push write_scaling images (no rebuild)"
      echo "  rate-limiting-images  Tag + push rate_limiting images (no rebuild)"
      echo "  fan-out-images        Tag + push fan_out images (no rebuild)"
      echo "  search-images         Tag + push search images (no rebuild)"
      echo "  consistency-images    Tag + push consistency images (no rebuild)"
      echo "  all                   Deploy backend + frontend (production)"
      echo ""
      echo "Staging targets:"
      echo "  staging-backend     Deploy to staging-systemcraft-api (Fly)"
      echo "  staging-frontend    Deploy frontend preview to Vercel with staging alias"
      echo "  staging-all         Deploy both backend + frontend to staging"
      echo "  staging-smoke       Run smoke tests against staging"
      echo ""
      echo "Operations:"
      echo "  smoke               Run smoke tests against production"
      echo "  rollback-backend    Rollback Fly backend to a prior release"
      echo "  rollback-frontend   Rollback Vercel frontend to previous production deploy"
      echo ""
      echo "Flags:"
      echo "  --rebuild-app  Rebuild + push url-shortener-app-latest (off by default)"
      echo "  --ci           CI mode — skips interactive prompts"
      echo "  --json         Output results as JSON (for CI parsing)"
      exit 0
      ;;
    --*)
      die "Unknown flag: $1"
      ;;
    *)
      break
      ;;
  esac
done

target="${1:-}"
VALID_TARGETS=(
  frontend backend images stream-proc-images write-scaling-images rate-limiting-images fan-out-images search-images consistency-images all
  staging-backend staging-frontend staging-all staging-smoke
  smoke
  rollback-backend rollback-frontend
)
[[ -z "$target" ]] && die "Usage: $0 [--rebuild-app] {target}. Use --help for all targets."
valid=false
for t in "${VALID_TARGETS[@]}"; do
  [[ "$target" == "$t" ]] && valid=true && break
done
[[ "$valid" == "false" ]] && die "Invalid target '$target'. Use --help for all targets."

LOGFILE="/tmp/sc_deploy_${target//\//_}.log"

# ── CI mode adjustments ─────────────────────
if $CI_MODE; then
  # In CI, vercel/flyctl use token-based auth from env vars
  export VERCEL_ORG_ID="${VERCEL_ORG_ID:-}"
  export VERCEL_PROJECT_ID="${VERCEL_PROJECT_ID:-}"
  export FLY_API_TOKEN="${FLY_API_TOKEN:-}"
  info "CI mode: using env-var authentication"
fi

# ── helpers ──────────────────────────────────

log_and_run() {
  local label="$1"
  shift
  info "$label"
  echo "──────────────────────────────────────────────" >> "$LOGFILE"
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] $label" >> "$LOGFILE"
  echo "COMMAND: $*" >> "$LOGFILE"
  if "$@" 2>&1 | tee -a "$LOGFILE"; then
    ok "$label — succeeded"
    return 0
  else
    echo -e "${RED}✗${NC} $label — failed (see $LOGFILE)"
    return 1
  fi
}

# ── targets ──────────────────────────────────

# ── pre-deploy secrets check ─────────────────

check_fly_secrets() {
  local app="${1:-systemcraft-api}"
  local required=("FLY_IMAGE_BASE" "ANTHROPIC_API_KEY")
  local missing=()
  local secret_list

  info "Checking Fly secrets for app: $app"

  # Verify flyctl is available
  if ! command -v flyctl &>/dev/null; then
    warn "flyctl not found — skipping Fly secrets check"
    return 0
  fi

  # Fetch secrets list (flyctl writes table to stderr)
  secret_list="$(flyctl secrets list -a "$app" 2>&1)" || {
    warn "flyctl secrets list failed — is flyctl authenticated? Skipping check."
    warn "Raw output: ${secret_list:0:200}"
    return 0
  }

  # Check each required secret (parse the table: first column is NAME)
  for secret in "${required[@]}"; do
    if echo "$secret_list" | awk '{print $1}' | grep -qw "$secret"; then
      ok "Fly secret '$secret' is set"
    else
      echo -e "${RED}✗${NC} Secret '${RED}$secret${NC}' is MISSING from $app"
      missing+=("$secret")
    fi
  done

  # Summarize
  if [[ ${#missing[@]} -gt 0 ]]; then
    echo ""
    echo -e "${RED}══════════════════════════════════════════════${NC}"
    echo -e "${RED}  WARNING: Required Fly secrets are missing:${NC}"
    for m in "${missing[@]}"; do
      local impact
      case "$m" in
        FLY_IMAGE_BASE)     impact="Fly image name translation won't work — session creation may fail on Fly" ;;
        ANTHROPIC_API_KEY)  impact="Socratic tutor (Claude Opus) will be unavailable — /diagnose returns a mock response" ;;
        *)                  impact="unknown" ;;
      esac
      echo -e "${RED}    $m  →  $impact${NC}"
    done
    echo -e "${RED}══════════════════════════════════════════════${NC}"
    echo ""
    # Non-fatal: continue deploy but surface the gap
    return 0
  else
    ok "All required Fly secrets verified for $app"
    return 0
  fi
}

deploy_frontend() {
  info "Deploying frontend (systemcraftUI-v3 → Vercel)..."
  cd "$PROJECT_ROOT/systemcraftUI-v3"
  if log_and_run "Vercel deploy" vercel --prod; then
    echo -e "${GREEN}✔ Frontend deployed to Vercel${NC}"
  else
    die "Frontend deploy failed"
  fi
}

deploy_backend() {
  check_fly_secrets
  info "Deploying backend (systemcraft-api → Fly.io)..."
  cd "$PROJECT_ROOT"
  if log_and_run "Fly deploy" flyctl deploy \
    --app systemcraft-api \
    --config backend/fly.toml \
    --dockerfile backend/Dockerfile; then
    ok "Backend deploy submitted, checking health..."
    sleep 5
    local health_result
    health_result="$(curl -sf https://systemcraft-api.fly.dev/health 2>&1)" || true
    if [[ -n "$health_result" ]]; then
      echo -e "${GREEN}✔ Health check passed:${NC} $health_result"
    else
      echo -e "${RED}⚠ Health check failed or returned empty${NC}"
    fi
  else
    die "Backend deploy failed"
  fi
}

deploy_images() {
  info "Building and pushing Docker images..."
  cd "$PROJECT_ROOT"

  if ! log_and_run "flyctl auth docker" flyctl auth docker; then
    die "Docker auth failed"
  fi

  local images_ok=true

  # ── url-shortener-app-latest rebuild (GATED) ──
  # The deployed image entrypoint binds uvicorn --host :: for Fly 6PN.
  # Rebuilding from source (which binds 0.0.0.0) regresses k6 connectivity.
  # Only rebuild when explicitly opted in with --rebuild-app.
  #
  # See the "IPv6 entrypoint" comment block at the top of this file for full details.
  if $REBUILD_APP; then
    warn "REBUILD_APP enabled — will rebuild url-shortener-app-latest from source"
    warn "Verify infra/images/url_shortener/app/entrypoint.sh binds uvicorn --host ::"
    warn "before deploying to Fly, or k6 will be unable to reach the app over 6PN."
    log_and_run "url-shortener-app (REBUILD)" docker buildx build \
      --platform linux/amd64 \
      -f infra/images/url_shortener/app/Dockerfile \
      -t registry.fly.io/systemcraft-api:url-shortener-app-latest \
      --push . || images_ok=false
  else
    info "Skipping url-shortener-app-latest rebuild (pass --rebuild-app to include)"
    info "Only datastore images will be built and pushed."
  fi

  log_and_run "url-shortener-postgres" docker buildx build \
    --platform linux/amd64 \
    -f infra/images/url_shortener/state0_baseline/Dockerfile \
    -t registry.fly.io/systemcraft-api:url-shortener-postgres-latest \
    --push . || images_ok=false

  log_and_run "url-shortener-base" docker buildx build \
    --platform linux/amd64 \
    -f infra/images/url_shortener/Dockerfile.base \
    -t registry.fly.io/systemcraft-api:url-shortener-base-latest \
    --push . 2>/dev/null || true

  if $images_ok; then
    ok "All images built and pushed"
  else
    echo -e "${RED}⚠ Some image builds failed — check logs above${NC}"
  fi
}

# ── stream_proc image push (tag existing local images, no rebuild) ──
deploy_stream_proc_images() {
  info "Pushing stream_proc images to Fly registry..."
  cd "$PROJECT_ROOT"

  if ! log_and_run "flyctl auth docker" flyctl auth docker; then
    die "Docker auth failed"
  fi

  local REGISTRY="registry.fly.io/systemcraft-api"

  # Validate local images exist and are linux/amd64
  local sp_images=(
    "sc/stream_proc-state0_baseline:latest:stream_proc-state0_baseline-latest"
    "sc/stream_proc-state1_kafka:latest:stream_proc-state1_kafka-latest"
    "sc/stream_proc-state2_at_least_once:latest:stream_proc-state2_at_least_once-latest"
    "sc/stream_proc-state3_consumer_lag:latest:stream_proc-state3_consumer_lag-latest"
  )

  for entry in "${sp_images[@]}"; do
    local local_tag remote_suffix arch
    IFS=":" read -r local_tag _ _ remote_suffix <<< "$entry"
    local remote_tag="${REGISTRY}:${remote_suffix}"
    arch="$(docker image inspect "$local_tag" --format '{{.Architecture}}' 2>/dev/null)" || true
    if [[ "$arch" != "amd64" ]]; then
      die "$local_tag missing or not amd64 (got: ${arch:-NOT FOUND}) — rebuild via scripts/build-images.sh first"
    fi
    log_and_run "tag $local_tag" docker tag "$local_tag" "$remote_tag"
    log_and_run "push $remote_tag" docker push "$remote_tag"
  done

  # Remote verification
  for entry in "${sp_images[@]}"; do
    local local_tag remote_suffix
    IFS=":" read -r local_tag _ _ remote_suffix <<< "$entry"
    local remote_tag="${REGISTRY}:${remote_suffix}"
    if docker buildx imagetools inspect "$remote_tag" >/dev/null 2>&1; then
      ok "Verified remote: $remote_tag"
    else
      echo -e "${RED}⚠ Remote verification failed: $remote_tag${NC}"
    fi
  done

  ok "Stream_proc images pushed"
}

# ── Generic scenario image push helper ──────────
# Usage: push_scenario_images <scenario_slug> <app_registry_suffix> <state1> [state2] [state3] [...]
# Each state entry is "local_tag|remote_suffix"
push_scenario_images() {
  local scenario="$1"; shift
  info "Pushing ${scenario} images to Fly registry..."
  cd "$PROJECT_ROOT"

  if ! log_and_run "flyctl auth docker" flyctl auth docker; then
    die "Docker auth failed"
  fi

  local REGISTRY="registry.fly.io/systemcraft-api"
  local images_ok=true

  for entry in "$@"; do
    local local_tag remote_suffix
    IFS="|" read -r local_tag remote_suffix <<< "$entry"
    local remote_tag="${REGISTRY}:${remote_suffix}"
    local arch
    arch="$(docker image inspect "$local_tag" --format '{{.Architecture}}' 2>/dev/null)" || true
    if [[ "$arch" != "amd64" ]]; then
      warn "$local_tag missing or not amd64 (got: ${arch:-NOT FOUND}) — skipping"
      images_ok=false
      continue
    fi
    log_and_run "tag $local_tag" docker tag "$local_tag" "$remote_tag"
    log_and_run "push $remote_tag" docker push "$remote_tag"
    if docker buildx imagetools inspect "$remote_tag" >/dev/null 2>&1; then
      ok "Verified remote: $remote_tag"
    else
      warn "Remote verification failed: $remote_tag"
      images_ok=false
    fi
  done

  if $images_ok; then
    ok "${scenario} images pushed"
  else
    warn "Some ${scenario} image pushes failed — check logs above"
  fi
}

# ── Individual scenario image push targets ───────

deploy_write_scaling_images() {
  push_scenario_images "write_scaling" \
    "sc/write_scaling-state0_baseline:latest|write_scaling-state0_baseline-latest" \
    "sc/write_scaling-state1_async_queue:latest|write_scaling-state1_async_queue-latest" \
    "sc/write_scaling-state2_lsm_compaction:latest|write_scaling-state2_lsm_compaction-latest" \
    "sc/write_scaling-base:latest|write_scaling-base-latest"
}

deploy_rate_limiting_images() {
  push_scenario_images "rate_limiting" \
    "sc/rate_limiting-state0_baseline:latest|rate_limiting-state0_baseline-latest" \
    "sc/rate_limiting-state1_token_bucket:latest|rate_limiting-state1_token_bucket-latest" \
    "sc/rate_limiting-state2_sliding_window:latest|rate_limiting-state2_sliding_window-latest" \
    "sc/rate_limiting-base:latest|rate_limiting-base-latest"
}

deploy_fan_out_images() {
  push_scenario_images "fan_out" \
    "sc/fan_out-state0_baseline:latest|fan_out-state0_baseline-latest" \
    "sc/fan_out-state1_fan_out_read:latest|fan_out-state1_fan_out_read-latest" \
    "sc/fan_out-state2_write_amplification:latest|fan_out-state2_write_amplification-latest" \
    "sc/fan_out-base:latest|fan_out-base-latest"
}

deploy_search_images() {
  push_scenario_images "search" \
    "sc/search-state0_baseline:latest|search-state0_baseline-latest" \
    "sc/search-state1_inverted_index:latest|search-state1_inverted_index-latest" \
    "sc/search-state2_index_refresh_lag:latest|search-state2_index_refresh_lag-latest" \
    "sc/search-base:latest|search-base-latest"
}

deploy_consistency_images() {
  push_scenario_images "consistency" \
    "sc/consistency-state0_baseline:latest|consistency-state0_baseline-latest" \
    "sc/consistency-state1_two_phase_commit:latest|consistency-state1_two_phase_commit-latest" \
    "sc/consistency-state2_saga_pattern:latest|consistency-state2_saga_pattern-latest" \
    "sc/consistency-base:latest|consistency-base-latest"
}

# ── staging targets ──────────────────────────────

deploy_staging_backend() {
  check_fly_secrets "staging-systemcraft-api"
  info "Deploying backend to staging (staging-systemcraft-api → Fly.io)..."
  cd "$PROJECT_ROOT"
  if log_and_run "Fly staging deploy" flyctl deploy \
    --app staging-systemcraft-api \
    --config backend/fly.staging.toml \
    --dockerfile backend/Dockerfile; then
    ok "Staging backend deploy submitted, checking health..."
    sleep 5
    local health_result
    health_result="$(curl -sf https://staging-systemcraft-api.fly.dev/health 2>&1)" || true
    if [[ -n "$health_result" ]]; then
      echo -e "${GREEN}✔ Staging health check passed:${NC} $health_result"
    else
      warn "Staging health check returned empty — may still be booting"
    fi
  else
    die "Staging backend deploy failed"
  fi
}

deploy_staging_frontend() {
  info "Deploying frontend to staging (systemcraftUI-v3 → Vercel preview)..."
  cd "$PROJECT_ROOT/systemcraftUI-v3"

  # Set staging backend URL for the build
  export VITE_API_URL="https://staging-systemcraft-api.fly.dev"

  if $CI_MODE; then
    # CI path: build with env var, deploy prebuilt
    if ! log_and_run "npm ci" npm ci; then
      die "npm ci failed"
    fi
    if ! log_and_run "Vite build (staging)" npm run build; then
      die "Frontend build failed"
    fi
    local deploy_url
    deploy_url=$(vercel deploy --prebuilt --token="${VERCEL_TOKEN:-}" --yes 2>&1 | tail -1) || die "Vercel preview deploy failed"
  else
    # Local path: vercel handles build
    local deploy_url
    deploy_url=$(vercel --yes 2>&1 | tail -1) || die "Vercel preview deploy failed"
  fi

  ok "Staging frontend deployed: $deploy_url"

  # Set staging alias
  if log_and_run "Vercel alias (staging)" vercel alias set "$deploy_url" staging-systemcraft-ui.vercel.app \
    ${VERCEL_TOKEN:+--token="$VERCEL_TOKEN"} \
    ${VERCEL_ORG_ID:+--scope="$VERCEL_ORG_ID"} \
    --yes 2>&1; then
    ok "Staging alias: https://staging-systemcraft-ui.vercel.app"
  else
    warn "Staging alias may already be set"
  fi

  echo -e "${GREEN}✔ Staging frontend: https://staging-systemcraft-ui.vercel.app${NC}"
}

deploy_staging_all() {
  deploy_staging_backend
  deploy_staging_frontend
  ok "Staging deploy complete (backend + frontend)"
}

# ── smoke tests ─────────────────────────────────

run_smoke_tests() {
  local target_env="${1:-production}"
  local backend_url frontend_url

  if [[ "$target_env" == "staging" ]]; then
    backend_url="${SMOKE_BACKEND_URL:-https://staging-systemcraft-api.fly.dev}"
    frontend_url="${SMOKE_FRONTEND_URL:-https://staging-systemcraft-ui.vercel.app}"
  else
    backend_url="${SMOKE_BACKEND_URL:-https://systemcraft-api.fly.dev}"
    frontend_url="${SMOKE_FRONTEND_URL:-https://systemcraft-ui-v2.vercel.app}"
  fi

  info "Running smoke tests against $target_env ($backend_url)..."
  local smoke_script="$PROJECT_ROOT/scripts/smoke-tests.sh"

  if [[ ! -x "$smoke_script" ]]; then
    chmod +x "$smoke_script" 2>/dev/null || die "smoke-tests.sh not found at $smoke_script"
  fi

  # Run smoke tests, capture output
  local smoke_log="/tmp/sc_smoke_${target_env}.log"
  local smoke_exit=0

  BACKEND_URL="$backend_url" \
  FRONTEND_URL="$frontend_url" \
  SMOKE_TIMEOUT="${SMOKE_TIMEOUT:-120}" \
  SMOKE_RETRIES="${SMOKE_RETRIES:-3}" \
  SMOKE_BOOT_WAIT="${SMOKE_BOOT_WAIT:-90}" \
  bash "$smoke_script" 2>&1 | tee "$smoke_log" || smoke_exit=$?

  if [[ $smoke_exit -eq 0 ]]; then
    ok "Smoke tests ($target_env) passed"
  else
    echo -e "${RED}✗ Smoke tests ($target_env) FAILED (exit code $smoke_exit)${NC}"
    echo "Full log: $smoke_log"
    return $smoke_exit
  fi
}

# ── rollback ─────────────────────────────────────

rollback_backend() {
  local target_app="${1:-systemcraft-api}"
  local target_release="${2:-}"

  info "Rolling back $target_app..."

  if ! command -v flyctl &>/dev/null; then
    die "flyctl not found — cannot rollback"
  fi

  # Get the last successful release before current
  if [[ -z "$target_release" ]]; then
    info "No specific release provided — finding previous stable release..."
    target_release=$(flyctl releases -a "$target_app" --json 2>/dev/null | \
      python3 -c "
import sys, json
releases = json.load(sys.stdin)
# Find the most recent successful release that is not the current one
stable = None
for r in releases:
    if r.get('status') == 'failed':
        continue
    if stable is None:
        stable = r  # first one is current
        continue
    # This is the previous stable release
    print(r['id'])
    break
" 2>/dev/null) || true

    if [[ -z "$target_release" || "$target_release" == "null" ]]; then
      die "Could not determine previous stable release for $target_app"
    fi
  fi

  warn "Rolling back $target_app to release: $target_release"

  # Get the image from the target release
  local rollback_image
  rollback_image=$(flyctl releases -a "$target_app" --json 2>/dev/null | \
    python3 -c "
import sys, json
releases = json.load(sys.stdin)
target = next((r for r in releases if r['id'] == '$target_release'), None)
if target:
    print(target.get('image_ref', ''))
" 2>/dev/null) || true

  if [[ -z "$rollback_image" || "$rollback_image" == "null" ]]; then
    die "Could not determine image for release $target_release of $target_app"
  fi

  info "Redeploying previous image: $rollback_image"
  if log_and_run "Fly rollback deploy" flyctl deploy \
    --app "$target_app" \
    --image "$rollback_image" \
    ${CI_MODE:+--strategy rolling} \
    --remote-only; then
    ok "Rollback deployed — checking health..."
    sleep 5
    local app_url
    if [[ "$target_app" == "staging-systemcraft-api" ]]; then
      app_url="https://staging-systemcraft-api.fly.dev"
    else
      app_url="https://systemcraft-api.fly.dev"
    fi
    local health_code
    health_code=$(curl -s -o /dev/null -w '%{http_code}' "$app_url/health" --max-time 15 --connect-timeout 10 || echo "000")
    if [[ "$health_code" == "200" ]]; then
      ok "Rollback verified — $target_app healthy at HTTP $health_code"
    else
      warn "Rollback deployed but health check returned HTTP $health_code"
    fi
  else
    die "Rollback deploy failed for $target_app"
  fi
}

rollback_frontend() {
  info "Rolling back Vercel frontend..."

  cd "$PROJECT_ROOT/systemcraftUI-v3"

  if log_and_run "Vercel rollback" vercel rollback \
    ${VERCEL_TOKEN:+--token="$VERCEL_TOKEN"} --yes 2>&1; then
    ok "Frontend rollback complete"
  else
    die "Vercel rollback failed"
  fi
}

# ── main ─────────────────────────────────────

: > "$LOGFILE"
echo "[$(date '+%Y-%m-%d %H:%M:%S')] Deploy started — target: ${target}" >> "$LOGFILE"
echo "[$(date '+%Y-%m-%d %H:%M:%S')] REBUILD_APP=${REBUILD_APP}" >> "$LOGFILE"

case "$target" in
  frontend)
    deploy_frontend
    ;;
  backend)
    deploy_backend
    ;;
  images)
    deploy_images
    ;;
  stream-proc-images)
    deploy_stream_proc_images
    ;;
  write-scaling-images)
    deploy_write_scaling_images
    ;;
  rate-limiting-images)
    deploy_rate_limiting_images
    ;;
  fan-out-images)
    deploy_fan_out_images
    ;;
  search-images)
    deploy_search_images
    ;;
  consistency-images)
    deploy_consistency_images
    ;;
  all)
    deploy_backend
    deploy_frontend
    ok "Full deploy complete (backend + frontend)"
    ;;

  # ── staging targets ──
  staging-backend)
    deploy_staging_backend
    ;;
  staging-frontend)
    deploy_staging_frontend
    ;;
  staging-all)
    deploy_staging_all
    ;;
  staging-smoke)
    run_smoke_tests "staging"
    ;;

  # ── operations ──
  smoke)
    run_smoke_tests "production"
    ;;
  rollback-backend)
    rollback_backend "${2:-systemcraft-api}" "${3:-}"
    ;;
  rollback-frontend)
    rollback_frontend
    ;;
esac

echo ""
echo -e "${GREEN}══════════════════════════════════════════${NC}"
echo -e "${GREEN}  Deploy (${target}) finished${NC}"
echo -e "${GREEN}  Log: ${LOGFILE}${NC}"
echo -e "${GREEN}══════════════════════════════════════════${NC}"
