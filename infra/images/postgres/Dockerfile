FROM postgres:15-bookworm

RUN apt-get update && apt-get install -y python3 python3-pip && \
    pip3 install websockets --break-system-packages && \
    rm -rf /var/lib/apt/lists/*

COPY infra/images/shared/term_service.py /term_service.py
COPY infra/shared/postgres/init.sql /docker-entrypoint-initdb.d/01_init.sql
COPY infra/images/postgres/entrypoint.sh /sc-entrypoint.sh

RUN apt-get update && apt-get install -y --no-install-recommends \
    zsh vim nano less tree jq wget git lsof net-tools dnsutils iputils-ping htop \
    zsh-syntax-highlighting zsh-autosuggestions \
    && rm -rf /var/lib/apt/lists/* \
    && chsh -s /usr/bin/zsh root

COPY infra/images/url_shortener/.zshrc /root/.zshrc
COPY infra/images/url_shortener/.psqlrc /root/.psqlrc

RUN chmod +x /sc-entrypoint.sh

EXPOSE 5432 8765

ENTRYPOINT ["/sc-entrypoint.sh"]