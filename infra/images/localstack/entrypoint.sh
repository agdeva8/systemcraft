#!/bin/bash
set -eo pipefail

# On Fly the app reaches LocalStack over the 6PN IPv6 ([fdaa:...]:4566), but
# LocalStack defaults to GATEWAY_LISTEN=0.0.0.0:4566 (IPv4 only) → connection
# refused. Bind on :: (dual-stack: accepts the 6PN IPv6 AND IPv4-mapped
# localhost, so the curl-localhost health check still works). Overridable.
export GATEWAY_LISTEN="${GATEWAY_LISTEN:-[::]:4566}"

python3 /term_service.py &

exec docker-entrypoint.sh "$@"
