#!/bin/bash
set -eo pipefail
mkdir -p /var/log/app
python3 /term_service.py &
exec uvicorn main:app --host ${APP_BIND_HOST:-0.0.0.0} --port 8080 2>&1 | tee /var/log/app/app.log
