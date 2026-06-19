FROM redis:7.4-alpine

RUN apk add --no-cache python3 py3-pip && \
    pip3 install --break-system-packages websockets

COPY infra/images/shared/term_service.py /term_service.py
COPY infra/images/redis/entrypoint.sh /sc-entrypoint.sh

RUN chmod +x /sc-entrypoint.sh

EXPOSE 6379 8765

ENTRYPOINT ["/sc-entrypoint.sh"]