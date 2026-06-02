#!/usr/bin/env bash
set -euo pipefail

# ──────────────────────────────────────────────
# SystemCraft Deploy Script
# Usage: ./deploy.sh frontend | backend | images | stream-proc-images | all
# ──────────────────────────────────────────────

SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

RED='\033[0;31m'
GREEN='\033[0;32m'
CYAN='\033[0;36m'
NC='\033[0m'

die()  { echo -e "${RED}ERROR:${NC} $*" >&2; exit 1; }
info() { echo -e "${CYAN}══>${NC} $*"; }
ok()   { echo -e "${GREEN}✓${NC} $*"; }

target="${1:-}"
[[ -z "$target" ]] && die "Usage: $0 {frontend|backend|images|stream-proc-images|all}"
[[ "$target" != "frontend" && "$target" != "backend" && "$target" != "images" && "$target" != "stream-proc-images" && "$target" != "all" ]] \
  && die "Invalid target '$target'. Choose from: frontend, backend, images, stream-proc-images, all"

LOGFILE="/tmp/sc_deploy_${target}.log"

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

deploy_frontend() {
  info "Deploying frontend (systemcraftUI-v2 → Vercel)..."
  cd "$PROJECT_ROOT/systemcraftUI-v2"
  if log_and_run "Vercel deploy" vercel --prod; then
    echo -e "${GREEN}✔ Frontend deployed to Vercel${NC}"
  else
    die "Frontend deploy failed"
  fi
}

deploy_backend() {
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

  log_and_run "url-shortener-app" docker buildx build \
    --platform linux/amd64 \
    -f infra/images/url_shortener/app/Dockerfile \
    -t registry.fly.io/systemcraft-api:url-shortener-app-latest \
    --push . || images_ok=false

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

# ── main ─────────────────────────────────────

: > "$LOGFILE"
echo "[$(date '+%Y-%m-%d %H:%M:%S')] Deploy started — target: $target" >> "$LOGFILE"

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
  all)
    deploy_backend
    deploy_frontend
    ok "Full deploy complete (backend + frontend)"
    ;;
esac

echo ""
echo -e "${GREEN}══════════════════════════════════════════${NC}"
echo -e "${GREEN}  Deploy (${target}) finished${NC}"
echo -e "${GREEN}  Log: ${LOGFILE}${NC}"
echo -e "${GREEN}══════════════════════════════════════════${NC}"
