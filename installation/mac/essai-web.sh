#!/bin/bash
set -euo pipefail
[[ "$(uname)" = Darwin && "${GITHUB_ACTIONS:-}" = true ]] || exit 2
swiftc -swift-version 5 -framework AppKit -framework WebKit installation/mac/WebKit.swift -o "$RUNNER_TEMP/essai-webkit"
"$RUNNER_TEMP/essai-webkit"
node installation/mac/essai-chrome.mjs
