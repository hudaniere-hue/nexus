#!/bin/bash
# Lancer l’exécutable Swift d'une copie de l’application signée avec un profil Mac éphémère.
set -euo pipefail
[[ "$(uname)" = Darwin && "${GITHUB_ACTIONS:-}" = true && "${RUNNER_ENVIRONMENT:-}" = github-hosted ]] || exit 2
copy="$RUNNER_TEMP/Applications de test/NEXUS.app"
support="$HOME/Library/Application Support/NEXUS Mac"
[[ ! -e "$support" && ! -e "$copy" ]] || exit 2
mkdir -p "$(dirname "$copy")"
ditto "$1" "$copy"
launch="$copy/Contents/MacOS/NEXUS"
port=46281
if nc -z 127.0.0.1 "$port"; then echo "Port de test occupé"; exit 1; fi
PATH=/usr/bin:/bin:/usr/sbin:/sbin "$launch" --sans-navigateur --port "$port" &
parent=$!
stop() {
  local child
  child="$(pgrep -P "$parent" -f 'installation/lancer-mac.mjs' || true)"
  kill "$parent" 2>/dev/null || true
  if [[ "$child" =~ ^[0-9]+$ ]]; then kill "$child" 2>/dev/null || true; fi
  wait "$parent" || true
}
trap stop EXIT
for _ in {1..35}; do
  kill -0 "$parent" || break
  if health="$(curl -sf --max-time 2 "http://127.0.0.1:$port/api/health")"; then
    child="$(node -e 'const s=JSON.parse(process.argv[1]);if(!s.ok||s.app!=="NEXUS"||!s.version.includes("-mac.")||!Number.isInteger(s.pid))process.exit(1);console.log(s.pid)' "$health")"
    test "$(ps -p "$child" -o ppid= | tr -d ' ')" = "$parent"
    test -f "$support/data/projects.json"
    test -f "$support/lancement.log"
    test ! -e "$copy/Contents/Resources/nexus/data"
    codesign --verify --deep --strict "$copy"
    echo "Application Swift, serveur enfant, stockage et signature après lancement vérifiés."
    exit 0
  fi
  sleep 1
done
echo "Échec du lancement de l’application Swift sur le Mac éphémère."
if [[ -f "$support/lancement.log" ]]; then tail -20 "$support/lancement.log"; fi
exit 1
