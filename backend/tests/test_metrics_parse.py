"""Parameterized tests for metrics_collector — collect(), internals, and helpers.

Covers: postgres_internals success/error, redis_internals TTL sentinels,
kafka_internals missing columns, _read_cpu, _fetch_app_metrics, and collect()
with all metric field shapes. Backend is mocked throughout.
"""
import time
from unittest.mock import AsyncMock, patch

import pytest

from metrics_collector import (
    _parse_prometheus,
    _read_cpu,
    _fetch_app_metrics,
    collect,
    postgres_internals,
    redis_internals,
    kafka_internals,
    parse_kafka_consumer_groups,
    enrich_stream_proc_metrics,
)


# ── Fixtures & helpers ───────────────────────────────────────────────────────────

@pytest.fixture(autouse=True)
def clear_module_caches():
    """Reset module-level caches between tests so state doesn't leak."""
    import metrics_collector as mc

    mc._prev.clear()
    mc._cpu_prev.clear()
    mc._dead_until.clear()
    yield
    mc._prev.clear()
    mc._cpu_prev.clear()
    mc._dead_until.clear()


class MockExecHandle:
    """Simulates ExecHandle returned by backend.exec_in_component()."""

    def __init__(self, output: str = ""):
        self._output = output.encode()
        self._sent = False

    async def recv(self) -> bytes:
        if self._sent:
            return b""
        self._sent = True
        return self._output

    async def close(self) -> None:
        pass

    async def send(self, data: bytes) -> None:
        pass


def make_backend(**overrides):
    """Return an AsyncMock backend with sensible defaults."""
    backend = AsyncMock()
    backend.exec_in_component = AsyncMock(return_value=MockExecHandle(""))
    backend.get_container_port = AsyncMock(return_value=18080)
    backend.stats = AsyncMock(return_value=None)
    for k, v in overrides.items():
        setattr(backend, k, v)
    return backend


def with_exec(backend, component: str, output: str) -> None:
    """Configure exec_in_component to return *output* for *component*."""
    async def _side(sid, comp, cmd, tty=False):
        if comp == component:
            return MockExecHandle(output)
        return MockExecHandle("")

    backend.exec_in_component = AsyncMock(side_effect=_side)


# ── _parse_prometheus ────────────────────────────────────────────────────────────

PROMETHEUS_SCENARIOS = [
    pytest.param(
        "url_shortener",
        """\
# HELP http_requests_total Total
http_requests_total 5000
http_request_errors_total 23
http_request_latency_seconds 0.025
# HELP db_connections_active Active connections
db_connections_active 52
db_connections_waiting 3
db_pool_size 100
db_pool_connections_used 52
cache_hit_ratio 0.92
redis_memory_used_mb 48.5
""",
        {
            "http_requests_total": 5000.0,
            "http_request_errors_total": 23.0,
            "http_request_latency_seconds": 0.025,
            "db_connections_active": 52.0,
            "db_connections_waiting": 3.0,
            "db_pool_size": 100.0,
            "db_pool_connections_used": 52.0,
            "cache_hit_ratio": 0.92,
            "redis_memory_used_mb": 48.5,
            "messages_produced_total": None,
        },
        id="url_shortener",
    ),
    pytest.param(
        "stream_proc",
        """\
# HELP messages_produced_total Total produced
messages_produced_total 12345
messages_consumed_total 12000
produce_rate_per_sec 450.2
consume_rate_per_sec 380.5
kafka_consumer_lag 5
kafka_consumer_count 3
http_requests_total 8890
http_request_errors_total 10
http_request_latency_seconds 0.015
""",
        {
            "http_requests_total": 8890.0,
            "messages_produced_total": 12345.0,
            "messages_consumed_total": 12000.0,
            "produce_rate_per_sec": 450.2,
            "consume_rate_per_sec": 380.5,
            "kafka_consumer_lag": 5.0,
            "kafka_consumer_count": 3.0,
            "cache_hit_ratio": None,
            "db_connections_active": None,
        },
        id="stream_proc",
    ),
    pytest.param(
        "minimal",
        "http_requests_total 1\n",
        {
            "http_requests_total": 1.0,
        },
        id="minimal",
    ),
]


@pytest.mark.parametrize("name,raw,expected", PROMETHEUS_SCENARIOS)
def test_parse_prometheus_field_shapes(name, raw, expected):
    m = _parse_prometheus(raw)
    for key, want in expected.items():
        if want is None:
            assert key not in m, f"{name}: {key} should be absent"
        else:
            assert m.get(key) == want, f"{name}: {key} expected {want}, got {m.get(key)}"


def test_parse_prometheus_skips_unparseable_values():
    m = _parse_prometheus("good 42\nbad abc\nalso_good 3.14\n")
    assert m["good"] == 42.0
    assert m["also_good"] == 3.14
    assert "bad" not in m


# ── _read_cpu ────────────────────────────────────────────────────────────────────

@pytest.mark.anyio
async def test_read_cpu_returns_none_on_first_call():
    """First call has no previous sample — must return None."""
    backend = make_backend()
    with_exec(backend, "postgres", "cpu  100000 2000 80000 500000 1000 0 0 0 0 0")

    result = await _read_cpu(backend, "sid-1", "postgres")
    assert result is None


@pytest.mark.anyio
async def test_read_cpu_computes_percentage(monkeypatch):
    """Second call computes CPU% from delta between samples."""
    backend = make_backend()
    # Sample 1: total=583000, idle=500000  →  85.8% idle
    # Sample 2: total=583050, idle=500005  →  90% cpu (only 5 idle out of 50 total delta)
    calls = [
        "cpu  100000 2000 80000 500000 1000 0 0 0 0 0\n",
        "cpu  100010 2005 80030 500005 1000 0 0 0 0 0\n",
    ]
    call_idx = iter(calls)

    async def _side(sid, comp, cmd, tty=False):
        return MockExecHandle(next(call_idx))

    backend.exec_in_component = AsyncMock(side_effect=_side)

    # Force at least 0.5s elapsed for the second call
    fake_now = [1000.0, 1000.8]
    monkeypatch.setattr(time, "time", lambda: fake_now.pop(0))

    first = await _read_cpu(backend, "sid-2", "postgres")
    assert first is None  # no previous sample

    second = await _read_cpu(backend, "sid-2", "postgres")
    assert second is not None
    # total_delta = (100010+2005+80030+500005) - (100000+2000+80000+500000) = 682050 - 682000 = 50
    # idle_delta = 500005 - 500000 = 5
    # cpu_pct = 100 - (5/50 * 100) = 90.0
    assert second == 90.0


@pytest.mark.anyio
async def test_read_cpu_bad_proc_stat_line():
    """Malformed /proc/stat returns None."""
    backend = make_backend()
    with_exec(backend, "app", "garbage line without enough fields\n")

    result = await _read_cpu(backend, "sid-3", "app")
    assert result is None


@pytest.mark.anyio
async def test_read_cpu_exec_error_returns_none():
    """When exec_in_component returns empty, _read_cpu returns None."""
    backend = make_backend()
    # Default mock returns empty string

    result = await _read_cpu(backend, "sid-4", "postgres")
    assert result is None


# ── _fetch_app_metrics ───────────────────────────────────────────────────────────

@pytest.mark.anyio
async def test_fetch_app_metrics_via_httpx():
    """When app_port is provided and httpx succeeds, return the metrics text."""
    backend = make_backend()

    mock_response = AsyncMock()
    mock_response.status_code = 200
    mock_response.text = "# HELP http_requests_total\nhttp_requests_total 42\n"

    mock_client = AsyncMock()
    mock_client.__aenter__ = AsyncMock(return_value=mock_client)
    mock_client.__aexit__ = AsyncMock(return_value=False)
    mock_client.get = AsyncMock(return_value=mock_response)

    with patch("metrics_collector.httpx.AsyncClient", return_value=mock_client):
        result = await _fetch_app_metrics(backend, "sid-5", app_port=18080, app_host="localhost")

    assert result is not None
    assert "http_requests_total 42" in result


@pytest.mark.anyio
async def test_fetch_app_metrics_falls_back_to_curl():
    """When httpx fails repeatedly, fall back to curl via exec_in_component."""
    backend = make_backend()

    # httpx will fail (no server), so it tries curl via exec
    async def _side(sid, comp, cmd, tty=False):
        if comp == "app" and cmd and "curl" in " ".join(cmd):
            return MockExecHandle("# HELP http_request_latency_seconds\nhttp_request_latency_seconds 0.05\n")
        return MockExecHandle("")

    backend.exec_in_component = AsyncMock(side_effect=_side)

    # app_port is None → skips httpx entirely, goes straight to curl
    result = await _fetch_app_metrics(backend, "sid-6", app_port=None)
    assert result is not None
    assert "http_request_latency_seconds" in result


@pytest.mark.anyio
async def test_fetch_app_metrics_returns_none_when_all_fail():
    """Both httpx (no port) and curl fallback fail → None."""
    backend = make_backend()

    # exec returns text without "http_request" → treated as failure
    async def _side(sid, comp, cmd, tty=False):
        if comp == "app":
            return MockExecHandle("this is not metrics text\n")
        return MockExecHandle("")

    backend.exec_in_component = AsyncMock(side_effect=_side)

    result = await _fetch_app_metrics(backend, "sid-7", app_port=None)
    assert result is None


# ── collect() — full metric shapes and error paths ────────────────────────────────

FULL_METRICS_RAW = """\
# HELP http_requests_total Total HTTP requests
# TYPE http_requests_total counter
http_requests_total 12345
# HELP http_request_errors_total Total HTTP errors
# TYPE http_request_errors_total counter
http_request_errors_total 67
# HELP http_request_latency_seconds Request latency
# TYPE http_request_latency_seconds summary
http_request_latency_seconds 0.123
# HELP db_connections_active Active DB connections
# TYPE db_connections_active gauge
db_connections_active 94
# HELP db_connections_waiting Waiting DB connections
# TYPE db_connections_waiting gauge
db_connections_waiting 12
# HELP db_pool_size DB pool size
# TYPE db_pool_size gauge
db_pool_size 100
# HELP db_pool_connections_used DB pool connections used
# TYPE db_pool_connections_used gauge
db_pool_connections_used 94
# HELP cache_hit_ratio Cache hit ratio
# TYPE cache_hit_ratio gauge
cache_hit_ratio 0.912
# HELP redis_memory_used_mb Redis memory used MB
# TYPE redis_memory_used_mb gauge
redis_memory_used_mb 45.2
# HELP messages_produced_total Total messages produced
# TYPE messages_produced_total counter
messages_produced_total 55600
# HELP messages_consumed_total Total messages consumed
# TYPE messages_consumed_total counter
messages_consumed_total 55000
# HELP produce_rate_per_sec Produce rate
# TYPE produce_rate_per_sec gauge
produce_rate_per_sec 220.5
# HELP consume_rate_per_sec Consume rate
# TYPE consume_rate_per_sec gauge
consume_rate_per_sec 215.3
# HELP kafka_consumer_lag Kafka consumer lag
# TYPE kafka_consumer_lag gauge
kafka_consumer_lag 8
# HELP kafka_consumer_count Kafka consumer count
# TYPE kafka_consumer_count gauge
kafka_consumer_count 6
"""


@pytest.mark.anyio
async def test_collect_full_metric_shape():
    """collect() returns every defined field in the output dict."""
    backend = make_backend(
        stats=AsyncMock(side_effect=[
            {"cpu_percent": 65.5},   # postgres
            {"cpu_percent": 42.1},   # app
        ]),
    )

    with patch(
        "metrics_collector._fetch_app_metrics", AsyncMock(return_value=FULL_METRICS_RAW)
    ):
        result = await collect(backend, "sid-full")

    assert result["ts"] > 0
    assert result["latency_p99"] == 123.0
    assert result["error_rate"] == 0.0  # first call, no delta to compute
    assert result["db_cpu"] == 65.5
    assert result["db_connections_active"] == 94
    assert result["db_connections_waiting"] == 12
    assert result["db_pool_size"] == 100
    assert result["db_pool_used"] == 94
    assert result["redis_hit_ratio"] == 91.2
    assert result["redis_memory_mb"] == 45.2
    assert result["messages_produced"] == 55600
    assert result["messages_consumed"] == 55000
    assert result["produce_rate"] == 220.5
    assert result["consume_rate"] == 215.3
    assert result["kafka_consumer_lag"] == 8
    assert result["kafka_consumer_count"] == 6
    assert result["app_cpu"] == 42.1
    assert result["rps"] == 0

    assert "error" not in result


@pytest.mark.anyio
async def test_collect_no_port_returns_error():
    """When get_container_port returns None, collect returns an error dict."""
    backend = make_backend(get_container_port=AsyncMock(return_value=None))

    result = await collect(backend, "sid-noport")
    assert "error" in result
    assert result["error"] == "containers not ready"
    assert "ts" in result


@pytest.mark.anyio
async def test_collect_dead_cache_short_circuits():
    """When dead cache is active and caller provides no port, return error immediately."""
    backend = make_backend(get_container_port=AsyncMock(return_value=None))

    # First call populates the dead cache
    _first = await collect(backend, "sid-dead")
    assert "error" in _first

    # Second call hits dead cache immediately
    result = await collect(backend, "sid-dead")
    assert result["error"] == "containers not ready"
    # get_container_port should NOT have been called again
    assert backend.get_container_port.call_count == 1


@pytest.mark.anyio
async def test_collect_app_metrics_unreachable():
    """When _fetch_app_metrics returns None, collect returns error."""
    backend = make_backend()

    with patch("metrics_collector._fetch_app_metrics", AsyncMock(return_value=None)):
        result = await collect(backend, "sid-unreach")

    assert "error" in result
    assert result["error"] == "app metrics unreachable"


@pytest.mark.anyio
async def test_collect_calculates_rps_and_error_rate():
    """Two consecutive calls compute request rate and error rate from deltas."""
    call1 = """\
http_requests_total 1000
http_request_errors_total 5
http_request_latency_seconds 0.01
"""
    call2 = """\
http_requests_total 1100
http_request_errors_total 10
http_request_latency_seconds 0.02
"""

    backend = make_backend(
        stats=AsyncMock(side_effect=[
            {"cpu_percent": 10.0},
            {"cpu_percent": 10.0},
        ]),
    )

    import time as time_mod

    # First collect — no previous sample, rps=0 error_rate=0
    with patch("metrics_collector._fetch_app_metrics", AsyncMock(return_value=call1)):
        result1 = await collect(backend, "sid-rate")
    assert result1["rps"] == 0
    assert result1["error_rate"] == 0.0

    # Second collect — delta: 100 requests, 5 errors, elapsed ~1s
    fake_now = result1["ts"] + 1000  # +1 second in ms
    with patch("metrics_collector._fetch_app_metrics", AsyncMock(return_value=call2)):
        with patch.object(time_mod, "time", return_value=fake_now / 1000.0):
            result2 = await collect(backend, "sid-rate")

    assert result2["rps"] == 100  # 100 requests / 1 second
    assert result2["error_rate"] == 5.0  # 5 errors / 100 total = 5%


@pytest.mark.anyio
async def test_collect_cpu_fallback_to_read_cpu():
    """When stats() returns None, collect falls back to _read_cpu for CPU."""
    import metrics_collector as mc

    backend = make_backend(stats=AsyncMock(return_value=None))

    minimal = "http_requests_total 1\nhttp_request_latency_seconds 0.01\n"

    # Mock _read_cpu to return known values
    with patch("metrics_collector._fetch_app_metrics", AsyncMock(return_value=minimal)):
        with patch.object(mc, "_read_cpu", AsyncMock(side_effect=[55.5, 33.3])):
            # _read_cpu is called twice: once for postgres, once for app
            # First call to _read_cpu for postgres returns 55.5
            # Second call for app returns 33.3
            result = await collect(backend, "sid-cpu")

    assert result["db_cpu"] == 55.5
    assert result["app_cpu"] == 33.3


# ── postgres_internals() ─────────────────────────────────────────────────────────

@pytest.mark.anyio
async def test_postgres_internals_success():
    """Normal psql output — connections, queries, index hit rate."""
    backend = make_backend()

    outputs = {
        "active":   "   95\n",
        "waiting":  "   7\n",
        "max":      " 100\n",
        "queries": (
            "SELECT * FROM urls WHERE short_code='abc' |   42 | 12.3\n"
            "INSERT INTO visits (url_id) VALUES ($1)      |   18 | 5.1\n"
        ),
        "hit_rate": " 0.9987\n",
    }

    call_count = 0
    _order = ["active", "waiting", "max", "queries", "hit_rate"]

    async def _side(sid, comp, cmd, tty=False):
        nonlocal call_count
        out = outputs[_order[call_count]]
        call_count += 1
        return MockExecHandle(out)

    backend.exec_in_component = AsyncMock(side_effect=_side)

    result = await postgres_internals(backend, "sid-pg", scenario="url_shortener")

    assert "error" not in result
    assert result["connections"]["active"] == 95
    assert result["connections"]["waiting"] == 7
    assert result["connections"]["max"] == 100
    assert result["index_hit_rate"] == 0.9987
    assert len(result["active_queries"]) == 2
    assert result["active_queries"][0]["query"].startswith("SELECT")
    assert result["active_queries"][0]["count"] == 42
    assert result["active_queries"][0]["avg_ms"] == 12.3
    assert result["active_queries"][1]["query"].startswith("INSERT")
    assert result["active_queries"][1]["count"] == 18
    assert result["active_queries"][1]["avg_ms"] == 5.1


@pytest.mark.anyio
async def test_postgres_internals_unreachable():
    """When active_out is None (exec raised), return error dict."""
    backend = make_backend()
    backend.exec_in_component = AsyncMock(side_effect=Exception("container not running"))

    result = await postgres_internals(backend, "sid-pg-fail")
    assert "error" in result
    assert result["error"] == "postgres unreachable"


@pytest.mark.anyio
async def test_postgres_internals_handles_malformed_query_lines():
    """Garbage query output is silently skipped."""
    backend = make_backend()

    outputs = {
        "active":   " 2\n",
        "waiting":  " 0\n",
        "max":      " 100\n",
        "queries":  "not|enough|columns\nbad_data\nSELECT 1 | 1 | 0.5\n",
        "hit_rate": "\n",
    }

    call_count = 0
    _order = ["active", "waiting", "max", "queries", "hit_rate"]

    async def _side(sid, comp, cmd, tty=False):
        nonlocal call_count
        out = outputs[_order[call_count]]
        call_count += 1
        return MockExecHandle(out)

    backend.exec_in_component = AsyncMock(side_effect=_side)

    result = await postgres_internals(backend, "sid-pg-malformed")
    assert "error" not in result
    assert result["connections"]["active"] == 2
    # Only the well-formed query row survives
    assert len(result["active_queries"]) == 1
    assert result["active_queries"][0]["query"] == "SELECT 1"


# ── redis_internals() ────────────────────────────────────────────────────────────

REDIS_INFO = """\
# Server
redis_version:7.2.4
uptime_in_seconds:3600
# Keyspace
keyspace_hits:9123
keyspace_misses:477
# Stats
instantaneous_ops_per_sec:1250.5
# Memory
used_memory:52428800
maxmemory:67108864
"""


@pytest.mark.anyio
async def test_redis_internals_success():
    """Normal Redis INFO output + key listing with TTLs."""
    backend = make_backend()

    calls = [
        MockExecHandle(REDIS_INFO),            # INFO all
        MockExecHandle("url:abc\nurl:def\n"),  # KEYS *
        MockExecHandle("300\n"),               # TTL url:abc
        MockExecHandle("100\n"),               # TTL url:def
    ]

    backend.exec_in_component = AsyncMock(side_effect=calls)

    result = await redis_internals(backend, "sid-redis")

    assert result["available"] is True
    assert result["hit_ratio"] == 95.0  # 9123 / (9123+477) ≈ 95.04 → rounded to 95.0
    assert result["commands_per_sec"]["get"] == 1250.5
    assert result["memory_used_mb"] == 50.0  # 52428800 / 1048576 = 50.0
    assert result["memory_limit_mb"] == 64

    assert len(result["keyspace"]) == 2
    assert result["keyspace"][0]["key"] == "url:abc"
    assert result["keyspace"][0]["ttl_seconds"] == 300
    assert result["keyspace"][1]["key"] == "url:def"
    assert result["keyspace"][1]["ttl_seconds"] == 100


TTL_SENTINEL_TESTDATA = [
    pytest.param("-1\n", -1, id="ttl_minus1_no_expiry"),
    pytest.param("-2\n", -2, id="ttl_minus2_key_gone"),
    pytest.param("abc\n", -1, id="ttl_non_numeric_defaults_to_minus1"),
    pytest.param("\n", -1, id="ttl_empty_defaults_to_minus1"),
]


@pytest.mark.anyio
@pytest.mark.parametrize("ttl_output,expected_ttl", TTL_SENTINEL_TESTDATA)
async def test_redis_internals_ttl_sentinel_values(ttl_output, expected_ttl):
    """TTL -1 (no expiry), -2 (key gone), and edge cases are handled correctly."""
    backend = make_backend()

    calls = [
        MockExecHandle(REDIS_INFO),
        MockExecHandle("single-key\n"),
        MockExecHandle(ttl_output),
    ]
    backend.exec_in_component = AsyncMock(side_effect=calls)

    result = await redis_internals(backend, "sid-ttl")

    assert result["available"] is True
    assert len(result["keyspace"]) == 1
    assert result["keyspace"][0]["ttl_seconds"] == expected_ttl


@pytest.mark.anyio
async def test_redis_internals_unreachable():
    """When Redis is down, exec returns no output → error dict."""
    backend = make_backend()
    with_exec(backend, "redis", "")

    result = await redis_internals(backend, "sid-redis-down")
    assert result["available"] is False
    assert "unreachable" in result["error"]


@pytest.mark.anyio
async def test_redis_internals_zero_operations():
    """Zero keyspace hits and misses → hit_ratio is None."""
    zero_info = "keyspace_hits:0\nkeyspace_misses:0\nused_memory:0\ninstantaneous_ops_per_sec:0\n"
    backend = make_backend()
    calls = [
        MockExecHandle(zero_info),
        MockExecHandle(""),  # KEYS * returns empty
    ]
    backend.exec_in_component = AsyncMock(side_effect=calls)

    result = await redis_internals(backend, "sid-zero")
    assert result["available"] is True
    assert result["hit_ratio"] is None
    assert result["memory_used_mb"] == 0.0


# ── kafka_internals() ────────────────────────────────────────────────────────────

@pytest.mark.anyio
async def test_kafka_internals_success():
    """Normal Kafka consumer group + topics output."""
    desc = """\
GROUP           TOPIC           PARTITION  CURRENT-OFFSET  LOG-END-OFFSET  LAG  CONSUMER-ID     HOST            CLIENT-ID
analytics       events          0          5000            10000           5000 consumer-1-abc  /127.0.0.1     consumer-1
"""
    topics = "Topic: events\tPartitionCount: 3\tReplicationFactor: 1\n"

    backend = make_backend()
    async def _side(sid, comp, cmd, tty=False):
        joined = " ".join(cmd) if cmd else ""
        if comp == "kafka":
            if "consumer-groups" in joined:
                return MockExecHandle(desc)
            if "topics" in joined:
                return MockExecHandle(topics)
        return MockExecHandle("")

    backend.exec_in_component = AsyncMock(side_effect=_side)

    result = await kafka_internals(backend, "sid-kafka")
    assert result["available"] is True
    assert result["topic"] == "events"
    assert result["group"] == "analytics"
    assert result["partition_count"] == 1
    assert result["total_lag"] == 5000
    assert result["consumer_count"] == 1


@pytest.mark.anyio
async def test_kafka_internals_unreachable():
    """desc_out is None → error dict (exception in exec_in_component)."""
    backend = make_backend()
    backend.exec_in_component = AsyncMock(side_effect=Exception("connection refused"))

    result = await kafka_internals(backend, "sid-kafka-down")
    assert result["available"] is False
    assert "unreachable" in result["error"]


KAFKA_MISSING_COL_TESTDATA = [
    pytest.param(
        "missing_lag",
        "GROUP           TOPIC           PARTITION  CURRENT-OFFSET  LOG-END-OFFSET  SOMETHING_ELSE  CONSUMER-ID\nanalytics events 0 5000 10000 0 consumer-1 /127.0.0.1 c-1\n",
        "unexpected kafka column format",
        id="missing_lag_column",
    ),
    pytest.param(
        "missing_partition",
        "GROUP           TOPIC           SOMETHING       CURRENT-OFFSET  LOG-END-OFFSET  LAG  CONSUMER-ID\nanalytics events 0 5000 10000 100 consumer-1 /127.0.0.1 c-1\n",
        "unexpected kafka column format",
        id="missing_partition_column",
    ),
    pytest.param(
        "missing_current_offset",
        "GROUP           TOPIC           PARTITION  SOMETHING        LOG-END-OFFSET  LAG  CONSUMER-ID\nanalytics events 0 5000 10000 100 consumer-1 /127.0.0.1 c-1\n",
        "unexpected kafka column format",
        id="missing_current_offset_column",
    ),
    pytest.param(
        "missing_log_end_offset",
        "GROUP           TOPIC           PARTITION  CURRENT-OFFSET  SOMETHING        LAG  CONSUMER-ID\nanalytics events 0 5000 10000 100 consumer-1 /127.0.0.1 c-1\n",
        "unexpected kafka column format",
        id="missing_log_end_offset_column",
    ),
]


@pytest.mark.parametrize("name,output,expected_error", KAFKA_MISSING_COL_TESTDATA)
def test_parse_kafka_consumer_groups_missing_columns(name, output, expected_error):
    """Missing any of PARTITION, CURRENT-OFFSET, LOG-END-OFFSET, or LAG columns → error."""
    result = parse_kafka_consumer_groups(output)
    assert result["available"] is False
    assert expected_error in result["error"]


def test_parse_kafka_consumer_groups_unknown_group():
    result = parse_kafka_consumer_groups("Error: Consumer group 'badgroup' does not exist.")
    assert result["available"] is False
    assert "not ready" in result["error"] or "does not exist" in result["error"].lower()


def test_parse_kafka_consumer_groups_not_available_text():
    result = parse_kafka_consumer_groups("Connection to node -1 (localhost:9092) could not be established.")
    assert result["available"] is False
    assert "not available" in result["error"].lower() or "can't connect" in result["error"].lower() or "not ready" in result["error"].lower() or "could not" in result["error"].lower()


# ── Existing stream_proc _parse_prometheus tests (preserved) ─────────────────────

def test_stream_proc_fields_present():
    raw = """\
# HELP messages_produced_total Total messages produced
# TYPE messages_produced_total counter
messages_produced_total 42
# HELP messages_consumed_total Total messages consumed
messages_consumed_total 100
# HELP produce_rate_per_sec Message produce rate
produce_rate_per_sec 5.5
# HELP consume_rate_per_sec Message consume rate
consume_rate_per_sec 3.2
http_requests_total 10
"""
    m = _parse_prometheus(raw)
    assert m.get("messages_produced_total") == 42.0
    assert m.get("messages_consumed_total") == 100.0
    assert m.get("produce_rate_per_sec") == 5.5
    assert m.get("consume_rate_per_sec") == 3.2


def test_stream_proc_fields_absent():
    """url_shortener has none of these lines — must not error, values must be absent."""
    raw = """\
# HELP http_requests_total Total HTTP requests
http_requests_total 99
http_request_latency_seconds 0.12
"""
    m = _parse_prometheus(raw)
    # The keys simply won't be in the parsed dict
    assert "messages_produced_total" not in m
    assert "messages_consumed_total" not in m
    assert "produce_rate_per_sec" not in m
    assert "consume_rate_per_sec" not in m
    # Existing fields still work
    assert m.get("http_requests_total") == 99.0


# ── enrich_stream_proc_metrics() ──────────────────────────────────────────────────


class _FakeKafkaStateResponse:
    """Stub httpx response for the app's /kafka-state endpoint."""

    def __init__(self, payload, status_code=200):
        self._payload = payload
        self.status_code = status_code

    def json(self):
        return self._payload

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")


def _fake_kafka_state_client(payload=None, exc=None):
    """Build a fake httpx.AsyncClient class serving /kafka-state."""
    class _Client:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc_info):
            return False

        async def get(self, url):
            if exc is not None:
                raise exc
            return _FakeKafkaStateResponse(payload)

    return _Client


@pytest.mark.anyio
async def test_enrich_stream_proc_metrics_adds_kafka_detail():
    """When the app's /kafka-state is reachable, enrich adds a 'kafka' key with partition detail."""
    state = {
        "partitions": [
            {"partition": 0, "current_offset": 5000, "log_end_offset": 10000, "lag": 5000, "member": "consumer-1"},
            {"partition": 1, "current_offset": 8000, "log_end_offset": 10000, "lag": 2000, "member": "consumer-2"},
        ],
        "analytics": {"members": 2, "lag": 7000},
        "pubsub": {"enabled": False, "members": 0, "lag": 0, "consumed": 0},
    }

    backend = make_backend()

    base = {
        "ts": 1000000,
        "produce_rate": 450.2,
        "consume_rate": 380.5,
        "kafka_consumer_lag": None,
        "kafka_consumer_count": None,
    }

    with patch("metrics_collector.httpx.AsyncClient", _fake_kafka_state_client(state)):
        result = await enrich_stream_proc_metrics(backend, "sid-enrich", base)

    # Original fields preserved
    assert result["produce_rate"] == 450.2
    assert result["consume_rate"] == 380.5

    # kafka key added
    assert "kafka" in result
    k = result["kafka"]
    assert k["available"] is True
    assert k["partition_count"] == 2
    assert k["active_consumers"] == 2
    assert k["consumer_lag"]["total"] == 7000  # 5000 + 2000
    assert len(k["consumer_lag"]["partitions"]) == 2
    assert k["consumer_lag"]["partitions"][0]["partition"] == 0
    assert k["consumer_lag"]["partitions"][0]["lag"] == 5000
    assert k["consumer_lag"]["partitions"][1]["partition"] == 1
    assert k["consumer_lag"]["partitions"][1]["lag"] == 2000

    # throughput computed: (450.2 + 380.5) * 250 ≈ 207675
    assert k["throughput_bytes_per_sec"] == round((450.2 + 380.5) * 250, 1)

    # Flat fields backfilled from internals
    assert result["kafka_consumer_lag"] == 7000
    assert result["kafka_consumer_count"] == 2


@pytest.mark.anyio
async def test_enrich_stream_proc_metrics_no_kafka_available():
    """When /kafka-state is unreachable, base metrics are returned unchanged."""
    backend = make_backend()

    base = {
        "ts": 1000000,
        "produce_rate": 0,
        "consume_rate": 0,
        "kafka_consumer_lag": None,
        "kafka_consumer_count": None,
    }

    with patch("metrics_collector.httpx.AsyncClient",
               _fake_kafka_state_client(exc=Exception("connection refused"))):
        result = await enrich_stream_proc_metrics(backend, "sid-nokafka", base)

    # Should return base_metrics unchanged — no kafka key, no backfill
    assert "kafka" not in result
    assert result["kafka_consumer_lag"] is None
    assert result["kafka_consumer_count"] is None


@pytest.mark.anyio
async def test_enrich_stream_proc_metrics_backfills_flat_fields():
    """When app-level kafka metrics are None but /kafka-state is available, flat fields get backfilled."""
    state = {
        "partitions": [
            {"partition": 0, "current_offset": 3000, "log_end_offset": 3000, "lag": 0, "member": "consumer-1"},
        ],
        "analytics": {"members": 1, "lag": 0},
        "pubsub": {"enabled": False, "members": 0, "lag": 0, "consumed": 0},
    }
    backend = make_backend()

    base = {
        "ts": 1000000,
        "kafka_consumer_lag": None,
        "kafka_consumer_count": None,
        "produce_rate": 0,
        "consume_rate": 0,
    }

    with patch("metrics_collector.httpx.AsyncClient", _fake_kafka_state_client(state)):
        result = await enrich_stream_proc_metrics(backend, "sid-backfill", base)

    # Flat fields get backfilled from internals
    assert result["kafka_consumer_lag"] == 0
    assert result["kafka_consumer_count"] == 1
    assert result["kafka"]["available"] is True
