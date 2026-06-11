#!/usr/bin/env bash
set -e

NO_CACHE="${1:+--no-cache}"
export DOCKER_BUILDKIT=1

# Local images build for the native arch (fast local sessions — no qemu).
# Fly images are built amd64 separately by scripts/push-fly-images.sh.
# Override with: PLATFORM=linux/amd64 bash scripts/build-images.sh
PLATFORM_FLAG=""
[ -n "${PLATFORM:-}" ] && PLATFORM_FLAG="--platform ${PLATFORM}"

build_image() {
    local name="$1"
    local tag="$2"
    local dockerfile="$3"
    echo "=== Building $name ==="
    if docker build $PLATFORM_FLAG $NO_CACHE -t "$tag" -f "$dockerfile" .; then
        echo "[OK] $name"
    else
        echo "[FAIL] $name"
        exit 1
    fi
}

echo ""
echo "=== Phase 1: Shared / Datastore Images ==="
echo ""

build_image "sc/postgres-urlshortener"  "sc/postgres-urlshortener:latest"  "infra/images/postgres/Dockerfile"
build_image "sc/redis"                  "sc/redis:latest"                  "infra/images/redis/Dockerfile"
build_image "sc/kafka"                  "sc/kafka:latest"                  "infra/images/kafka/Dockerfile"
build_image "sc/elasticsearch"          "sc/elasticsearch:latest"          "infra/images/elasticsearch/Dockerfile"
build_image "sc/localstack"             "sc/localstack:latest"             "infra/images/localstack/Dockerfile"

echo ""
echo "=== Phase 2: Per-Component App Images ==="
echo ""

# Loop over every infra/images/<scenario>/app/Dockerfile
for app_dockerfile in infra/images/*/app/Dockerfile; do
    [ -f "$app_dockerfile" ] || continue
    scenario=$(basename "$(dirname "$(dirname "$app_dockerfile")")")
    scenario=$(echo "$scenario" | tr '_' '-')
    build_image "sc/${scenario}-app" "sc/${scenario}-app:latest" "$app_dockerfile"
done

echo ""
echo "All builds completed successfully."
