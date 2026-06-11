"""
Kafka admin helpers — consumer lag, partition count, consumer group members,
partition creation, and member→partition assignment.

Uses confluent_kafka AdminClient + Consumer (metadata only).
"""
import logging
import os

from confluent_kafka import Consumer, KafkaException
from confluent_kafka.admin import AdminClient, NewPartitions
from confluent_kafka import TopicPartition

import consumer as consumer_pool

log = logging.getLogger("stream_proc")

KAFKA_BOOTSTRAP = os.getenv("KAFKA_BOOTSTRAP", "localhost:9092")


def _make_admin() -> AdminClient:
    return AdminClient({"bootstrap.servers": KAFKA_BOOTSTRAP})


def _make_meta_consumer() -> Consumer:
    """Consumer used only for metadata queries (not subscribing)."""
    return Consumer({
        "bootstrap.servers": KAFKA_BOOTSTRAP,
        "group.id": f"admin-meta-{id(object())}",
        "enable.auto.commit": False,
    })


def get_partition_count(topic: str = "events") -> int:
    """Return partition count for topic."""
    admin = _make_admin()
    try:
        md = admin.list_topics(topic, timeout=10)
        if md.topics.get(topic) is None:
            return 0
        return len(md.topics[topic].partitions)
    except Exception:
        return 0


def add_partitions(topic: str = "events", count: int = 6) -> int:
    """Increase the partition count for a topic. Kafka only allows INCREASE.
    If count <= current partition count, returns current count (no-op).
    Returns the resulting partition count."""
    current = get_partition_count(topic)
    if count <= current:
        log.info("add_partitions: requested %d <= current %d — no-op", count, current)
        return current

    admin = _make_admin()
    try:
        new_parts = [NewPartitions(topic, new_total_count=count)]
        futures = admin.create_partitions(new_parts, request_timeout=15)
        for f in futures.values():
            try:
                f.result()
            except Exception as exc:
                log.warning("add_partitions future error: %s", exc)
        # Verify
        return get_partition_count(topic)
    except Exception as exc:
        log.error("add_partitions failed: %s", exc)
        return get_partition_count(topic)


def _get_member_assignment(group: str, topic: str, partition_count: int) -> dict:
    """Return {partition: client_id} for a consumer group running in THIS process.

    Reads the local registry maintained by rebalance callbacks in consumer.py.
    Never calls AdminClient.describe_consumer_groups — that call crashes
    librdkafka (silent process death) when it races coordinator election
    (NOT_COORDINATOR) right after consumers join."""
    return consumer_pool.get_group_assignment(group)


def get_consumer_group_state(group: str = "analytics", topic: str = "events") -> dict:
    """
    Return detailed state for a consumer group: per-partition offsets+lag+member,
    consumer_count, sum_lag. Works for any group (analytics, pubsub-demo).
    """
    result = {
        "partition_count": 0,
        "consumer_count": 0,
        "sum_lag": 0,
        "partitions": [],
        "available": False,
        "error": None,
    }

    try:
        partition_count = get_partition_count(topic)
        result["partition_count"] = partition_count
        if partition_count == 0:
            result["error"] = "topic not found"
            return result

        # Member→partition assignments + member count from the local registry
        # (the consumers run in this process — no broker round-trip needed)
        member_map = _get_member_assignment(group, topic, partition_count)
        result["consumer_count"] = consumer_pool.get_group_member_count(group)

        # Committed offsets per partition via a group-scoped probe consumer.
        # Consumer.committed() queries the coordinator without joining the
        # group (no subscribe), and unlike AdminClient.list_consumer_group_offsets
        # it degrades to a KafkaException instead of crashing on races.
        committed = {}
        try:
            probe = Consumer({
                "bootstrap.servers": KAFKA_BOOTSTRAP,
                "group.id": group,
                "enable.auto.commit": False,
            })
            try:
                tps = probe.committed(
                    [TopicPartition(topic, p) for p in range(partition_count)],
                    timeout=10,
                )
                for tp in tps:
                    committed[tp.partition] = tp.offset if tp.offset >= 0 else -1
            finally:
                probe.close()
        except Exception as exc:
            log.debug("committed offsets fetch failed (group=%s): %s", group, exc)

        # Get watermark offsets
        consumer = _make_meta_consumer()
        total_lag = 0
        for p in range(partition_count):
            tp_info = {
                "partition": p,
                "current_offset": -1,
                "log_end_offset": -1,
                "lag": -1,
                "member": member_map.get(p, ""),
            }
            try:
                low, high = consumer.get_watermark_offsets(
                    TopicPartition(topic, p), timeout=10
                )
                tp_info["log_end_offset"] = high
            except Exception:
                low, high = 0, 0

            co = committed.get(p, -1)
            tp_info["current_offset"] = co
            if co >= 0 and high > 0:
                tp_info["lag"] = high - co
            elif high > 0 and co < 0:
                tp_info["lag"] = high
            else:
                tp_info["lag"] = 0

            total_lag += max(0, tp_info["lag"])
            result["partitions"].append(tp_info)

        consumer.close()
        result["sum_lag"] = total_lag
        result["available"] = True

    except KafkaException as e:
        result["error"] = str(e)
        log.warning("Kafka admin error (group=%s): %s", group, e)
    except Exception as e:
        result["error"] = str(e)
        log.warning("Kafka admin unexpected error (group=%s): %s", group, e)

    return result


def get_consumer_group_lag(group: str = "analytics", topic: str = "events") -> dict:
    """
    Legacy-compatible wrapper: same output shape as before but with 'member' field
    populated in each partition entry via get_consumer_group_state.
    """
    state = get_consumer_group_state(group, topic)
    return {
        "sum_lag": state["sum_lag"],
        "partition_count": state["partition_count"],
        "consumer_count": state["consumer_count"],
        "partitions": state["partitions"],
        "available": state["available"],
        "error": state["error"],
    }
