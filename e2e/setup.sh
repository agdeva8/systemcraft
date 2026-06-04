#!/usr/bin/env bash
set -euo pipefail

# ────────────────────────────────────────────────────────────────
# SystemCraft E2E — First-Time Setup
#
# Installs npm dependencies and Playwright browsers.
# Run once before using the test suite.
# ────────────────────────────────────────────────────────────────

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

echo "══> Installing npm dependencies..."
cd "$SCRIPT_DIR"
npm install

echo ""
echo "══> Installing Playwright browsers (chromium)..."
npx playwright install --with-deps chromium

echo ""
echo "══> Setup complete!"
echo ""
echo "    Run the full test suite:"
echo "      cd e2e && npm test"
echo ""
echo "    Run smoke tests only:"
echo "      cd e2e && npm run test:smoke"
echo ""
echo "    Run a specific spec:"
echo "      cd e2e && npx playwright test tests/url-shortener.spec.js"
