#!/bin/bash
# Fabrique une application autonome avec le Node arm64 local et les seuls fichiers suivis.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ "$(uname -s)" = Darwin && "$(uname -m)" = arm64 ]] || { echo "Mac Apple Silicon requis"; exit 1; }
node -e 'if (process.arch !== "arm64" || +process.versions.node.split(".")[0] < 24) process.exit(1)'
tmp="$(mktemp -d "${TMPDIR:-/tmp}/nexus-dmg.XXXXXXXX")"
trap 'rm -rf -- "$tmp"' EXIT
disk="$tmp/disque"
app="$disk/NEXUS.app"
mac="$app/Contents/MacOS"
res="$app/Contents/Resources"
root="$res/nexus"
version="$(node -p 'require("./package.json").version')"
[[ "$version" =~ ^[0-9a-zA-Z.-]+$ ]] || exit 1
out="$PWD/dist/NEXUS-$version-arm64.dmg"
mkdir -p "$mac" "$root" "$PWD/dist"
cp installation/mac/Info.plist "$app/Contents/Info.plist"
plutil -lint "$app/Contents/Info.plist"
cp installation/mac/Demarrage.txt "$res/"
cp installation/mac/Demarrage.txt "$disk/À lire.txt"
ln -s /Applications "$disk/Applications"
# Aucune inclusion du dossier de travail, des comptes, des journaux ou des installations T3.
git archive HEAD -- LICENSE package.json OBSIDIAN.md extensions/nexus-atelier server public recettes outils moteurs installation/*.mjs installation/presse-papiers.js installation/REGLE-MEMOIRE.md GUIDE-IA.md INSTALLER.md README.md DOT.md REFERENCE-IA.md CHANGEMENTS.md AGENTS.md | tar -xf - -C "$root"
test ! -e "$root/data" && test ! -e "$root/t3"
mkdir -p "$disk/Obsidian facultatif/extensions" "$disk/Obsidian facultatif/public"
cp "$root/public/guide-obsidian.html" "$disk/Obsidian facultatif/public/"
cp -R "$root/extensions/nexus-atelier" "$disk/Obsidian facultatif/extensions/"
cp "$root/OBSIDIAN.md" "$disk/Obsidian facultatif/"
nodebin="$(node -p 'process.execPath')"
cp "$nodebin" "$mac/node"
cp "$(dirname "$nodebin")/../LICENSE" "$res/Node-LICENSE.txt"
chmod 755 "$mac/node"
xcrun swiftc -swift-version 5 -target arm64-apple-macos14.0 -O -framework AppKit -framework ServiceManagement installation/mac/Nexus.swift -o "$mac/NEXUS"
icons="$tmp/Nexus.iconset"
mkdir -p "$icons"
for n in 16 32 128 256 512; do
  sips -z "$n" "$n" public/nexus-icon.png --out "$icons/icon_${n}x${n}.png" >/dev/null
  sips -z "$((n*2))" "$((n*2))" public/nexus-icon.png --out "$icons/icon_${n}x${n}@2x.png" >/dev/null
done
iconutil -c icns "$icons" -o "$res/Nexus.icns"
# Signature ad hoc uniquement. Aucune identité de publication ni clé privée.
codesign --force --sign - "$mac/node"
codesign --force --sign - "$app"
codesign --verify --deep --strict --verbose=2 "$app"
test -x "$mac/NEXUS"
"$mac/node" --check "$root/installation/lancer-mac.mjs"
hdiutil create -quiet -ov -volname "NEXUS Mac" -srcfolder "$disk" -format UDZO -fs HFS+ "$out"
hdiutil verify "$out"
cd "$PWD/dist"
shasum -a 256 "$(basename "$out")" > SHA256SUMS
cat SHA256SUMS
