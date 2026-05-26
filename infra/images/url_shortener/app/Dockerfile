FROM python:3.11-slim-bookworm

RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends libpq-dev && rm -rf /var/lib/apt/lists/*

COPY infra/scenarios/url_shortener/app/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt && pip install --no-cache-dir websockets

WORKDIR /app
COPY infra/scenarios/url_shortener/app /app
COPY infra/images/shared/term_service.py /term_service.py
COPY infra/images/url_shortener/app/entrypoint.sh /sc-entrypoint.sh
RUN chmod +x /sc-entrypoint.sh

EXPOSE 8080 8765

ENTRYPOINT ["/sc-entrypoint.sh"]
