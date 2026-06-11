#!/bin/bash
set -eo pipefail

python3 /term_service.py &

exec docker-entrypoint.sh "$@"
