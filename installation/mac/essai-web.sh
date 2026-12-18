#!/bin/bash
set -euo pipefail
[[ "$(uname)" = Darwin && "${GITHUB_ACTIONS:-}" = true ]] || exit 2
swiftc -swift-version 5 -framework AppKit -framework WebKit installation/mac/WebKit.swift -o "$RUNNER_TEMP/essai-webkit"
"$RUNNER_TEMP/essai-webkit"
chrome="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
"$chrome" --version
"$chrome" --headless --disable-gpu --no-first-run --disable-background-networking \
  --user-data-dir="$RUNNER_TEMP/chrome-nexus" --virtual-time-budget=10000 \
  --dump-dom 'http://127.0.0.1:46280/#/projets' > "$RUNNER_TEMP/projets.html"
grep -q 'id="btn-add-project"' "$RUNNER_TEMP/projets.html"
grep -q '⌘K' "$RUNNER_TEMP/projets.html"
echo "Chrome : page Projets et raccourci Mac présents."
