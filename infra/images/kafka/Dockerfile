FROM eclipse-temurin:17-jre

# Install Python + websockets for term_service.py, plus shell tools
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends \
    python3 python3-pip \
    zsh vim nano less tree jq wget curl netcat-openbsd \
    && pip3 install websockets --break-system-packages \
    && rm -rf /var/lib/apt/lists/*

# Download and install Kafka 3.7.1 (KRaft mode — no ZooKeeper)
RUN wget -q https://archive.apache.org/dist/kafka/3.7.1/kafka_2.13-3.7.1.tgz -O /tmp/kafka.tgz \
    && mkdir -p /opt \
    && tar xzf /tmp/kafka.tgz -C /opt \
    && mv /opt/kafka_2.13-3.7.1 /opt/kafka \
    && rm /tmp/kafka.tgz \
    && mkdir -p /var/lib/kafka/data
ENV PATH="/opt/kafka/bin:${PATH}"

# Copy term_service.py for in-container PTY bridge
COPY infra/images/shared/term_service.py /term_service.py

# Copy entrypoint script
COPY infra/images/kafka/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

EXPOSE 9092 8765

ENTRYPOINT ["/bin/bash", "/entrypoint.sh"]
