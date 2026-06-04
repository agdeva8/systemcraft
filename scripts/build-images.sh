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
build_image "sc/stream_proc-state2_at_least_once" "sc/stream_proc-state2_at_least_once:latest" "infra/images/stream_proc/state2_at_least_once/Dockerfile"
build_image "sc/stream_proc-state3_consumer_lag" "sc/stream_proc-state3_consumer_lag:latest" "infra/images/stream_proc/state3_consumer_lag/Dockerfile"

build_image "sc/write_scaling-base"                  "sc/write_scaling-base:latest"                       "infra/images/write_scaling/Dockerfile.base"
build_image "sc/write_scaling-state0_baseline"      "sc/write_scaling-state0_baseline:latest"          "infra/images/write_scaling/state0_baseline/Dockerfile"
build_image "sc/write_scaling-state1_async_queue"   "sc/write_scaling-state1_async_queue:latest"       "infra/images/write_scaling/state1_async_queue/Dockerfile"
build_image "sc/write_scaling-state2_lsm_compaction" "sc/write_scaling-state2_lsm_compaction:latest"    "infra/images/write_scaling/state2_lsm_compaction/Dockerfile"

build_image "sc/rate_limiting-base"              "sc/rate_limiting-base:latest"                   "infra/images/rate_limiting/Dockerfile.base"
build_image "sc/rate_limiting-state0_baseline"  "sc/rate_limiting-state0_baseline:latest"       "infra/images/rate_limiting/state0_baseline/Dockerfile"
build_image "sc/rate_limiting-state1_token"     "sc/rate_limiting-state1_token_bucket:latest"  "infra/images/rate_limiting/state1_token_bucket/Dockerfile"
build_image "sc/rate_limiting-state2_sliding"   "sc/rate_limiting-state2_sliding_window:latest" "infra/images/rate_limiting/state2_sliding_window/Dockerfile"

build_image "sc/fan_out-base"                  "sc/fan_out-base:latest"                       "infra/images/fan_out/Dockerfile.base"
build_image "sc/fan_out-state0_baseline"       "sc/fan_out-state0_baseline:latest"            "infra/images/fan_out/state0_baseline/Dockerfile"
build_image "sc/fan_out-state1_fan_out_read"   "sc/fan_out-state1_fan_out_read:latest"        "infra/images/fan_out/state1_fan_out_read/Dockerfile"
build_image "sc/fan_out-state2_write_amplification" "sc/fan_out-state2_write_amplification:latest" "infra/images/fan_out/state2_write_amplification/Dockerfile"

build_image "sc/search-base"                   "sc/search-base:latest"                        "infra/images/search/Dockerfile.base"
build_image "sc/search-state0_baseline"        "sc/search-state0_baseline:latest"             "infra/images/search/state0_baseline/Dockerfile"
build_image "sc/search-state1_inverted_index"  "sc/search-state1_inverted_index:latest"       "infra/images/search/state1_inverted_index/Dockerfile"
build_image "sc/search-state2_index_refresh_lag" "sc/search-state2_index_refresh_lag:latest"  "infra/images/search/state2_index_refresh_lag/Dockerfile"

build_image "sc/consistency-base"              "sc/consistency-base:latest"                   "infra/images/consistency/Dockerfile.base"
build_image "sc/consistency-state0_baseline"   "sc/consistency-state0_baseline:latest"        "infra/images/consistency/state0_baseline/Dockerfile"
build_image "sc/consistency-state1_two_phase_commit" "sc/consistency-state1_two_phase_commit:latest" "infra/images/consistency/state1_two_phase_commit/Dockerfile"
build_image "sc/consistency-state2_saga_pattern" "sc/consistency-state2_saga_pattern:latest"  "infra/images/consistency/state2_saga_pattern/Dockerfile"

echo ""
echo "All builds completed successfully."
