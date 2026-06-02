#!/usr/bin/env bash
# Kafka-aware interactive console for SystemCraft stream_proc
export PATH="/opt/kafka/bin:$PATH"
export ZDOTDIR="/root/kafka-zdotdir"

cat << 'BANNER'
=== Kafka console ===

  topics --list                          # list topics
  topics --describe --topic events       # describe a topic
  groups --describe --all-groups         # show consumer group lag
  consume --from-beginning               # tail the events topic

  (also: kafka-topics.sh, kafka-consumer-groups.sh, kafka-console-consumer.sh)

BANNER

exec /usr/bin/zsh -i
