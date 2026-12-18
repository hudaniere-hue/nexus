#!/bin/bash
set -eu
cd -- "$(dirname -- "$0")"
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$HOME/.volta/bin"
if ! command -v node >/dev/null 2>&1 || ! node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=16)?0:1)'; then
  echo "NEXUS demande Node.js 22.16 ou plus récent. Installe la version LTS de nodejs.org puis rouvre cette fenêtre."
  exit 1
fi
exec node installation/lancer-mac.mjs "$@"
