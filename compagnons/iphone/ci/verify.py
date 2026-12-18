"""Vérification reproductible, sans extraire l'IPA ni utiliser de compte Apple."""
import argparse
import hashlib
import json
from pathlib import Path
import plistlib
import re
import stat
import struct
import subprocess
import zipfile


def require(ok, message):
    if not ok:
        raise ValueError(message)


def verify_macho(data):
    # Mach-O arm64, exécutable 64 bits, LC_BUILD_VERSION pour iOS (pas Simulator).
    magic, cpu, _, kind, count, size, _, _ = struct.unpack_from("<8I", data)
    require((magic, cpu, kind) == (0xfeedfacf, 0x0100000c, 2), "Exécutable arm64 attendu")
    pos = 32
    require(pos + size <= len(data) and 0 < count <= size // 8, "En-tête Mach-O invalide")
    platform = None
    for _ in range(count):
        cmd, length = struct.unpack_from("<II", data, pos)
        require(length >= 8 and pos + length <= 32 + size, "Commande Mach-O invalide")
        require(cmd != 0x1d, "Signature Mach-O inattendue")
        if cmd == 0x32:
            require(length >= 24 and platform is None, "LC_BUILD_VERSION invalide")
            platform, minimum = struct.unpack_from("<II", data, pos + 8)
            require(minimum == 17 << 16, "Version minimale du binaire inattendue")
        pos += length
    require(pos == 32 + size and platform == 2, "Binaire pour iPhone attendu")


def inspect_ipa(path):
    require(0 < path.stat().st_size <= 20 * 1024**2, "Taille IPA hors limite")
    prefix = "Payload/Dot.app/"
    with zipfile.ZipFile(path) as ipa:
        members = ipa.infolist()
        require(len(members) <= 500 and len(ipa.namelist()) == len(set(ipa.namelist())),
                "Entrées dupliquées ou trop nombreuses")
        require(sum(m.file_size for m in members) <= 64 * 1024**2, "Produit décompressé trop grand")
        for m in members:
            name = m.filename
            require(name == "Payload/" or name.startswith(prefix), "Entrée extérieure au paquet")
            require(not set(name.rstrip("/").split("/")) & {"", ".", ".."} and "\\" not in name
                    and not stat.S_ISLNK(m.external_attr >> 16), "Chemin inattendu")
            require("_CodeSignature" not in name and ".xctest" not in name.lower()
                    and not name.lower().endswith(
                (".mobileprovision", ".p8", ".cer", ".p12", ".pem", ".key", ".sqlite", ".swift", ".env")
            ), "Signature, données ou sources inattendues")
        require(ipa.testzip() is None, "CRC invalide")
        info = plistlib.loads(ipa.read(prefix + "Info.plist"))
        for key, expected in {
            "CFBundleIdentifier": "org.nexuslocal.Dot",
            "CFBundlePackageType": "APPL",
            "CFBundleExecutable": "Dot",
            "CFBundleSupportedPlatforms": ["iPhoneOS"],
            "MinimumOSVersion": "17.0",
            "UIDeviceFamily": [1],
            "UIBackgroundModes": ["audio"],
        }.items():
            require(info.get(key) == expected, f"Valeur inattendue pour {key}")
        for key in ["NSMicrophoneUsageDescription", "NSLocalNetworkUsageDescription",
                    "CFBundleShortVersionString", "CFBundleVersion"]:
            require(isinstance(info.get(key), str) and info[key].strip() and "$(" not in info[key],
                    f"Valeur absente pour {key}")
        require(not info.get("NSAppTransportSecurity"), "Exception au transport sécurisé")
        if info["CFBundleVersion"] != "1":
            require(ipa.getinfo(prefix + "Assets.car").file_size > 0, "Ressources manquantes")
            icons = info.get("CFBundleIcons", {}).get("CFBundlePrimaryIcon", {})
            require(icons.get("CFBundleIconName") == "AppIcon", "Icône principale absente")
        program = ipa.getinfo(prefix + "Dot")
        require((program.external_attr >> 16) & 0o111, "Binaire non exécutable")
        verify_macho(ipa.read(program))
    return {
        "bundle": info["CFBundleIdentifier"], "version": info["CFBundleShortVersionString"],
        "build": info["CFBundleVersion"], "minimum": info["MinimumOSVersion"],
        "platform": "iphoneos", "architecture": "arm64", "signed": False,
        "microphone": True, "background": info["UIBackgroundModes"],
        "bytes": path.stat().st_size, "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ipa", type=Path)
    opt = parser.add_mutually_exclusive_group()
    opt.add_argument("--create-report", metavar="COMMIT")
    opt.add_argument("--check-report", metavar="COMMIT")
    args = parser.parse_args()
    values = inspect_ipa(args.ipa)
    report = args.ipa.with_name("build.json")
    if args.create_report or args.check_report:
        commit = args.create_report or args.check_report
        require(re.fullmatch("[0-9a-f]{40}", commit), "SHA complet attendu")
        values["commit"] = commit
        if args.create_report:
            values["xcode"] = subprocess.check_output(["xcodebuild", "-version"], text=True).splitlines()
            values["sdk"] = subprocess.check_output(
                ["xcrun", "--sdk", "iphoneos", "--show-sdk-version"], text=True).strip()
            report.write_text(json.dumps(values, indent=2) + "\n", encoding="utf-8")
        else:
            saved = json.loads(report.read_text(encoding="utf-8"))
            require(all(saved.get(k) == v for k, v in values.items()), "Écart entre rapport et IPA")
            values = saved
    print(json.dumps(values, indent=2))


if __name__ == "__main__":
    main()
