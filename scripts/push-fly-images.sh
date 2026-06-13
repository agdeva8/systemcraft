#!/usr/bin/env bash
set -e

# Builds and pushes the per-component image set to the Fly registry.
#
# Tag contract (must match SessionManager._build_component_spec's Fly rewrite):
#   local sc/<name>:latest  →  registry.fly.io/systemcraft-api:<name>-latest
# e.g. sc/stream-proc-app:latest → systemcraft-api:stream-proc-app-latest

REGISTRY="registry.fly.io/systemcraft-api"

echo "=== Authenticating with Fly.io registry ==="
flyctl auth docker

build_push() {
    local name="$1"
    local dockerfile="$2"
    echo ""
    echo "=== Building and pushing ${name} ==="
    docker build --platform linux/amd64 \
        -f "$dockerfile" \
        -t "${REGISTRY}:${name}-latest" .
    docker push "${REGISTRY}:${name}-latest"
}

# Shared / datastore images
build_push "postgres-urlshortener" "infra/images/postgres/Dockerfile"
build_push "redis"                 "infra/images/redis/Dockerfile"
build_push "kafka"                 "infra/images/kafka/Dockerfile"
build_push "cassandra"             "infra/images/cassandra/Dockerfile"
build_push "elasticsearch"         "infra/images/elasticsearch/Dockerfile"
build_push "localstack"             "infra/images/localstack/Dockerfile"

# Per-scenario app images (sc/<scenario-dash>-app:latest)
for app_dockerfile in infra/images/*/app/Dockerfile; do
    scenario=$(basename "$(dirname "$(dirname "$app_dockerfile")")")
    scenario=$(echo "$scenario" | tr '_' '-')
    build_push "${scenario}-app" "$app_dockerfile"
done

echo ""
echo "All images built and pushed successfully."
