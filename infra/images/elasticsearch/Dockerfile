FROM docker.elastic.co/elasticsearch/elasticsearch:8.17.4

USER root

RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends \
    python3 python3-pip \
    && rm -rf /var/lib/apt/lists/* \
    && (pip3 install --no-cache-dir websockets --break-system-packages 2>/dev/null \
        || pip3 install --no-cache-dir websockets)

# Single-node dev config, security off (matches the retired search base image)
RUN printf '%s\n' \
    'discovery.type: single-node' \
    'xpack.security.enabled: false' \
    'xpack.ml.enabled: false' \
    >> /usr/share/elasticsearch/config/elasticsearch.yml

COPY infra/images/shared/term_service.py /term_service.py
COPY infra/images/elasticsearch/entrypoint.sh /sc-entrypoint.sh
RUN chmod +x /sc-entrypoint.sh && chown elasticsearch:root /term_service.py

ENV ES_JAVA_OPTS="-Xms256m -Xmx384m"

USER elasticsearch

EXPOSE 9200 8765

ENTRYPOINT ["/sc-entrypoint.sh"]
