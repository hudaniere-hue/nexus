#!/bin/bash
set -euo pipefail
[[ "$(uname)" = Darwin && "${GITHUB_ACTIONS:-}" = true ]] || exit 2
cd "$(dirname "$0")/../../dist"
shasum -a 256 -c SHA256SUMS
mount="$RUNNER_TEMP/Disque NEXUS"
mkdir -p "$mount"
hdiutil attach -quiet -readonly -nobrowse -mountpoint "$mount" ./*.dmg
pid=
cleanup() {
  if [[ -n "$pid" ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" || true
  fi
  hdiutil detach -quiet "$mount"
}
trap cleanup EXIT
app="$mount/NEXUS.app"
node="$app/Contents/MacOS/node"
root="$app/Contents/Resources/nexus"
codesign --verify --deep --strict --verbose=2 "$app"
test -f "$app/Contents/Resources/Node-LICENSE.txt"
test -f "$root/LICENSE"
test -s "$root/OBSIDIAN.md"
test -s "$root/SETUP-DOT.md"
test -s "$root/dot-hub/GUIDE-DOT.md"
test -x "$app/Contents/MacOS/DotVoiceKeys"
"$node" "$root/installation/dot-hub.mjs" --modules
cmp "$root/extensions/dot-voix/voice.js" "$mount/Dot facultatif/dot-voix/voice.js"
test -s "$root/public/guide-obsidian.html"
for file in main.js styles.css manifest.json; do
  cmp "$root/extensions/nexus-atelier/$file" "$mount/Obsidian facultatif/extensions/nexus-atelier/$file"
done
short="$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")"
version="$("$node" -p 'require(process.argv[1]).version' "$root/package.json")"
[[ "$version" = "$short"-mac.* ]]
test -f "$root/outils/dot-cpu-mac.cmake"
test -x "$app/Contents/MacOS/NEXUS"
test ! -e "$root/data"
test ! -e "$root/t3"
test ! -e "$root/.git"
test ! -e "$root/sauvegardes"
export NEXUS_DATA_DIR="$RUNNER_TEMP/Application Support/NEXUS Mac/data"
export NEXUS_MAC_BUNDLE=1 NEXUS_PORT=46280 NEXUS_NO_QUOTA=1 NEXUS_NO_DRIVE_WATCH=1
export NEXUS_OLLAMA_URL=http://127.0.0.1:46282
unset T3CODE_HOME NEXUS_T3_CLI
# Même chemin de lancement que l’app, sans ouvrir de navigateur ni utiliser de Node du système.
PATH=/usr/bin:/bin:/usr/sbin:/sbin "$node" "$root/installation/lancer-mac.mjs" --sans-navigateur &
pid=$!
for _ in {1..50}; do
  kill -0 "$pid"
  if curl -sf "http://127.0.0.1:$NEXUS_PORT/api/health" | grep -q -- '-mac[.]'; then break; fi
  sleep 1
done
"$node" "$root/installation/verifier.mjs" --port "$NEXUS_PORT"
test -f "$NEXUS_DATA_DIR/projects.json"
"$node" -e 'const p=require(process.env.NEXUS_DATA_DIR+"/projects.json"); if(p.length) throw Error("Projet préinstallé inattendu")'
echo "Démarrage et stockage externe vérifiés depuis le DMG."
cd ..
bash installation/mac/essai-web.sh
PATH=/usr/bin:/bin:/usr/sbin:/sbin "$node" installation/mac/essai-notes.mjs "$root"
bash installation/mac/essai-application.sh "$app"
