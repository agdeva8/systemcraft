#!/usr/bin/env bash
set -e
flyctl auth docker
echo "=== Step 1: Build app image (python:3.11-slim-bookworm base, linux/amd64) ==="
docker build --platform linux/amd64 \
  -f infra/images/url_shortener/app/Dockerfile \
  -t registry.fly.io/systemcraft-api:url-shortener-app-latest .
echo ""

echo "=== Step 2: Push app image ==="
docker push registry.fly.io/systemcraft-api:url-shortener-app-latest
echo ""

echo "=== Step 3: Verify remote digest ==="
docker buildx imagetools inspect registry.fly.io/systemcraft-api:url-shortener-app-latest 2>&1 | head -5
echo ""

echo "=== Step 4: Clean broken sessions ==="
for app in $(flyctl apps list 2>&1 | grep "^ sc-" | grep -v sc-images | awk '{print $1}'); do
  echo "Destroying $app..."
  flyctl apps destroy "$app" --yes 2>&1 || true
done
echo ""

echo "=== Step 5: Test session create ==="
curl -s -w "\nHTTP_CODE=%{http_code}" -X POST \
  https://systemcraft-api.fly.dev/api/session/create \
  -H "Content-Type: application/json" \
  -d '{"scenario":"url_shortener","boot_state":"state0_baseline"}'
echo ""
echo "Done."
