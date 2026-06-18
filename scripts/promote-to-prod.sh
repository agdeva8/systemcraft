#!/usr/bin/env bash
# Promote develop → main and deploy to PROD.
# Steps:
#   1. fetch + check both branches exist
#   2. checkout main, pull
#   3. merge origin/develop --no-ff  (preserves develop history)
#   4. push main
#   5. run deploy-prod.sh with the same target arg
#
#   ./scripts/promote-to-prod.sh            # full promote + backend + frontend
#   ./scripts/promote-to-prod.sh backend    # promote, but only deploy backend
#   ./scripts/promote-to-prod.sh frontend   # promote, but only deploy frontend
set -euo pipefail
source "$(dirname "$0")/_common.sh"

target="${1:-all}"

cd "$ROOT"
require_clean_tree

log "fetching origin"
git fetch origin --prune

if ! git rev-parse --verify origin/develop >/dev/null 2>&1; then
  err "origin/develop does not exist. Push develop first."
  exit 1
fi

log "checkout main + pull"
git checkout main
git pull --ff-only origin main

if git merge-base --is-ancestor origin/develop main; then
  log "main already contains develop — nothing to merge"
else
  log "merging origin/develop into main (--no-ff)"
  git merge --no-ff origin/develop -m "promote: develop → main"
  log "pushing main"
  git push origin main
fi

log "running deploy-prod.sh $target"
exec "$ROOT/scripts/deploy-prod.sh" "$target"
