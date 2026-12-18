#!/bin/bash
# Compilation pour appareil, sans compte Apple ni profil de signature.
set -euo pipefail
cd "$(dirname "$0")/.."
commit="$(git rev-parse HEAD)"
[[ "$commit" == "${GITHUB_SHA:-$commit}" ]] || { echo "Révision inattendue" >&2; exit 1; }
xcodebuild -version
xcrun --sdk iphoneos --show-sdk-version
mkdir -p Build
xcodebuild -list -json -project Dot.xcodeproj > Build/project.json
python3 -I - <<'PY'
import json
with open("Build/project.json", encoding="utf-8") as f:
    project = json.load(f)["project"]
for key in ["schemes", "targets"]:
    print(key, project[key])
    if "Dot" not in project[key]:
        raise SystemExit("Cible ou schéma Dot absent")
if "DotTests" not in project["targets"]:
    raise SystemExit("Cible DotTests absente")
PY
xcodebuild -project Dot.xcodeproj -scheme Dot -configuration Release \
  -destination 'generic/platform=iOS' -derivedDataPath "$PWD/Build/Derived" \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO DEVELOPMENT_TEAM= \
  -quiet build
app="Build/Derived/Build/Products/Release-iphoneos/Dot.app"
test -x "$app/Dot"
plutil -lint "$app/Info.plist"
xcrun lipo "$app/Dot" -verify_arch arm64
if codesign -d "$app" 2>/dev/null; then
  echo "Signature inattendue dans le produit." >&2
  exit 1
fi
stage="$(mktemp -d "$PWD/Build/ipa.XXXXXXXX")"
mkdir -p "$stage/Payload" Build/export
ditto --noextattr --norsrc "$app" "$stage/Payload/Dot.app"
(cd "$stage" && COPYFILE_DISABLE=1 /usr/bin/zip -qrX Dot.ipa Payload)
mv "$stage/Dot.ipa" Build/export/Dot.ipa
python3 -I -B ci/verify.py Build/export/Dot.ipa --create-report "$commit"
(cd Build/export && shasum -a 256 Dot.ipa build.json > SHA256SUMS && shasum -a 256 -c SHA256SUMS)
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  {
    echo '### Dot · iOS · paquet non signé'
    echo
    echo 'Les contrôles portent sur le binaire pour appareil. Installation et appels à valider sur iPhone.'
    echo '~~~json'
    cat Build/export/build.json
    echo '~~~'
  } >> "$GITHUB_STEP_SUMMARY"
fi
