"""
Import d'une image dans la galerie de NEXUS (version 1.14.0, 10/12/2026).
    python -I importer-image.py <fichier reçu> <PNG de sortie> [note]
Vérifie que c'est bien une image (PNG, JPEG, WebP, BMP, GIF : 1re image), la redresse selon son orientation d'appareil
photo, la passe en RGB (transparence posée sur du blanc) et l'enregistre en PNG SANS ses métadonnées (position GPS,
appareil, date de prise de vue : rien n'est gardé). La fiche .json est écrite avant l'image, l'image sous un nom
provisoire puis renommée : NEXUS ne voit jamais un fichier à moitié écrit. Pas de carte graphique.
Rend sur la sortie standard une ligne JSON : {"width", "height"} ou {"error"}.
"""
import json
import os
import sys
from datetime import datetime
from pathlib import Path

MAX_SIDE = 8192
FORMATS = {"PNG", "JPEG", "WEBP", "BMP", "GIF", "MPO"}


def main(src, dst, note):
    from PIL import Image, ImageOps

    Image.MAX_IMAGE_PIXELS = 80_000_000  # au-delà : refus (protection contre les « bombes » d'images)
    with Image.open(src) as probe:
        if probe.format not in FORMATS:
            raise ValueError(f"Format non pris en charge ({probe.format}) : PNG, JPEG ou WebP.")
        probe.verify()
    with Image.open(src) as im:
        im.seek(0)
        im = ImageOps.exif_transpose(im)
        if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):
            rgba = im.convert("RGBA")
            bg = Image.new("RGB", rgba.size, (255, 255, 255))
            bg.paste(rgba, mask=rgba.getchannel("A"))
            im = bg
        else:
            im = im.convert("RGB")
        w, h = im.size
        if max(w, h) > MAX_SIDE:
            raise ValueError(f"Image trop grande ({w} × {h}) : {MAX_SIDE} px de côté au plus.")
        dst = Path(dst)
        rec = {
            "filename": dst.name, "prompt": note or "Image importée", "seed": None, "width": w, "height": h,
            "created_at": datetime.now().isoformat(timespec="seconds"), "model": "Image importée", "importee": True,
        }
        dst.with_suffix(".json").write_text(json.dumps(rec, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp = dst.with_name(dst.name + ".part")
        im.save(tmp, format="PNG")  # sans exif ni autre métadonnée
        os.replace(tmp, dst)
    print(json.dumps({"width": w, "height": h}), flush=True)


if __name__ == "__main__":
    try:
        main(sys.argv[1], sys.argv[2], (sys.argv[3] if len(sys.argv) > 3 else "").strip()[:300])
    except Exception as exc:  # message lisible pour la page
        msg = str(exc)
        if "decompression bomb" in msg.lower() or "exceeds limit" in msg.lower():
            msg = "Image trop grande (plus de 80 millions de pixels)."
        elif "cannot identify image file" in msg.lower():
            msg = "Ce fichier n'est pas une image reconnue (PNG, JPEG ou WebP)."
        print(json.dumps({"error": msg}, ensure_ascii=False), flush=True)
        sys.exit(1)
