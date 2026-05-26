#!/usr/bin/env bash
set -e

echo "=== Authenticating with Fly.io registry ==="
flyctl auth docker

echo ""
echo "=== Building and pushing url-shortener app image ==="
# Uses python:3.11-slim-bookworm (Docker Hub multi-arch) — no local base dependency
docker build --platform linux/amd64 \
    -f infra/images/url_shortener/app/Dockerfile \
    -t registry.fly.io/systemcraft-api:url-shortener-app-latest .
docker push registry.fly.io/systemcraft-api:url-shortener-app-latest

echo ""
echo "=== Building and pushing postgres image ==="
docker build --platform linux/amd64 \
    -f infra/images/postgres/Dockerfile \
    -t registry.fly.io/systemcraft-api:postgres-urlshortener-latest .
docker push registry.fly.io/systemcraft-api:postgres-urlshortener-latest

echo ""
echo "=== Building and pushing redis image ==="
docker build --platform linux/amd64 \
    -f infra/images/redis/Dockerfile \
    -t registry.fly.io/systemcraft-api:redis-latest .
docker push registry.fly.io/systemcraft-api:redis-latest

echo ""
echo "All images built and pushed successfully."