#!/usr/bin/env bash
set -e

NO_CACHE="${1:+--no-cache}"
export DOCKER_BUILDKIT=1

build_image() {
    local name="$1"
    local tag="$2"
    local dockerfile="$3"
    echo "=== Building $name ==="
    if docker build --platform linux/amd64 $NO_CACHE -t "$tag" -f "$dockerfile" .; then
        echo "[OK] $name"
    else
        echo "[FAIL] $name"
        exit 1
    fi
}

build_image "sc/url-shortener-base"       "sc/url_shortener-base:latest"          "infra/images/url_shortener/Dockerfile.base"
build_image "sc/url-shortener-state0"     "sc/url-shortener-state0:latest"        "infra/images/url_shortener/state0_baseline/Dockerfile"
build_image "sc/url-shortener-state1"     "sc/url-shortener-state1:latest"        "infra/images/url_shortener/state1_cache/Dockerfile"
build_image "sc/url-shortener-state2"     "sc/url-shortener-state2:latest"        "infra/images/url_shortener/state2_thundering_herd/Dockerfile"
build_image "sc/url-shortener-state3"     "sc/url-shortener-state3:latest"        "infra/images/url_shortener/state3_hotkey/Dockerfile"

build_image "sc/stream_proc-base"              "sc/stream_proc-base:latest"                   "infra/images/stream_proc/Dockerfile.base"
build_image "sc/stream_proc-state0_baseline"  "sc/stream_proc-state0_baseline:latest"       "infra/images/stream_proc/state0_baseline/Dockerfile"
build_image "sc/stream_proc-state1_kafka"     "sc/stream_proc-state1_kafka:latest"          "infra/images/stream_proc/state1_kafka/Dockerfile"

echo ""
echo "All builds completed successfully."
