"""Ne conserve que les quatre images synthétiques de l'essai hébergé."""
import json
from pathlib import Path
import re
import struct

folder = Path("Build/captures").resolve()
out = Path("Build/tests")
names = {"accueil", "nuit", "appel", "muet"}
seen = set()
manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
for case in manifest:
    for attachment in case.get("attachments", []):
        name = re.split("[._ -]", attachment.get("suggestedHumanReadableName", "").lower(), maxsplit=1)[0]
        if name not in names:
            continue
        file = (folder / attachment["exportedFileName"]).resolve()
        if file.parent != folder or name in seen or file.stat().st_size > 4 * 1024**2:
            raise ValueError("Pièce jointe inattendue")
        picture = file.read_bytes()
        if picture[:8] != b"\x89PNG\r\n\x1a\n":
            raise ValueError("Capture PNG attendue")
        width, height = struct.unpack_from(">II", picture, 16)
        if not (640 <= width <= 4096 and 800 <= height <= 4096):
            raise ValueError("Dimensions de capture inattendues")
        print(name, width, height)
        (out / (name + ".png")).write_bytes(picture)
        seen.add(name)
if seen != names:
    raise ValueError(f"Captures absentes {sorted(names - seen)}")
