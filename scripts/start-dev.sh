#!/bin/bash
set -e
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

if [ -z "$ANTHROPIC_API_KEY" ] && [ -f backend/.env ]; then
  set -o allexport
  source backend/.env
  set +o allexport
fi

if [ -z "$ANTHROPIC_API_KEY" ]; then
  echo 'ERROR: ANTHROPIC_API_KEY not set. Copy backend/.env.example to backend/.env'
  exit 1
fi

[ -d backend/venv ] && source backend/venv/bin/activate

cd backend
exec uvicorn main:app --reload --port 8001 --host 0.0.0.0
