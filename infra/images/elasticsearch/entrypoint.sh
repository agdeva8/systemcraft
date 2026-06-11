#!/bin/bash
set -e

python3 /term_service.py &

exec /bin/tini -- /usr/local/bin/docker-entrypoint.sh eswrapper
