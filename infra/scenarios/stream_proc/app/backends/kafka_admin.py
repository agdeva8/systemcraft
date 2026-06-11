"""
Kafka admin helpers — consumer lag, partition count, consumer group members,
partition creation, and member→partition assignment.

Uses confluent_kafka AdminClient + Consumer (metadata only).
"""
import logging
import os

from confluent_kafka import Consumer, KafkaException
from confluent_kafka.admin import AdminClient, NewPartitions
from confluent_kafka._model import ConsumerGroupTopicPartitions
from confluent_kafka import TopicPartition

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
    """Build a map of partition -> member client_id for a consumer group.
    Uses AdminClient.describe_consumer_groups to inspect member assignments.
    Returns dict {partition_num: client_id}."""
    assignment = {}
    try:
        admin = _make_admin()
        cg_futures = admin.describe_consumer_groups([group], request_timeout=10)
        desc_future = cg_futures.get(group)
        if desc_future is None:
            log.debug("_get_member_assignment: no future for group %s", group)
            return assignment
        desc = desc_future.result()
        if desc is None:
            log.debug("_get_member_assignment: desc is None for group %s", group)
            return assignment
        members = getattr(desc, 'members', None)
        if members is None:
            log.debug("_get_member_assignment: no members for group %s", group)
            return assignment
        log.debug("_get_member_assignment: %d members in group %s", len(members), group)
        for member in members:
            client_id = getattr(member, 'client_id', '') or getattr(member, 'member_id', '') or ''
            member_assignment = getattr(member, 'assignment', None)
            if member_assignment is None:
                log.debug("_get_member_assignment: member %s has no assignment", client_id)
                continue
            # assignment.topic_partitions is a list of TopicPartition
            tps = getattr(member_assignment, 'topic_partitions', None)
            if tps is None:
                log.debug("_get_member_assignment: member %s assignment has no topic_partitions", client_id)
                continue
            for tp in tps:
                tp_topic = getattr(tp, 'topic', '')
                tp_partition = getattr(tp, 'partition', -1)
                if tp_topic == topic:
                    assignment[tp_partition] = client_id
        log.debug("_get_member_assignment result: %s", assignment)
    except Exception as e:
        log.debug("_get_member_assignment exception: %s", e, exc_info=True)
    return assignment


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

        # Get member→partition assignments
        member_map = _get_member_assignment(group, topic, partition_count)

        # Describe consumer group — member count
        try:
            admin = _make_admin()
            cg_futures = admin.describe_consumer_groups([group], request_timeout=10)
            desc_future = cg_futures.get(group)
            if desc_future:
                desc = desc_future.result()
                if desc.members is not None:
                    result["consumer_count"] = len(desc.members)
                # Also get state string
                if hasattr(desc, 'state'):
                    result["state"] = desc.state
        except Exception:
            pass

        # Get committed offsets per partition
        committed = {}
        try:
            topic_partitions = [TopicPartition(topic, p) for p in range(partition_count)]
            ctp = [ConsumerGroupTopicPartitions(group, topic_partitions)]
            offset_futures = admin.list_consumer_group_offsets(ctp, request_timeout=10)
            for group_id, fut in offset_futures.items():
                try:
                    cgtp_result = fut.result()
                    for tp in cgtp_result.topic_partitions:
                        try:
                            committed[tp.partition] = tp.offset
                        except Exception:
                            committed[tp.partition] = -1
                except Exception:
                    pass
        except Exception:
            pass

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
