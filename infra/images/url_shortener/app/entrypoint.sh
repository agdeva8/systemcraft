#!/bin/bash
set -e
mkdir -p /var/log/app
python3 /term_service.py &
exec uvicorn main:app --host :: --port 8080 2>&1 | tee /var/log/app/app.log
