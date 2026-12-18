#!/bin/bash
# Cible de test hébergée par l'application. Ni réseau réel, ni microphone, ni identifiant.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p Build/tests
sim="$(xcrun simctl list devices available --json | python3 -I -c '
import json, sys, uuid
devices = json.load(sys.stdin)["devices"].get("com.apple.CoreSimulator.SimRuntime.iOS-27-2", [])
for device in devices:
    if device["name"] == "iPhone 17" and device["isAvailable"]:
        print(str(uuid.UUID(device["udid"])).upper())
        break
else:
    raise SystemExit("iPhone 17 sous iOS 27.2 introuvable")
')"
echo "iPhone 17 · simulateur iOS 27.2"
result="$(mktemp -d "$PWD/Build/essais.XXXXXXXX")/Dot.xcresult"
xcodebuild -project Dot.xcodeproj -scheme Dot -configuration Debug \
  -destination "platform=iOS Simulator,id=$sim" -parallel-testing-enabled NO \
  -resultBundlePath "$result" -derivedDataPath "$PWD/Build/Simulator" \
  -quiet test
xcrun xcresulttool get test-results summary --path "$result" > Build/summary.json
python3 -I - <<'PY'
import json
from pathlib import Path
src = json.loads(Path("Build/summary.json").read_text(encoding="utf-8"))
summary = {k: src[k] for k in ["result", "totalTestCount", "passedTests", "failedTests", "skippedTests"]}
summary.update(device="iPhone 17", os="iOS 27.2", simulator=True)
print(summary)
if (summary["totalTestCount"] < 22 or summary["passedTests"] != summary["totalTestCount"]
        or summary["failedTests"] or summary["skippedTests"] or summary["result"] != "Passed"):
    raise SystemExit("Essais incomplets ou en échec")
Path("Build/tests/resultats.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
PY
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  {
    echo '### Tests sur iPhone 17 simulé · iOS 27.2'
    echo 'Micro, sortie audio et PC simulés. Le verrouillage réel reste à éprouver sur appareil.'
    echo '~~~json'
    cat Build/tests/resultats.json
    echo '~~~'
  } >> "$GITHUB_STEP_SUMMARY"
fi
# Le client de test a joint les rendus à son résultat. Inutile de redémarrer le simulateur.
printf '%s\n' "$result" > Build/result-path.txt
