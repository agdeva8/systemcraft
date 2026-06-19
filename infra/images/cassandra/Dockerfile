FROM cassandra:4.1.7

# Cassandra 4.1 ships cqlsh + nodetool. Add Python+websockets for term_service.py
# (the in-container PTY bridge) plus interactive shell tooling for the live console.
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends \
    python3 python3-pip \
    zsh vim nano less tree jq wget curl netcat-openbsd procps iproute2 \
    && pip3 install --no-cache-dir --break-system-packages websockets \
    && rm -rf /var/lib/apt/lists/*

# In-container WebSocket PTY bridge (cqlsh / nodetool live console)
COPY infra/images/shared/term_service.py /term_service.py

COPY infra/images/cassandra/entrypoint.sh /sc-entrypoint.sh
RUN chmod +x /sc-entrypoint.sh

# 9042 = CQL native, 7000 = internode, 8765 = term_service
EXPOSE 9042 7000 8765

ENTRYPOINT ["/sc-entrypoint.sh"]
CMD ["cassandra", "-f"]
