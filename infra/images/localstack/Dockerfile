FROM localstack/localstack:4.0

ENV SERVICES=s3
ENV PERSISTENCE=0
ENV LS_LOG=warn

RUN pip3 install --no-cache-dir websockets

COPY infra/images/shared/term_service.py /term_service.py
COPY infra/images/localstack/entrypoint.sh /sc-entrypoint.sh
RUN chmod +x /sc-entrypoint.sh

EXPOSE 4566 8765

ENTRYPOINT ["/sc-entrypoint.sh"]
