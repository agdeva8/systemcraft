"""Test Prometheus metrics parsing — _parse_prometheus and stream_proc fields."""
from metrics_collector import _parse_prometheus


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
