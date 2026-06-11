FROM python:3.11-slim-bookworm

RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends libpq-dev && rm -rf /var/lib/apt/lists/*

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl zsh vim nano less tree jq wget git lsof net-tools dnsutils iputils-ping htop \
    zsh-syntax-highlighting zsh-autosuggestions \
    && rm -rf /var/lib/apt/lists/* \
    && chsh -s /usr/bin/zsh root

COPY infra/images/url_shortener/.zshrc /root/.zshrc

COPY infra/scenarios/write_scaling/app/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt && pip install --no-cache-dir websockets

WORKDIR /app
COPY infra/scenarios/write_scaling/app /app
COPY infra/images/shared/term_service.py /term_service.py
COPY infra/images/write_scaling/app/entrypoint.sh /sc-entrypoint.sh
RUN chmod +x /sc-entrypoint.sh

EXPOSE 8080 8765

ENTRYPOINT ["/sc-entrypoint.sh"]
