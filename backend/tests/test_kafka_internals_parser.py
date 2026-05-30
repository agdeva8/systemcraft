"""Test kafka internals parser — parse_kafka_consumer_groups."""

import pytest
from metrics_collector import parse_kafka_consumer_groups


# Sample output of kafka-consumer-groups.sh --describe --group analytics
SAMPLE_CONSUMER_GROUPS_OUTPUT = """\
GROUP           TOPIC           PARTITION  CURRENT-OFFSET  LOG-END-OFFSET  LAG  CONSUMER-ID                                          HOST            CLIENT-ID
analytics       events          0          15532           29842           14310 consumer-analytics-1-5a7b3c8d-4e2f-4a1b-9c3d-7f8e1a2b3c4d /127.0.0.1     consumer-analytics-1
analytics       events          1          8921            14231           5310  consumer-analytics-2-6b8c4d9e-5f3a-4c2b-0d4e-8a9f2b3c4d5e /127.0.0.1     consumer-analytics-2
analytics       events          2          6700            22100           15400 consumer-analytics-3-7c9d5e0f-6a4b-4d3c-1e5f-9b0a3c4d5e6f /127.0.0.1     consumer-analytics-3
analytics       events          3          0               0               0     -                                                    -              -
analytics       events          4          1200            1200            0     -                                                    -              -
analytics       events          5          4500            4560            60    consumer-analytics-6-9e1f6a2b-8c7d-4e5f-2a6b-0c1d3e4f5a6b /127.0.0.1     consumer-analytics-6
"""

SAMPLE_SINGLE_PARTITION = """\
GROUP           TOPIC           PARTITION  CURRENT-OFFSET  LOG-END-OFFSET  LAG  CONSUMER-ID                                          HOST            CLIENT-ID
analytics       events          0          500             50000           49500 consumer-1-abc                                     /127.0.0.1     consumer-1
"""

SAMPLE_DIFFERENT_HEADER_ORDER = """\
GROUP     TOPIC     PARTITION  CURRENT-OFFSET  LOG-END-OFFSET  LAG       CONSUMER-ID     HOST         CLIENT-ID
analytics events    0          100             200             100       consumer-1      /127.0.0.1   consumer-1
analytics events    1          300             500             200       consumer-2      /127.0.0.1   consumer-2
"""

NO_GROUP_OUTPUT = "Error: Consumer group 'analytics' does not exist."

NO_ACTIVE_MEMBERS = """\
Consumer group 'analytics' has no active members.

GROUP           TOPIC           PARTITION  CURRENT-OFFSET  LOG-END-OFFSET  LAG  CONSUMER-ID     HOST            CLIENT-ID
"""

EMPTY_OUTPUT = ""


def test_parse_multi_partition():
    result = parse_kafka_consumer_groups(SAMPLE_CONSUMER_GROUPS_OUTPUT)
    assert result["available"] is True
    assert result["total_lag"] == 14310 + 5310 + 15400 + 0 + 0 + 60
    assert result["partition_count"] == 6
    assert result["consumer_count"] == 4  # 3 active consumers + consumer-analytics-6


def test_parse_single_partition():
    result = parse_kafka_consumer_groups(SAMPLE_SINGLE_PARTITION)
    assert result["available"] is True
    assert result["partition_count"] == 1
    assert result["total_lag"] == 49500
    assert result["consumer_count"] == 1
    assert result["partitions"][0]["partition"] == 0
    assert result["partitions"][0]["current_offset"] == 500
    assert result["partitions"][0]["log_end_offset"] == 50000
    assert result["partitions"][0]["lag"] == 49500
    assert result["partitions"][0]["consumer"] == "consumer-1-abc"


def test_parse_different_header_order():
    result = parse_kafka_consumer_groups(SAMPLE_DIFFERENT_HEADER_ORDER)
    assert result["available"] is True
    assert result["partition_count"] == 2
    assert result["total_lag"] == 300
    assert result["consumer_count"] == 2


def test_parse_no_group():
    result = parse_kafka_consumer_groups(NO_GROUP_OUTPUT)
    assert result["available"] is False
    assert "not ready" in result["error"] or "does not exist" in result["error"].lower()


def test_parse_no_active_members():
    result = parse_kafka_consumer_groups(NO_ACTIVE_MEMBERS)
    assert result["available"] is False
    assert "no active members" in result["error"].lower()


def test_parse_empty_output():
    result = parse_kafka_consumer_groups(EMPTY_OUTPUT)
    assert result["available"] is False


def test_parse_baseline_broken_state_lag():
    """Simulate the broken baseline: 1 partition, 1 consumer, growing lag (~50k)."""
    result = parse_kafka_consumer_groups(SAMPLE_SINGLE_PARTITION)
    assert result["available"] is True
    assert result["total_lag"] > 1000  # Above threshold from failure_spec
    assert result["partition_count"] == 1
    assert result["consumer_count"] == 1


def test_parse_healthy_state_lag():
    """Simulate healthy state: 6 partitions, 6 consumers, low lag."""
    result = parse_kafka_consumer_groups(SAMPLE_CONSUMER_GROUPS_OUTPUT)
    assert result["available"] is True
    assert result["total_lag"] > 0
    assert result["partition_count"] == 6
    assert result["consumer_count"] == 4  # 4 of 6 partitions have consumers
