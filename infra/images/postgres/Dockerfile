FROM postgres:15.10-bookworm

RUN apt-get update && apt-get install -y python3 python3-pip && \
    pip3 install websockets --break-system-packages && \
    rm -rf /var/lib/apt/lists/*

COPY infra/images/shared/term_service.py /term_service.py

# Per-scenario seed SQL — entrypoint links one into initdb.d via SC_SCENARIO
# (default url_shortener, preserving the original behavior of this image)
COPY infra/shared/postgres/init.sql /sc-init/url_shortener.sql
COPY infra/scenarios/write_scaling/state0_baseline/init.sql /sc-init/write_scaling.sql
COPY infra/scenarios/fan_out/app/init.sql /sc-init/fan_out.sql
COPY infra/scenarios/search/app/init.sql /sc-init/search.sql
COPY infra/scenarios/stream_proc/app/init.sql /sc-init/stream_proc.sql
COPY infra/scenarios/consistency/app/init.sql /sc-init/consistency.sql
COPY infra/scenarios/blob_store/app/init.sql /sc-init/blob_store.sql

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