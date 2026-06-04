#!/usr/bin/env bash
set -euo pipefail

# ────────────────────────────────────────────────────────────────
# Remove the 19 ad-hoc e2e scripts and 7 screenshot files from
# the project root that have been consolidated into e2e/tests/.
#
# Run from the project root:  bash e2e/cleanup-old-scripts.sh
# ────────────────────────────────────────────────────────────────

SCRIPT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$SCRIPT_DIR"

FILES_TO_REMOVE=(
  # Ad-hoc e2e scripts (consolidated into e2e/tests/)
  "e2e_browser_test.js"
  "e2e_click.js"
  "e2e_complete.js"
  "e2e_debug.js"
  "e2e_debug_overlay.js"
  "e2e_dom.js"
  "e2e_final.js"
  "e2e_final_v2.js"
  "e2e_session_test.js"
  "e2e_stop_correct.js"
  "e2e_stop_final.js"
  "e2e_stop_test.js"
  "e2e_stop_ui_test.js"
  "e2e_stop_verify.js"
  "e2e_ui_test.js"
  "e2e_ui_test2.js"
  "e2e_ui_test3.js"
  "e2e_ui_test4.js"
  "e2e_v5.js"

  # Debug screenshots
  "e2e_final.png"
  "e2e_final_v2.png"
  "e2e_booted.png"
  "e2e_debug.png"
  "e2e_clicked.png"
  "e2e_dom.png"
  "e2e_screenshot.png"
)

REMOVED=0
SKIPPED=0

for file in "${FILES_TO_REMOVE[@]}"; do
  if [[ -f "$file" ]]; then
    rm "$file"
    echo "  removed: $file"
    REMOVED=$((REMOVED + 1))
  else
    echo "  skipped: $file (already gone)"
    SKIPPED=$((SKIPPED + 1))
  fi
done

echo ""
echo "Removed $REMOVED files, $SKIPPED already gone."
