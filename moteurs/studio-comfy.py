"""
Pont NEXUS -> ComfyUI (version 1.13.0 de NEXUS, 10/12/2026). Même protocole que studio-generer.py :
    python -I studio-comfy.py <tâche.json>
et des lignes « @@EVENT {json} » sur la sortie standard (phase, image_start, step, image_done, done, error).

La tâche nomme une RECETTE : un fichier JSON du dossier des recettes, enregistré depuis ComfyUI au format API
(« Export (API) »), où certaines valeurs sont des trous que ce pont remplit :
    {{DESCRIPTION}}  {{GRAINE}}  {{LARGEUR}}  {{HAUTEUR}}  (création)      {{IMAGE}}  {{GRAINE}}  (agrandissement)
Une clé "_nexus" (facultative) décrit la recette pour NEXUS ; elle est retirée avant l'envoi à ComfyUI.

Tâche de création : {recette, prompts, count_per_prompt, seed, width, height, steps, output_dir, reecrire, lora}
    lora (1.14.0, facultatif) : {fichier, force, declencheur} ; la recette dit où la brancher (_nexus.lora : {modele, encodeur}).
Tâche d'entraînement (1.14.0) : {mode: "entrainement", images: [{fichier, legende}], declencheur, sortie (.safetensors),
    etapes, rang, taux, cote, seed, modele_brut}
Tâche d'agrandissement : {recette, mode: "recette", source, sortie, seed}

Confidentialité : l'image produite est copiée là où NEXUS l'attend, puis effacée du dossier output de ComfyUI ; l'image
d'entrée copiée dans comfyui\\input et l'entrée de l'historique de ComfyUI sont effacées aussi. À la fin, les modèles sont
retirés de la carte graphique (POST /free) pour la laisser aux autres travaux.
ComfyUI est démarré au besoin comme ENFANT du pont, et arrêté à la fin du lot : un ComfyUI qui enchaîne les travaux peut
finir par ralentir, et l'arrêt du lot par NEXUS (qui arrête le pont et ses enfants) rend ainsi toute la mémoire de la carte. Un ComfyUI déjà
ouvert (lancé par l'utilisateur pour bâtir ses recettes) est utilisé tel quel et laissé ouvert.
"""
import base64
import copy
import json
import os
import shutil
import socket
import struct
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime
from pathlib import Path

HOST, PORT = "127.0.0.1", int(os.environ.get("NEXUS_COMFY_PORT", "8188"))
BASE = f"http://{HOST}:{PORT}"
COMFY_DIR = Path(os.environ.get("NEXUS_COMFY_DIR") or Path(__file__).resolve().parent.parent / "comfyui")
START_TIMEOUT_S = 300

NODE_LABELS = {
    "TextGenerateV2": "réécriture de la description",
    "TextGenerate": "réécriture de la description",
    "CLIPTextEncode": "lecture de la description",
    "KSampler": "dessin",
    "VAEDecode": "décodage de l'image",
    "VAEDecodeTiled": "décodage de l'image (par tuiles)",
    "VAEEncode": "encodage de l'image",
    "VAEEncodeTiled": "encodage de l'image (par tuiles)",
    "UNETLoader": "chargement du modèle",
    "CLIPLoader": "chargement de l'encodeur de texte",
    "VAELoader": "chargement du décodeur",
    "SeedVR2Conditioning": "SeedVR2 : préparation",
    "SeedVR2PostProcessing": "SeedVR2 : couleurs",
    "SaveImage": "enregistrement",
    "LoadImage": "lecture de l'image",
    "LoraLoaderModelOnly": "chargement de la LoRA",
    "StringConcatenate": "mot déclencheur",
    "LoadImageTextDataSetFromFolder": "lecture des photos d'entraînement",
    "MakeTrainingDataset": "préparation des photos (encodage)",
    "TrainLoraNode": "entraînement",
    "SaveLoRA": "enregistrement de la LoRA",
}


def emit(event_type, **payload):
    print("@@EVENT " + json.dumps({"type": event_type, **payload}, ensure_ascii=False), flush=True)


class EngineError(Exception):
    pass


# ---------- HTTP ----------

def http(method, route, body=None, timeout=30):
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(BASE + route, data=data, method=method, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read()
            return json.loads(raw) if raw and r.headers.get_content_type() == "application/json" else raw
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")
        raise EngineError(f"ComfyUI a refusé ({e.code}) : {summarize_refusal(detail)}") from None


def summarize_refusal(detail):
    try:
        j = json.loads(detail)
        msgs = [j.get("error", {}).get("message", "")]
        for nid, ne in (j.get("node_errors") or {}).items():
            for er in ne.get("errors", [])[:2]:
                msgs.append(f"nœud {nid} ({ne.get('class_type', '?')}) : {er.get('message', '')} {er.get('details', '')}".strip())
        return " · ".join(m for m in msgs if m)[:500]
    except Exception:
        return detail[:300]


def server_up():
    try:
        http("GET", "/system_stats", timeout=3)
        return True
    except Exception:
        return False


CURRENT_PROMPT = {}


def ensure_server():
    """Rend le processus ComfyUI lancé par le pont (à arrêter à la fin), ou None si ComfyUI était déjà ouvert."""
    if server_up():
        return None
    # Le Python qui fait tourner ce pont est celui de ComfyUI (venv, version portable ou ComfyUI Desktop).
    python = Path(os.environ.get("NEXUS_COMFY_PYTHON") or sys.executable)
    if not (COMFY_DIR / "main.py").exists():
        raise EngineError(f"ComfyUI n'est pas ouvert, et NEXUS ne peut pas le lancer : pas de main.py dans {COMFY_DIR}. "
                          f"Ouvre ComfyUI toi-même (port {PORT}), puis relance l'image.")
    if not python.exists():
        raise EngineError(f"Python de ComfyUI introuvable : {python}")
    emit("phase", phase="start", message="Démarrage de ComfyUI...")
    log = COMFY_DIR / "nexus-comfyui.log"
    # Réserve de mémoire laissée libre par ComfyUI (Go) : réglable pour les essais (NEXUS_COMFY_RESERVE) ; allocateur
    # de PyTorch réglable (NEXUS_COMFY_ALLOC, ex. expandable_segments:True). Lot B de l'audit (11/12).
    # Sans réglage, ComfyUI choisit lui-même selon la carte.
    reserve = os.environ.get("NEXUS_COMFY_RESERVE") or ""
    args = [str(python), "main.py", "--listen", HOST, "--port", str(PORT), "--disable-auto-launch"] + (["--reserve-vram", reserve] if reserve else [])
    args += (os.environ.get("NEXUS_COMFY_EXTRA") or "").split()  # ex. --disable-pinned-memory (essais du lot B)
    env = dict(os.environ, MIOPEN_FIND_MODE="FAST")
    if os.environ.get("NEXUS_COMFY_ALLOC"):
        env["PYTORCH_HIP_ALLOC_CONF"] = env["PYTORCH_ALLOC_CONF"] = os.environ["NEXUS_COMFY_ALLOC"]
    with open(log, "ab") as f:
        proc = subprocess.Popen(args, cwd=str(COMFY_DIR), stdout=f, stderr=f, stdin=subprocess.DEVNULL, env=env,
                                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    t0 = time.time()
    while time.time() - t0 < START_TIMEOUT_S:
        time.sleep(2)
        if proc.poll() is not None:
            raise EngineError(f"ComfyUI s'est arrêté au démarrage (code {proc.returncode} ; journal : {log}).")
        if server_up():
            emit("phase", phase="start", message=f"ComfyUI prêt en {time.time() - t0:.0f} s.")
            return proc
        emit("phase", phase="start", message=f"Démarrage de ComfyUI... {time.time() - t0:.0f} s")
    stop_server(proc)
    raise EngineError(f"ComfyUI n'a pas démarré en {START_TIMEOUT_S} s (journal : {log}).")


def stop_server(proc):
    """Arrête le ComfyUI lancé par le pont, avec ses enfants (le python.exe du venv lance le vrai Python en enfant)."""
    if proc is None or proc.poll() is not None:
        return
    if os.name == "nt":
        subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True, timeout=30)
    else:
        proc.terminate()
    try:
        proc.wait(timeout=15)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=5)


# ---------- WebSocket minimal (progression) ----------

class WS:
    def __init__(self, client_id):
        self.sock = socket.create_connection((HOST, PORT), timeout=10)
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall((f"GET /ws?clientId={client_id} HTTP/1.1\r\nHost: {HOST}:{PORT}\r\nUpgrade: websocket\r\n"
                           f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
        buf = b""
        while b"\r\n\r\n" not in buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise EngineError("ComfyUI a fermé la connexion de suivi.")
            buf += chunk
        head, self.buf = buf.split(b"\r\n\r\n", 1)
        if b" 101 " not in head.split(b"\r\n")[0]:
            raise EngineError("ComfyUI refuse la connexion de suivi.")
        self.sock.settimeout(1.0)
        self.frag = b""

    def _need(self, n):
        while len(self.buf) < n:
            chunk = self.sock.recv(65536)  # socket.timeout remonte à l'appelant
            if not chunk:
                raise EngineError("Connexion de suivi coupée.")
            self.buf += chunk

    def _send(self, opcode, payload=b""):
        mask = os.urandom(4)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        self.sock.sendall(bytes([0x80 | opcode, 0x80 | len(payload)]) + mask + masked)

    def recv(self):
        """Un message texte décodé (dict), ou None si rien n'est arrivé dans la seconde."""
        while True:
            try:
                self._need(2)
            except socket.timeout:
                return None
            self.sock.settimeout(30)
            try:
                b0, b1 = self.buf[0], self.buf[1]
                n, off = b1 & 0x7F, 2
                if n == 126:
                    self._need(4)
                    n, off = struct.unpack(">H", self.buf[2:4])[0], 4
                elif n == 127:
                    self._need(10)
                    n, off = struct.unpack(">Q", self.buf[2:10])[0], 10
                masked = b1 & 0x80
                if masked:
                    off += 4
                self._need(off + n)
                payload = self.buf[off:off + n]
                if masked:
                    m = self.buf[off - 4:off]
                    payload = bytes(c ^ m[i % 4] for i, c in enumerate(payload))
                self.buf = self.buf[off + n:]
            finally:
                self.sock.settimeout(1.0)
            opcode, fin = b0 & 0x0F, b0 & 0x80
            if opcode == 9:
                self._send(10, payload)
                continue
            if opcode == 8:
                raise EngineError("ComfyUI a fermé la connexion de suivi.")
            if opcode in (1, 0):
                self.frag += payload
                if not fin:
                    continue
                text, self.frag = self.frag, b""
                try:
                    return json.loads(text.decode("utf-8"))
                except Exception:
                    continue
            # opcode 2 : aperçus binaires, ignorés

    def close(self):
        try:
            self.sock.close()
        except Exception:
            pass


# ---------- Recette ----------

def fill(value, values):
    if isinstance(value, dict):
        return {k: fill(v, values) for k, v in value.items()}
    if isinstance(value, list):
        return [fill(v, values) for v in value]
    if isinstance(value, str):
        for k, v in values.items():
            hole = "{{" + k + "}}"
            if value == hole:
                return v
            if hole in value:
                value = value.replace(hole, str(v))
    return value


def apply_loras(graph, meta, task, reecrire):
    """Version 1.15.0 : une ou plusieurs LoRA (un style + une LoRA à soi), branchées l'une après l'autre ; leurs mots ou
    phrases déclencheurs sont ajoutés devant la description."""
    loras = list(task.get("loras") or ([task["lora"]] if task.get("lora") else []))
    for k, lo in enumerate(loras):
        apply_lora(graph, meta, lo, reecrire, suffix=str(k) if k else "")
    return graph


def apply_lora(graph, meta, lora, reecrire, suffix=""):
    """Branche une LoRA dans une recette de création : un nœud LoraLoaderModelOnly entre le chargeur du modèle
    (_nexus.lora.modele) et tous ses utilisateurs ; le mot déclencheur est ajouté devant le texte lu par l'encodeur
    (_nexus.lora.encodeur), après la réécriture éventuelle (que Qwen ne puisse pas l'oublier)."""
    spot = meta.get("lora") or {}
    mid, enc = str(spot.get("modele") or ""), str(spot.get("encodeur") or "")
    if mid not in graph:
        raise EngineError("Cette recette ne dit pas où brancher une LoRA (clé _nexus.lora).")
    node_id = "nexus_lora" + suffix
    for node in graph.values():
        for k, v in list((node.get("inputs") or {}).items()):
            if v == [mid, 0]:
                node["inputs"][k] = [node_id, 0]
    graph[node_id] = {"class_type": "LoraLoaderModelOnly", "inputs": {
        "model": [mid, 0], "lora_name": str(lora["fichier"]), "strength_model": float(lora.get("force", 1.0))}}
    trig = str(lora.get("declencheur") or "").strip()
    field = str(spot.get("champ") or "text")  # 1.15.0 : TextEncodeQwenImageEditPlus lit « prompt »
    if trig and enc in graph:
        text = graph[enc]["inputs"].get(field)
        if isinstance(text, list):
            graph["nexus_declencheur" + suffix] = {"class_type": "StringConcatenate", "inputs": {"string_a": trig, "string_b": text, "delimiter": ", "}}
            graph[enc]["inputs"][field] = ["nexus_declencheur" + suffix, 0]
        elif isinstance(text, str) and trig.lower() not in text.lower():
            graph[enc]["inputs"][field] = f"{trig}, {text}"
    return graph


def prepare_training_images(task, folder):
    """Copie les photos d'entraînement dans comfyui\\input\\<dossier> : redimensionnées (côté long = « cote », multiples
    de 16), en PNG, chacune avec sa légende .txt (« mot déclencheur, légende »). Sans métadonnées."""
    from PIL import Image, ImageOps
    folder.mkdir(parents=True, exist_ok=True)
    side = int(task.get("cote") or 1024)
    if str(task.get("modele_brut") or "").startswith("z_image"):
        side = min(side, 512)  # 1.17.0 : en 768 px la carte déborde (11 Go partagés le 11/12) ; 512 px reste plat
    trig = str(task.get("declencheur") or "").strip()
    n = 0
    for i, item in enumerate(task.get("images") or []):
        src = Path(item["fichier"])
        if not src.is_file():
            raise EngineError(f"Photo d'entraînement introuvable : {src.name}")
        with Image.open(src) as im:
            im = ImageOps.exif_transpose(im).convert("RGB")
            # Côté long ramené à « side ». Essai du 11/12 (lot B de l'audit) : garder la SURFACE d'un carré side × side
            # (448 × 560 au lieu de 400 × 512 pour une photo en hauteur) rend l'entraînement 70 % plus long (3,8 s par pas
            # au lieu de 2,2 ; 4,7 Go débordés au lieu de 3,2) sans gain net visible : gardé en option, NEXUS_TRAIN_TAILLE=surface.
            scale = min(1.0, side / max(im.size))
            if os.environ.get("NEXUS_TRAIN_TAILLE") == "surface":
                scale = min(1.0, (side * side / (im.width * im.height)) ** 0.5, 1.5 * side / max(im.size))
            w = max(256, int(im.width * scale) // 16 * 16)
            h = max(256, int(im.height * scale) // 16 * 16)
            im = ImageOps.fit(im, (w, h), Image.LANCZOS)
            im.save(folder / f"{i:03d}.png", format="PNG")
        legend = " ".join(str(item.get("legende") or "").split())
        (folder / f"{i:03d}.txt").write_text(", ".join(x for x in (trig, legend) if x), encoding="utf-8")
        n += 1
    if n < 2:
        raise EngineError("Il faut au moins 2 photos pour entraîner une LoRA.")
    return n


def training_graph(task, folder_name, prefix):
    """Graphe d'entraînement (nœuds de ComfyUI) : photos + légendes -> encodage -> Train LoRA -> Save LoRA."""
    raw = str(task.get("modele_brut") or "krea2_raw_int8_convrot.safetensors")
    # Version 1.17.0 : Z-Image de base (6 Go, plus léger que Krea 2 RAW) ; ses LoRA servent avec Z-Image Turbo et BEYOND REALITY.
    if raw.startswith("z_image"):
        clip = {"clip_name": "qwen_3_4b.safetensors", "type": "lumina2", "device": "default"}
        vae = "ae.safetensors"
    else:
        clip = {"clip_name": "qwen3vl_4b_int8_convrot.safetensors", "type": "krea2", "device": "default"}
        vae = "qwen_image_vae.safetensors"
    return {
        "1": {"class_type": "LoadImageTextDataSetFromFolder", "inputs": {"folder": folder_name}},
        "2": {"class_type": "UNETLoader", "inputs": {"unet_name": raw, "weight_dtype": "default"}},
        "3": {"class_type": "CLIPLoader", "inputs": clip},
        "4": {"class_type": "VAELoader", "inputs": {"vae_name": vae}},
        "5": {"class_type": "MakeTrainingDataset", "inputs": {"images": ["1", 0], "vae": ["4", 0], "clip": ["3", 0], "texts": ["1", 1]}},
        "6": {"class_type": "TrainLoraNode", "inputs": {
            "model": ["2", 0], "latents": ["5", 0], "positive": ["5", 1], "batch_size": 1, "grad_accumulation_steps": 1,
            "steps": int(task.get("etapes") or 1000), "learning_rate": float(task.get("taux") or 0.0001), "rank": int(task.get("rang") or 16),
            "optimizer": "AdamW", "loss_function": "MSE", "seed": int(task.get("seed") or 1), "training_dtype": "bf16",
            "lora_dtype": "bf16", "quantized_backward": False, "algorithm": "LoRA", "gradient_checkpointing": True,
            "checkpoint_depth": 1, "offloading": bool(task.get("dechargement", not raw.startswith("z_image"))), "existing_lora": "[None]",
            "bucket_mode": False, "bypass_mode": True}},
        "7": {"class_type": "SaveLoRA", "inputs": {"lora": ["6", 0], "prefix": prefix, "steps": ["6", 2]}},
    }


def main_training(task):
    """Entraîne une LoRA ; la range sous le nom demandé (dossier models\\loras de ComfyUI) ; efface les copies des photos."""
    sortie = Path(task["sortie"])
    tag = uuid.uuid4().hex[:10]
    folder = COMFY_DIR / "input" / f"nexus-train-{tag}"
    prefix = f"nexus-train/{tag}"
    own = None
    ws = None
    t0 = time.time()
    clean_inputs()
    try:
        emit("phase", phase="start", message="Préparation des photos d'entraînement...")
        n = prepare_training_images(task, folder)
        steps = int(task.get("etapes") or 1000)
        own = ensure_server()
        client_id = f"nexus-{uuid.uuid4().hex[:12]}"
        try:
            ws = WS(client_id)
        except Exception:
            ws = None
        emit("image_start", index=1, total=1, prompt=f"Entraînement sur {n} photos", seed=int(task.get("seed") or 1))
        graph = training_graph(task, folder.name, prefix)
        run_prompt(graph, client_id, ws, f"Entraînement ({n} photos, {steps} pas)")
        saved = sorted((COMFY_DIR / "output" / "nexus-train").glob(f"{tag}*.safetensors"), key=lambda f: f.stat().st_mtime)
        if not saved:
            raise EngineError("L'entraînement n'a pas enregistré de LoRA.")
        sortie.parent.mkdir(parents=True, exist_ok=True)
        tmp = sortie.with_name(sortie.name + ".part")
        shutil.move(str(saved[-1]), tmp)
        os.replace(tmp, sortie)
        for f in saved[:-1]:
            f.unlink(missing_ok=True)
        dur = round(time.time() - t0, 1)
        print(f"LORA enregistrée en {dur:.0f} s ({sortie.stat().st_size // 1048576} Mo)", flush=True)
        emit("image_done", filename=sortie.name, width=0, height=0, duration_s=dur, mode="entrainement", photos=n, etapes=steps)
        emit("done", total_duration_s=dur)
    except BaseException:
        if own is None and CURRENT_PROMPT.get("id"):
            try:
                http("POST", "/interrupt", {"prompt_id": CURRENT_PROMPT.get("id")}, timeout=5)
            except Exception:
                pass
        raise
    finally:
        if ws:
            ws.close()
        shutil.rmtree(folder, ignore_errors=True)
        for f in (COMFY_DIR / "output" / "nexus-train").glob(f"{tag}*"):
            f.unlink(missing_ok=True)
        if own is not None:
            stop_server(own)
        else:
            try:
                http("POST", "/free", {"unload_models": True, "free_memory": True}, timeout=30)
            except Exception:
                pass


def load_recipe(path):
    graph = json.loads(Path(path).read_text(encoding="utf-8"))
    meta = graph.pop("_nexus", {}) or {}
    return graph, meta


STALL_SEC = int(os.environ.get("NEXUS_COMFY_STALL_SEC") or 900)  # 15 min sans progrès = bloqué (SeedVR2 : ~4 min d'un bloc)


def wait_history(pid, t0, label, graph):
    """Attend que ComfyUI ait RANGÉ le résultat dans son historique. Le message « execution_success » part avant ce
    rangement : lu trop tôt, l'historique est encore vide (10/12 : « aucune image enregistrée » au 2e agrandissement d'un
    lot alors que ComfyUI calculait encore). Rend l'entrée d'historique ; lève une erreur si ComfyUI a échoué ou perdu
    le travail."""
    absent_since = None
    last_beat = 0.0
    waited = time.time()
    while True:
        h = http("GET", f"/history/{pid}").get(pid)
        if h:
            st = h.get("status") or {}
            if st.get("status_str") == "error":
                msgs = [m[1] for m in st.get("messages") or [] if m and m[0] == "execution_error"]
                detail = msgs[0] if msgs else {}
                raise EngineError(f"ComfyUI : {detail.get('node_type', '?')} : {str(detail.get('exception_message', '')).strip()[:400]}")
            if st.get("completed") or (h.get("outputs") and st.get("status_str") == "success"):
                return h
        q = http("GET", "/queue")
        busy = [x for x in (q.get("queue_running") or []) + (q.get("queue_pending") or []) if len(x) > 1 and x[1] == pid]
        now = time.time()
        if not busy and not h:
            absent_since = absent_since or now
            if now - absent_since > 30:
                raise EngineError("ComfyUI a perdu le travail (ni en cours, ni dans son historique).")
        else:
            absent_since = None
        if now - waited > STALL_SEC:
            raise EngineError(f"ComfyUI ne termine pas ({STALL_SEC // 60} min sans résultat) : travail arrêté.")
        if now - last_beat > 5:
            last_beat = now
            emit("phase", phase="generating", message=f"{label} : fin du calcul... {now - t0:.0f} s")
        time.sleep(0.5)


def run_prompt(graph, client_id, ws, label):
    """Envoie la recette, suit l'avancement, rend (outputs, durée). Efface l'entrée de l'historique."""
    queue = http("GET", "/queue")
    if queue.get("queue_running") or queue.get("queue_pending"):
        emit("phase", phase="queue", message="ComfyUI termine d'abord un autre travail (file d'attente)...")
    t0 = time.time()
    rep = http("POST", "/prompt", {"prompt": graph, "client_id": client_id})
    pid = rep.get("prompt_id")
    if not pid:
        raise EngineError("ComfyUI n'a pas accepté la recette.")
    # Pour « Arrêter » dans NEXUS : n'interrompre que CE travail (jamais celui que l'utilisateur a lancé dans ComfyUI).
    CURRENT_PROMPT["id"] = pid
    emit("comfy_prompt", prompt_id=pid)
    last_beat = 0.0
    last_real = time.time()
    node_now = None
    try:
        while True:
            msg = ws.recv() if ws else None
            now = time.time()
            # 1.17.1 (audit Gemini B7) : le battement ci-dessous réarme le délai de NEXUS ; sans vrai progrès de ComfyUI
            # pendant STALL_SEC, c'est un blocage (pilote figé) : on arrête au lieu d'attendre sans fin.
            if now - last_real > STALL_SEC:
                raise EngineError(f"ComfyUI ne progresse plus depuis {STALL_SEC // 60} min (carte ou pilote bloqué ?) : travail arrêté.")
            if msg is None:
                if now - last_beat > 5:
                    last_beat = now
                    what = NODE_LABELS.get(graph.get(node_now, {}).get("class_type"), "calcul") if node_now else "en attente"
                    emit("phase", phase="generating", message=f"{label} : {what}... {now - t0:.0f} s")
                    if not ws:  # secours sans suivi : l'historique dit quand c'est fini
                        h = http("GET", f"/history/{pid}").get(pid)
                        if h and h.get("status", {}).get("completed"):
                            break
                        if h and h.get("status", {}).get("status_str") == "error":
                            raise EngineError("ComfyUI a signalé une erreur (voir son journal).")
                continue
            data = msg.get("data") or {}
            if data.get("prompt_id") not in (None, pid):
                continue
            t = msg.get("type")
            if t in ("executing", "progress", "executed"):
                last_real = now
            if t == "executing":
                if data.get("node") is None and data.get("prompt_id") == pid:
                    break
                node_now = data.get("node")
                cls = graph.get(node_now, {}).get("class_type")
                emit("phase", phase="generating", message=f"{label} : {NODE_LABELS.get(cls, cls or 'calcul')}...")
                last_beat = now
            elif t == "progress":
                cls = graph.get(str(data.get("node")), {}).get("class_type")
                if cls in ("KSampler", "TrainLoraNode"):
                    emit("step", step=int(data.get("value") or 0), steps=int(data.get("max") or 0))
                    last_beat = now
            elif t == "execution_success":
                break  # la fin est confirmée plus bas par l'historique
            elif t == "execution_error":
                raise EngineError(f"ComfyUI : {data.get('node_type', '?')} : {str(data.get('exception_message', '')).strip()[:400]}")
            elif t == "execution_interrupted":
                raise EngineError("ComfyUI a été interrompu.")
        hist = wait_history(pid, t0, label, graph)
        return hist.get("outputs") or {}, round(time.time() - t0, 1)
    finally:
        try:
            http("POST", "/history", {"delete": [pid]})
        except Exception:
            pass


def take_outputs(outputs, graph):
    """Les images enregistrées (chemins dans comfyui\\output) et le texte réécrit, s'il y en a un."""
    files, text = [], None
    for nid, out in outputs.items():
        for im in out.get("images") or []:
            if im.get("type") == "output":
                files.append(COMFY_DIR / "output" / im.get("subfolder", "") / im["filename"])
        if out.get("text") and graph.get(nid, {}).get("class_type") == "PreviewAny":
            t = out["text"]
            text = t[0] if isinstance(t, list) and t else t
    return files, text


def biggest(files):
    from PIL import Image  # fourni avec ComfyUI

    best, best_px, size = None, -1, (0, 0)
    for f in files:
        try:
            with Image.open(f) as im:
                px = im.size[0] * im.size[1]
                if px > best_px:
                    best, best_px, size = f, px, im.size
        except Exception:
            pass
    return best, size


def to_rgb_png(src, dst):
    """Écrit l'image sous un nom provisoire puis la renomme : NEXUS ne voit jamais un fichier à moitié écrit (une image
    4K de 12 Mo prend quelques secondes à écrire ; lue pendant ce temps, la vignette restait abîmée)."""
    from PIL import Image

    dst = Path(dst)
    tmp = dst.with_name(dst.name + ".part")
    with Image.open(src) as im:
        (im.convert("RGB") if im.mode != "RGB" else im).save(tmp, format="PNG")
    os.replace(tmp, dst)


def unique_path(out_dir, seed):
    stamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
    base = f"{stamp}_s{seed}"
    name, k = base, 2
    while (out_dir / f"{name}.png").exists() or (out_dir / f"{name}.json").exists():
        name, k = f"{base}_{k}", k + 1
    return out_dir / f"{name}.png"


def connect():
    client_id = f"nexus-{uuid.uuid4().hex[:12]}"
    try:
        return client_id, WS(client_id)
    except Exception:
        return client_id, None


def clean_inputs():
    """Images d'entrée laissées par un lot arrêté net (le pont coupé par « Arrêter ») : effacées au lot suivant."""
    # 1.17.1 (audit Gemini B6) : les DOSSIERS nexus-train-* (photos d'un entraînement coupé) aussi ; unlink échouait dessus.
    for f in (COMFY_DIR / "input").glob("nexus-*"):
        try:
            if f.is_dir():
                shutil.rmtree(f, ignore_errors=True)
            else:
                f.unlink()
        except OSError:
            pass
    for f in (COMFY_DIR / "output" / "nexus-train").glob("*"):
        try:
            f.unlink()
        except OSError:
            pass


def without_rewrite(graph, meta, text):
    rw = meta.get("reecriture") or {}
    if rw.get("noeud") in graph and rw.get("encodeur") in graph:
        graph[rw["encodeur"]]["inputs"]["text"] = text
        graph.pop(rw["noeud"], None)
        graph.pop(rw.get("apercu"), None)
    return graph


def main_chain(task, recipe_path, meta, chain):
    """Recette enchaînée (clé _nexus.enchainement {creation, agrandir} : deux recettes du même dossier). Toutes les images
    sont d'abord dessinées, puis toutes agrandies : les deux gros modèles ne se remplacent plus sur la carte à chaque
    image (mesuré le 10/12 : dans un lot Krea 2 → 4K d'un seul graphe, 105 s par image puis 292 s dès la 3e). Entre les
    deux phases, un ComfyUI lancé par le pont est redémarré (mémoire de la carte remise à neuf)."""
    folder = recipe_path.parent
    g_create, m_create = load_recipe(folder / f"{chain['creation']}.json")
    g_up, m_up = load_recipe(folder / f"{chain['agrandir']}.json")
    t_create = m_create.get("titre") or chain["creation"]
    model = meta.get("modele") or f"{recipe_path.stem} (ComfyUI)"
    prompts = [str(p) for p in task.get("prompts") or []]
    count = max(1, int(task.get("count_per_prompt") or 1))
    seed0 = int(task.get("seed") or 1)
    width, height = int(task["width"]), int(task["height"])
    out_dir = Path(task["output_dir"])
    out_dir.mkdir(parents=True, exist_ok=True)
    reecrire = task.get("reecrire", True) is not False
    total = len(prompts) * count
    clean_inputs()
    own = ensure_server()
    client_id, ws = connect()
    t_job = time.time()
    bases = []
    try:
        idx = 0
        for p in prompts:
            for _ in range(count):
                idx += 1
                seed = seed0 + idx - 1
                emit("phase", phase="generating", message=f"Étape 1 sur 2 : {t_create} dessine l'image {idx} sur {total}")
                graph = fill(copy.deepcopy(g_create), {"DESCRIPTION": p, "GRAINE": seed, "LARGEUR": width, "HAUTEUR": height})
                if not reecrire:
                    graph = without_rewrite(graph, m_create, p)
                if task.get("lora") or task.get("loras"):
                    apply_loras(graph, m_create, task, reecrire)
                outputs, dur = run_prompt(graph, client_id, ws, f"Dessin {idx}/{total}")
                files, rewritten = take_outputs(outputs, graph)
                best, _ = biggest(files)
                if not best:
                    raise EngineError(f"La recette « {chain['creation']} » n'a enregistré aucune image.")
                inp = COMFY_DIR / "input" / f"nexus-{uuid.uuid4().hex[:10]}.png"
                to_rgb_png(best, inp)
                for f in files:
                    f.unlink(missing_ok=True)
                bases.append({"prompt": p, "seed": seed, "input": inp, "dur": dur, "rewritten": rewritten})
                print(f"DESSIN {idx}/{total} en {dur:.1f} s", flush=True)
        if ws:
            ws.close()
            ws = None
        if own is not None:
            emit("phase", phase="start", message="Étape 2 sur 2 : ComfyUI repart à neuf pour l'agrandissement")
            stop_server(own)
            own = None
            own = ensure_server()
        else:
            try:
                http("POST", "/free", {"unload_models": True, "free_memory": True}, timeout=30)
            except Exception:
                pass
        client_id, ws = connect()
        for i, b in enumerate(bases, 1):
            emit("image_start", index=i, total=total, prompt=b["prompt"], seed=b["seed"])
            graph = fill(copy.deepcopy(g_up), {"IMAGE": b["input"].name, "GRAINE": b["seed"]})
            outputs, dur2 = run_prompt(graph, client_id, ws, f"Agrandissement {i}/{total}")
            files, _ = take_outputs(outputs, graph)
            best, (w, h) = biggest(files)
            if not best:
                raise EngineError(f"La recette « {chain['agrandir']} » n'a enregistré aucune image.")
            out = unique_path(out_dir, b["seed"])
            rec = {
                "filename": out.name, "prompt": b["prompt"], "seed": b["seed"], "width": w, "height": h,
                "steps": int(meta.get("etapes") or m_create.get("etapes") or 0), "duration_s": round(b["dur"] + dur2, 1),
                "created_at": datetime.now().isoformat(timespec="seconds"), "model": model, "recette": recipe_path.stem,
            }
            if b["rewritten"] and reecrire:
                rec["prompt_reecrit"] = str(b["rewritten"]).strip()[:4000]
            if task.get("lora"):
                rec["lora"] = {"fichier": str(task["lora"]["fichier"]), "force": float(task["lora"].get("force", 1.0))}
            if task.get("loras"):
                rec["loras"] = [{"fichier": str(x["fichier"]), "force": float(x.get("force", 1.0))} for x in task["loras"]]
            if task.get("style"):
                rec["style"] = str(task["style"])
            if task.get("comparaison"):
                rec["nexus_comparaison"] = str(task["comparaison"])
            out.with_suffix(".json").write_text(json.dumps(rec, ensure_ascii=False, indent=2), encoding="utf-8")
            to_rgb_png(best, out)
            for f in files:
                f.unlink(missing_ok=True)
            b["input"].unlink(missing_ok=True)
            print(f"IMAGE enregistrée : dessin {b['dur']:.1f} s + agrandissement {dur2:.1f} s ({w} × {h})", flush=True)
            emit("image_done", **rec)
        emit("done", total_duration_s=round(time.time() - t_job, 1))
    except BaseException:
        if own is None:
            try:
                http("POST", "/interrupt", {"prompt_id": CURRENT_PROMPT.get("id")} if CURRENT_PROMPT.get("id") else {}, timeout=5)
            except Exception:
                pass
        raise
    finally:
        if ws:
            ws.close()
        for b in bases:
            b["input"].unlink(missing_ok=True)
        if own is not None:
            stop_server(own)
        else:
            try:
                http("POST", "/free", {"unload_models": True, "free_memory": True}, timeout=30)
            except Exception:
                pass


def main_batch(task):
    """Version 1.15.0 (« choisir, puis agrandir ») : la même recette d'agrandissement sur plusieurs images, dans UN ComfyUI
    (démarré pour l'occasion s'il ne tournait pas : mémoire de la carte à neuf). Une image en échec n'arrête pas les autres :
    l'erreur est signalée à la fin."""
    recipe_path = Path(task["recette"])
    graph0, meta = load_recipe(recipe_path)
    label = meta.get("titre") or recipe_path.stem
    items = list(task.get("items") or [])
    clean_inputs()
    own = ensure_server()
    client_id, ws = connect()
    t_job = time.time()
    failures = []
    try:
        for i, it in enumerate(items, 1):
            src = Path(it["source"])
            seed = int(it.get("seed") or 1)
            emit("image_start", index=i, total=len(items), prompt=f"{label} : image {i} sur {len(items)}", seed=seed)
            copied = COMFY_DIR / "input" / f"nexus-{uuid.uuid4().hex[:10]}{src.suffix.lower() or '.png'}"
            try:
                copied.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(src, copied)
                graph = fill(copy.deepcopy(graph0), {"IMAGE": copied.name, "GRAINE": seed})
                outputs, dur = run_prompt(graph, client_id, ws, f"Agrandissement {i}/{len(items)}")
                files, _ = take_outputs(outputs, graph)
                best, (w, h) = biggest(files)
                if not best:
                    raise EngineError("la recette n'a enregistré aucune image")
                out = Path(it["sortie"])
                to_rgb_png(best, out)
                for f in files:
                    f.unlink(missing_ok=True)
                print(f"IMAGE enregistrée en {dur:.1f} s ({w} × {h})", flush=True)
                emit("image_done", index=i, filename=out.name, width=w, height=h, duration_s=dur, mode="recette")
            except EngineError as exc:
                if "interrompu" in str(exc):
                    raise
                failures.append(f"image {i} : {exc}")
                print(f"ÉCHEC image {i} : {exc}", flush=True)
            finally:
                copied.unlink(missing_ok=True)
        if failures:
            emit("error", message=f"{len(failures)} image(s) sur {len(items)} n'ont pas pu être agrandies : " + " ; ".join(failures)[:500])
        emit("done", total_duration_s=round(time.time() - t_job, 1))
    except BaseException:
        if own is None and CURRENT_PROMPT.get("id"):
            try:
                http("POST", "/interrupt", {"prompt_id": CURRENT_PROMPT.get("id")}, timeout=5)
            except Exception:
                pass
        raise
    finally:
        if ws:
            ws.close()
        if own is not None:
            stop_server(own)
        else:
            try:
                http("POST", "/free", {"unload_models": True, "free_memory": True}, timeout=30)
            except Exception:
                pass


# ---------- Version 1.16.0 : outils sur une image (détourer, zone, cadre…), graphes écrits ici ----------

BG_MODELS = {"normal": "birefnet.safetensors", "fin": "birefnet_v2_dis5k_bf16.safetensors"}


def graph_detourer(task, image_name):
    model = BG_MODELS.get(str(task.get("precision") or "normal"), BG_MODELS["normal"])
    return {
        "1": {"class_type": "LoadImage", "inputs": {"image": image_name}},
        "2": {"class_type": "LoadBackgroundRemovalModel", "inputs": {"bg_removal_name": model}},
        "3": {"class_type": "RemoveBackground", "inputs": {"bg_removal_model": ["2", 0], "image": ["1", 0], "resolution": 1024}},
        "4": {"class_type": "MaskToImage", "inputs": {"mask": ["3", 0]}},
        "5": {"class_type": "SaveImage", "inputs": {"images": ["4", 0], "filename_prefix": "nexus_masque"}},
    }


def compose_cutout(src, mask_file, out, fond):
    """PNG détouré en pleine résolution : l'image d'origine + le masque comme transparence (ou sur fond blanc)."""
    from PIL import Image
    im = Image.open(src).convert("RGB")
    m = Image.open(mask_file).convert("L")
    if m.size != im.size:
        m = m.resize(im.size, Image.LANCZOS)
    tmp = out.with_name(out.name + ".part")
    if fond in ("blanc", "noir", "flou"):
        # 1.17.1 : fond noir, ou l'image elle-même très floutée (le sujet ressort, l'ambiance reste).
        from PIL import ImageFilter
        if fond == "flou":
            bg = im.filter(ImageFilter.GaussianBlur(max(8, round(max(im.size) / 60))))
        else:
            bg = Image.new("RGB", im.size, (255, 255, 255) if fond == "blanc" else (0, 0, 0))
        bg.paste(im, (0, 0), m)
        bg.save(tmp, format="PNG")
    else:
        rgba = im.copy()
        rgba.putalpha(m)
        rgba.save(tmp, format="PNG")
    os.replace(tmp, out)
    hist = m.histogram()
    kept = sum(hist[128:]) / max(1, m.size[0] * m.size[1])
    return im.size, kept


def main_tool(task):
    mode = task["mode"]
    src = Path(task["source"])
    out = Path(task["sortie"])
    emit("image_start", index=1, total=1, prompt=task.get("libelle") or mode, seed=int(task.get("seed") or 0))
    clean_inputs()
    own = ensure_server()
    client_id, ws = connect()
    t0 = time.time()
    copied = COMFY_DIR / "input" / f"nexus-{uuid.uuid4().hex[:10]}{src.suffix.lower() or '.png'}"
    try:
        copied.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, copied)
        if mode in ("zone", "cadre"):
            (w, h), dur = run_zone(task, client_id, ws, src, out)
            print(f"{'ZONE' if mode == 'zone' else 'CADRE'} en {dur:.1f} s ({w} × {h})", flush=True)
            emit("image_done", filename=out.name, width=w, height=h, duration_s=round(time.time() - t0, 1), mode=mode)
            emit("done", total_duration_s=round(time.time() - t0, 1))
            return
        if mode == "composer":
            (w, h), dur = run_compose(task, client_id, ws, src, copied, out)
            print(f"COMPOSITION ({task.get('controle')}) en {dur:.1f} s ({w} × {h})", flush=True)
            emit("image_done", filename=out.name, width=w, height=h, duration_s=round(time.time() - t0, 1), mode=mode)
            emit("done", total_duration_s=round(time.time() - t0, 1))
            return
        if mode == "detailler":
            (w, h), done, found = run_detail(task, client_id, ws, src, copied, out)
            if not done:
                # 1.17.1 (audit Gemini B10.4) : rien n'a été repassé : pas de copie identique dans la galerie.
                out.unlink(missing_ok=True)
                raise EngineError("rien à repasser : " + ("aucun objet de ce type trouvé dans l'image." if not found else "les objets trouvés sont déjà assez grands et détaillés."))
            print(f"DÉTAILS : {done} objet(s) repassé(s) sur {found} trouvé(s), en {time.time() - t0:.1f} s", flush=True)
            emit("image_done", filename=out.name, width=w, height=h, duration_s=round(time.time() - t0, 1), mode=mode, objets=done, trouves=found)
            emit("done", total_duration_s=round(time.time() - t0, 1))
            return
        if mode == "detourer":
            graph = graph_detourer(task, copied.name)
        else:
            raise EngineError(f"outil inconnu : {mode}")
        outputs, dur = run_prompt(graph, client_id, ws, "Détourage" if mode == "detourer" else mode)
        files, _ = take_outputs(outputs, graph)
        best, _ = biggest(files)
        if not best:
            raise EngineError("ComfyUI n'a rendu aucune image")
        if mode == "detourer":
            (w, h), kept = compose_cutout(src, best, out, str(task.get("fond") or "transparent"))
            if kept < 0.01:
                print("ATTENTION : presque rien n'a été gardé (sujet non reconnu ?)", flush=True)
            print(f"DÉTOURAGE en {dur:.1f} s ({w} × {h}, {kept * 100:.0f} % de l'image gardée)", flush=True)
        for f in files:
            f.unlink(missing_ok=True)
        emit("image_done", filename=out.name, width=w, height=h, duration_s=round(time.time() - t0, 1), mode=mode, garde=round(kept, 3) if mode == "detourer" else None)
        emit("done", total_duration_s=round(time.time() - t0, 1))
    except BaseException:
        if own is None and CURRENT_PROMPT.get("id"):
            try:
                http("POST", "/interrupt", {"prompt_id": CURRENT_PROMPT.get("id")}, timeout=5)
            except Exception:
                pass
        raise
    finally:
        copied.unlink(missing_ok=True)
        if ws:
            ws.close()
        if own is not None:
            stop_server(own)
        else:
            try:
                http("POST", "/free", {"unload_models": True, "free_memory": True}, timeout=30)
            except Exception:
                pass


TOOL_MODES = {"detourer", "zone", "cadre", "detailler", "composer"}


# ---------- Version 1.16.0 : même composition (idée 10) ----------
# Une NOUVELLE image (autre description) qui reprend la structure d'une image : ses contours (Canny), sa profondeur
# (Depth Anything 3) ou la pose des personnes (SDPose). Z-Image Turbo + ControlNet Union 2.1.

COMPOSE_PATCH = "Z-Image-Turbo-Fun-Controlnet-Union-2.1-lite-2602-8steps.safetensors"  # le complet (6,7 Go) ferait déborder la carte
COMPOSE_STRENGTH = {"souple": 0.6, "moyen": 0.8, "strict": 1.0}


def compose_size(w, h, target=1024 * 1024):
    f = min(1.0, (1.4e6 / (w * h)) ** 0.5) if w * h > 1.4e6 else (target / (w * h)) ** 0.5
    return max(256, int(round(w * f / 16)) * 16), max(256, int(round(h * f / 16)) * 16)


def graph_compose(image_name, controle, w, h, prompt, seed, strength):
    g = {"1": {"class_type": "LoadImage", "inputs": {"image": image_name}}}
    if controle == "contours":
        g["2"] = {"class_type": "Canny", "inputs": {"image": ["1", 0], "low_threshold": 0.15, "high_threshold": 0.35}}
        ctrl = ["2", 0]
    elif controle == "profondeur":
        g["2"] = {"class_type": "LoadDA3Model", "inputs": {"model_name": "depth_anything_3_base.safetensors", "weight_dtype": "default"}}
        g["3"] = {"class_type": "DA3Inference", "inputs": {"da3_model": ["2", 0], "image": ["1", 0], "resolution": 504, "resize_method": "upper_bound_resize", "mode": "mono"}}
        g["4"] = {"class_type": "DA3Render", "inputs": {"da3_geometry": ["3", 0], "output": "depth", "output.normalization": "v2_style", "output.apply_sky_clip": False}}
        ctrl = ["4", 0]
    elif controle == "pose":
        g["2"] = {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "sdpose_wholebody_fp16.safetensors"}}
        g["3"] = {"class_type": "SDPoseKeypointExtractor", "inputs": {"model": ["2", 0], "vae": ["2", 2], "image": ["1", 0], "batch_size": 16}}
        g["4"] = {"class_type": "SDPoseDrawKeypoints", "inputs": {"keypoints": ["3", 0], "draw_body": True, "draw_hands": True, "draw_face": True, "draw_feet": False,
                                                                 "stick_width": 4, "face_point_size": 2, "score_threshold": 0.3, "draw_head": True}}
        ctrl = ["4", 0]
    else:
        raise EngineError(f"contrôle inconnu : {controle}")
    g.update({
        "10": {"class_type": "UNETLoader", "inputs": {"unet_name": "z_image_turbo_int8_convrot.safetensors", "weight_dtype": "default"}},
        "11": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen_3_4b.safetensors", "type": "lumina2", "device": "default"}},
        "12": {"class_type": "VAELoader", "inputs": {"vae_name": "ae.safetensors"}},
        "13": {"class_type": "ModelPatchLoader", "inputs": {"name": COMPOSE_PATCH}},
        "14": {"class_type": "ZImageFunControlnet", "inputs": {"model": ["10", 0], "model_patch": ["13", 0], "vae": ["12", 0], "strength": strength, "image": ctrl}},
        "15": {"class_type": "ModelSamplingAuraFlow", "inputs": {"model": ["14", 0], "shift": 3}},
        "16": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["11", 0], "text": prompt}},
        "17": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["16", 0]}},
        "18": {"class_type": "EmptySD3LatentImage", "inputs": {"width": w, "height": h, "batch_size": 1}},
        "19": {"class_type": "KSampler", "inputs": {"model": ["15", 0], "positive": ["16", 0], "negative": ["17", 0], "latent_image": ["18", 0],
                                                   "seed": seed, "steps": 8, "cfg": 1, "sampler_name": "res_multistep", "scheduler": "simple", "denoise": 1}},
        "20": {"class_type": "VAEDecode", "inputs": {"samples": ["19", 0], "vae": ["12", 0]}},
        "21": {"class_type": "SaveImage", "inputs": {"images": ["20", 0], "filename_prefix": "nexus_compose"}},
        "22": {"class_type": "SaveImage", "inputs": {"images": [ctrl[0], ctrl[1]], "filename_prefix": "nexus_ctrl"}},
    })
    return g


def run_compose(task, client_id, ws, src, copied, out):
    from PIL import Image
    prompt = str(task.get("description") or "").strip()
    if not prompt:
        raise EngineError("décris la nouvelle image")
    controle = str(task.get("controle") or "contours")
    with Image.open(src) as im:
        w, h = compose_size(*im.size)
    strength = COMPOSE_STRENGTH.get(str(task.get("intensite") or "moyen"), 0.8)
    g = graph_compose(copied.name, controle, w, h, prompt, int(task.get("seed") or 1), strength)
    outputs, dur = run_prompt(g, client_id, ws, {"contours": "Contours", "profondeur": "Profondeur", "pose": "Pose"}.get(controle, controle))
    files = []
    made = None
    for nid, o in outputs.items():
        for im in o.get("images") or []:
            if im.get("type") == "output":
                p = COMFY_DIR / "output" / im.get("subfolder", "") / im["filename"]
                files.append(p)
                if nid == "21":
                    made = p
    try:
        if not made:
            raise EngineError("ComfyUI n'a rendu aucune image")
        if task.get("garder_controle"):
            shutil.copyfile([f for f in files if f != made][0], str(out) + ".controle.png")
        tmp = out.with_name(out.name + ".part")
        shutil.copyfile(made, tmp)
        os.replace(tmp, out)
    finally:
        for f in files:
            f.unlink(missing_ok=True)
    return (w, h), dur


# ---------- Version 1.16.0 : détailleur (idée 5) ----------
# 1) WeVisOne-VL repère ce qu'on lui demande (« face », « hand », « building », ou tout autre mot) et rend un masque par objet ;
# 2) chaque objet est découpé avec de la marge, agrandi (c'est là que les détails se gagnent), repassé par Z-Image
#    (image vers image, force légère), puis recollé à travers son masque adouci. Le reste de l'image ne bouge pas.

DETAIL_DETECTOR = os.environ.get("NEXUS_DETECTEUR") or "wevisone_vl_2b_int8_convrot.safetensors"
DETAIL_MAX = 8
DETAIL_FORCES = {"leger": 0.28, "moyen": 0.38, "fort": 0.5}
# 1.17.3 (audit Gemini) : « redessiner » = vraie retouche (module de retouche de zone, comme « Retoucher une zone ») :
# l'objet est entièrement redessiné dans son masque élargi, avec plus de contexte autour et une description ciblée.
# Pour une main ratée (doigts en trop, fondus) : repasser à 0,38 garde la forme fausse, redessiner la refait.
REDRAW_HINTS = {
    "hand": "a natural human hand with five well-formed fingers, correct anatomy, natural pose, realistic knuckles and nails",
    "face": "a natural human face with correct anatomy, symmetrical eyes, realistic skin",
}


def graph_detect(image_name, query):
    return {
        "1": {"class_type": "LoadImage", "inputs": {"image": image_name}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": DETAIL_DETECTOR, "type": "stable_diffusion", "device": "default"}},
        "3": {"class_type": "WeVisOneDetect", "inputs": {"clip": ["2", 0], "image": ["1", 0], "task": "segmentation", "query": query, "individual_masks": True, "max_length": 4096}},
        "4": {"class_type": "MaskToImage", "inputs": {"mask": ["3", 0]}},
        "5": {"class_type": "SaveImage", "inputs": {"images": ["4", 0], "filename_prefix": "nexus_detect"}},
    }


def graph_refine(image_name, w, h, prompt, seed, denoise):
    return {
        "1": {"class_type": "LoadImage", "inputs": {"image": image_name}},
        "2": {"class_type": "UNETLoader", "inputs": {"unet_name": "z_image_turbo_int8_convrot.safetensors", "weight_dtype": "default"}},
        "3": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen_3_4b.safetensors", "type": "lumina2", "device": "default"}},
        "4": {"class_type": "VAELoader", "inputs": {"vae_name": "ae.safetensors"}},
        "5": {"class_type": "ModelSamplingAuraFlow", "inputs": {"model": ["2", 0], "shift": 3}},
        "6": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["3", 0], "text": prompt}},
        "7": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["6", 0]}},
        "8": {"class_type": "ImageScale", "inputs": {"image": ["1", 0], "upscale_method": "lanczos", "width": w, "height": h, "crop": "disabled"}},
        "9": {"class_type": "VAEEncode", "inputs": {"pixels": ["8", 0], "vae": ["4", 0]}},
        "10": {"class_type": "KSampler", "inputs": {"model": ["5", 0], "positive": ["6", 0], "negative": ["7", 0], "latent_image": ["9", 0],
                                                   "seed": seed, "steps": 10, "cfg": 1, "sampler_name": "res_multistep", "scheduler": "simple", "denoise": denoise}},
        "11": {"class_type": "VAEDecode", "inputs": {"samples": ["10", 0], "vae": ["4", 0]}},
        "12": {"class_type": "SaveImage", "inputs": {"images": ["11", 0], "filename_prefix": "nexus_detail"}},
    }


def vram_free():
    try:
        dev = (http("GET", "/system_stats", timeout=5).get("devices") or [{}])[0]
        return int(dev.get("vram_free") or 0) + int(dev.get("torch_vram_free") or 0)
    except Exception:
        return -1


def free_and_wait(limit_s=15):
    """POST /free n'agit que quand la file de ComfyUI est vide : on attend que la mémoire soit vraiment rendue
    avant d'envoyer la recette suivante (sinon les deux modèles se retrouvent ensemble sur la carte)."""
    before = vram_free()
    try:
        http("POST", "/free", {"unload_models": True, "free_memory": True}, timeout=30)
    except Exception:
        return
    t0 = time.time()
    last = before
    while time.time() - t0 < limit_s:
        time.sleep(0.5)
        now = vram_free()
        if before >= 0 and now > before + 1024 ** 3:
            time.sleep(0.5)
            return
        if now == last and time.time() - t0 > 3:
            return  # rien à libérer (modèles déjà partis)
        last = now


def run_detail(task, client_id, ws, src, copied, out):
    """Rend ((w, h), nombre d'objets repassés, nombre trouvé)."""
    from PIL import Image, ImageFilter
    query = str(task.get("cible") or "").strip()
    if not query:
        raise EngineError("dis ce qu'il faut repasser (visages, mains, bâtiments...)")
    redraw = str(task.get("force") or "") == "refaire"
    denoise = DETAIL_FORCES.get(str(task.get("force") or "moyen"), 0.38)
    im = Image.open(src).convert("RGB")
    W, H = im.size
    emit("phase", phase="generating", message=f"Recherche : {query}...")
    outputs, _ = run_prompt(graph_detect(copied.name, query), client_id, ws, f"Recherche de « {query} »")
    files, _ = take_outputs(outputs, {})
    masks = []
    for f in sorted(files):
        try:
            m = Image.open(f).convert("L")
            if m.size != (W, H):
                m = m.resize((W, H), Image.BILINEAR)
            m = m.point(lambda v: 255 if v >= 110 else 0)
            box = m.getbbox()
            if box and (box[2] - box[0]) >= 12 and (box[3] - box[1]) >= 12:
                masks.append((m, box))
        finally:
            f.unlink(missing_ok=True)
    found = len(masks)
    if not masks:
        raise EngineError(f"rien trouvé pour « {query} » dans cette image (essaie un autre mot, en anglais)")
    masks.sort(key=lambda mb: -((mb[1][2] - mb[1][0]) * (mb[1][3] - mb[1][1])))
    masks = masks[:DETAIL_MAX]
    # Libère le chercheur avant de charger Z-Image (deux gros modèles en même temps = débordement, mesuré le 11/12).
    free_and_wait()
    desc = str(task.get("description") or "").strip()
    prompt = f"highly detailed {query}, sharp focus, fine natural details, same style and lighting" + (f". {desc}" if desc else "")
    if redraw:
        hint = REDRAW_HINTS.get(query.lower(), f"a natural, well-formed {query} with correct shape and proportions")
        prompt = f"{hint}, matching the skin tone, style and lighting of the surroundings, photo" + (f". {desc}" if desc else "")
    result = im.copy()
    done = 0
    for k, (m, (x0, y0, x1, y1)) in enumerate(masks):
        bw, bh = x1 - x0, y1 - y0
        if redraw:
            dur = redraw_one(result, m, (x0, y0, x1, y1), prompt, int(task.get("seed") or 1) + k, client_id, ws, k, len(masks))
            if dur is None:
                continue
            done += 1
            print(f"objet {k + 1} : {bw} × {bh} px, redessiné ({dur:.1f} s)", flush=True)
            continue
        mg = int(max(bw, bh) * 0.35) + 8
        cx0, cy0, cx1, cy1 = max(0, x0 - mg), max(0, y0 - mg), min(W, x1 + mg), min(H, y1 + mg)
        cw, ch = cx1 - cx0, cy1 - cy0
        if cw * ch > 1.6e6:
            print(f"objet {k + 1} : déjà grand ({cw} × {ch}), laissé tel quel", flush=True)
            continue
        f = min(4.0, (1024 * 1024 / (cw * ch)) ** 0.5)
        f = max(f, 1.0)
        ww, hh = max(256, int(round(cw * f / 16)) * 16), max(256, int(round(ch * f / 16)) * 16)
        emit("phase", phase="generating", message=f"Objet {k + 1} sur {len(masks)} : repasse en {ww} × {hh}...")
        crop = result.crop((cx0, cy0, cx1, cy1))
        tmp_in = COMFY_DIR / "input" / f"nexus-{uuid.uuid4().hex[:10]}.png"
        try:
            crop.save(tmp_in)
            g = graph_refine(tmp_in.name, ww, hh, prompt, int(task.get("seed") or 1) + k, denoise)
            outs, dur = run_prompt(g, client_id, ws, f"Objet {k + 1} sur {len(masks)}")
            fl, _ = take_outputs(outs, g)
            best, _ = biggest(fl)
            if not best:
                raise EngineError("ComfyUI n'a rendu aucune image")
            made = Image.open(best).convert("RGB").resize((cw, ch), Image.LANCZOS)
            for x in fl:
                x.unlink(missing_ok=True)
        finally:
            tmp_in.unlink(missing_ok=True)
        soft = m.crop((cx0, cy0, cx1, cy1))
        grow = max(3, int(max(bw, bh) * 0.06)) | 1
        soft = soft.filter(ImageFilter.MaxFilter(min(grow, 31))).filter(ImageFilter.GaussianBlur(max(2, int(max(bw, bh) * 0.04))))
        result.paste(Image.composite(made, crop, soft), (cx0, cy0))
        done += 1
        print(f"objet {k + 1} : {bw} × {bh} px, repassé en {ww} × {hh} ({dur:.1f} s)", flush=True)
    tmp = out.with_name(out.name + ".part")
    result.save(tmp, format="PNG")
    os.replace(tmp, out)
    return (W, H), done, found


def redraw_one(result, m, bbox, prompt, seed, client_id, ws, k, total):
    """1.17.3 : redessine un objet dans « result » (modifiée sur place) à travers son masque élargi. Rend la durée,
    ou None si l'objet est déjà trop grand pour être redessiné d'un coup."""
    from PIL import Image, ImageFilter
    W, H = result.size
    x0, y0, x1, y1 = bbox
    bw, bh = x1 - x0, y1 - y0
    # Masque élargi : la main entière plus un peu de poignet ou de bord, pour que la forme puisse vraiment changer.
    grow = max(9, int(max(bw, bh) * 0.12)) | 1
    big = m.filter(ImageFilter.MaxFilter(min(grow, 61)))
    box = zone_box(big, 0.6)
    cw, ch = box[2] - box[0], box[3] - box[1]
    if cw * ch > 2.5e6:
        print(f"objet {k + 1} : déjà grand ({cw} × {ch}), laissé tel quel", flush=True)
        return None
    crop = result.crop(box)
    cmask = big.crop(box)
    w, h = work_size(cw, ch)
    emit("phase", phase="generating", message=f"Objet {k + 1} sur {total} : redessiné en {w} × {h}...")
    src_in = COMFY_DIR / "input" / f"nexus-{uuid.uuid4().hex[:10]}.png"
    msk_in = COMFY_DIR / "input" / f"nexus-{uuid.uuid4().hex[:10]}.png"
    try:
        crop.resize((w, h), Image.LANCZOS).save(src_in)
        cmask.resize((w, h), Image.NEAREST).convert("RGB").save(msk_in)
        graph = graph_zone(src_in.name, msk_in.name, w, h, prompt, seed)
        outputs, dur = run_prompt(graph, client_id, ws, f"Objet {k + 1} sur {total}")
        files, _ = take_outputs(outputs, graph)
        best, _ = biggest(files)
        if not best:
            raise EngineError("ComfyUI n'a rendu aucune image")
        made = Image.open(best).convert("RGB").resize(crop.size, Image.LANCZOS)
        for f in files:
            f.unlink(missing_ok=True)
    finally:
        src_in.unlink(missing_ok=True)
        msk_in.unlink(missing_ok=True)
    feather = max(4, int(max(bw, bh) * 0.05))
    soft = cmask.filter(ImageFilter.GaussianBlur(feather))
    result.paste(Image.composite(made, crop, soft), box[:2])
    return dur


# ---------- Version 1.16.0 : retoucher une zone (idée 8) et agrandir le cadre (idée 9) ----------
# Z-Image Turbo (int8) + ControlNet Union 2.1 « lite » (retouche native) : une boîte autour de la zone est découpée,
# ramenée vers 1 Mpx, redessinée, puis recollée dans l'original en pleine résolution avec un bord adouci.

ZONE_PATCH = "Z-Image-Turbo-Fun-Controlnet-Union-2.1-lite-2602-8steps.safetensors"


def graph_zone(src_name, mask_name, w, h, prompt, seed):
    g = {
        "1": {"class_type": "LoadImage", "inputs": {"image": src_name}},
        "2": {"class_type": "LoadImage", "inputs": {"image": mask_name}},
        "3": {"class_type": "ImageToMask", "inputs": {"image": ["2", 0], "channel": "red"}},
        "4": {"class_type": "UNETLoader", "inputs": {"unet_name": "z_image_turbo_int8_convrot.safetensors", "weight_dtype": "default"}},
        "5": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen_3_4b.safetensors", "type": "lumina2", "device": "default"}},
        "6": {"class_type": "VAELoader", "inputs": {"vae_name": "ae.safetensors"}},
        "7": {"class_type": "ModelPatchLoader", "inputs": {"name": ZONE_PATCH}},
        "8": {"class_type": "ZImageFunControlnet", "inputs": {"model": ["4", 0], "model_patch": ["7", 0], "vae": ["6", 0], "strength": 1.0,
                                                             "inpaint_image": ["1", 0], "mask": ["3", 0]}},
        "9": {"class_type": "ModelSamplingAuraFlow", "inputs": {"model": ["8", 0], "shift": 3}},
        "10": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["5", 0], "text": prompt}},
        "11": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["10", 0]}},
        "12": {"class_type": "EmptySD3LatentImage", "inputs": {"width": w, "height": h, "batch_size": 1}},
        "13": {"class_type": "KSampler", "inputs": {"model": ["9", 0], "positive": ["10", 0], "negative": ["11", 0], "latent_image": ["12", 0],
                                                   "seed": seed, "steps": 8, "cfg": 1, "sampler_name": "res_multistep", "scheduler": "simple", "denoise": 1}},
        "14": {"class_type": "VAEDecode", "inputs": {"samples": ["13", 0], "vae": ["6", 0]}},
        "15": {"class_type": "SaveImage", "inputs": {"images": ["14", 0], "filename_prefix": "nexus_zone"}},
    }
    return g


def zone_box(mask, marge):
    """Boîte autour de la zone peinte (avec une marge de contexte), au moins 512 px de côté si l'image le permet."""
    bbox = mask.getbbox()
    if not bbox:
        raise EngineError("la zone à retoucher est vide : peins d'abord sur l'image")
    W, H = mask.size
    x0, y0, x1, y1 = bbox
    m = int(max(x1 - x0, y1 - y0) * marge) + 32
    x0, y0, x1, y1 = max(0, x0 - m), max(0, y0 - m), min(W, x1 + m), min(H, y1 + m)
    for lo, hi, size, setter in ((x0, x1, W, "x"), (y0, y1, H, "y")):
        need = min(size, 512) - (hi - lo)
        if need > 0:
            lo2 = max(0, lo - need // 2 - need % 2)
            hi2 = min(size, lo2 + (hi - lo) + need)
            lo2 = max(0, hi2 - (hi - lo) - need)
            if setter == "x":
                x0, x1 = lo2, hi2
            else:
                y0, y1 = lo2, hi2
    return x0, y0, x1, y1


def work_size(w, h, target=1024 * 1024):
    f = (target / (w * h)) ** 0.5
    return max(256, int(round(w * f / 16)) * 16), max(256, int(round(h * f / 16)) * 16)


def run_zone(task, client_id, ws, src, out):
    """Zone ou cadre : prépare l'image et le masque (PIL), dessine, recolle. Rend ((w, h), durée)."""
    from PIL import Image, ImageFilter, ImageOps
    im = Image.open(src).convert("RGB")
    mode = task["mode"]
    if mode == "cadre":
        # Agrandir le cadre : toile plus grande (bords étirés), masque = la partie nouvelle + 24 px de recouvrement.
        g, d, hh, b = (max(0, int(task.get(k) or 0)) for k in ("gauche", "droite", "haut", "bas"))
        if not (g or d or hh or b):
            raise EngineError("choisis de combien agrandir le cadre")
        W, H = im.width + g + d, im.height + hh + b
        canvas = im.resize((W, H), Image.BICUBIC).filter(ImageFilter.GaussianBlur(24))
        canvas.paste(im, (g, hh))
        mask = Image.new("L", (W, H), 255)
        ov = 24
        mask.paste(0, (g + (ov if g else 0), hh + (ov if hh else 0), g + im.width - (ov if d else 0), hh + im.height - (ov if b else 0)))
        base = canvas
        box = (0, 0, W, H)
    else:
        mask = ImageOps.grayscale(Image.open(task["masque"]))
        if mask.size != im.size:
            mask = mask.resize(im.size, Image.NEAREST)
        mask = mask.point(lambda v: 255 if v >= 128 else 0)
        if task.get("inverse"):
            # « Garder la zone, refaire le reste » : on redessine tout ce qui n'est pas peint.
            mask = ImageOps.invert(mask)
        base = im
        box = zone_box(mask, float(task.get("marge") or 0.35))
    crop = base.crop(box)
    cmask = mask.crop(box)
    w, h = work_size(crop.width, crop.height)
    src_in = COMFY_DIR / "input" / f"nexus-{uuid.uuid4().hex[:10]}.png"
    msk_in = COMFY_DIR / "input" / f"nexus-{uuid.uuid4().hex[:10]}.png"
    try:
        crop.resize((w, h), Image.LANCZOS).save(src_in)
        cmask.resize((w, h), Image.NEAREST).convert("RGB").save(msk_in)
        prompt = str(task.get("description") or "").strip()
        if not prompt:
            raise EngineError("décris ce qu'il faut dessiner (sans description, le modèle laisse une zone grise)")
        graph = graph_zone(src_in.name, msk_in.name, w, h, prompt, int(task.get("seed") or 1))
        outputs, dur = run_prompt(graph, client_id, ws, "Retouche de la zone" if mode == "zone" else "Agrandissement du cadre")
        files, _ = take_outputs(outputs, graph)
        best, _ = biggest(files)
        if not best:
            raise EngineError("ComfyUI n'a rendu aucune image")
        made = Image.open(best).convert("RGB").resize(crop.size, Image.LANCZOS)
        for f in files:
            f.unlink(missing_ok=True)
    finally:
        src_in.unlink(missing_ok=True)
        msk_in.unlink(missing_ok=True)
    # Recollage : seule la zone change ; bord adouci (flou du masque, proportionnel à la taille de la boîte).
    feather = max(4, int(min(crop.size) * 0.02))
    soft = cmask.filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.GaussianBlur(feather))
    result = base.copy()
    patch = Image.composite(made, crop, soft)
    result.paste(patch, box[:2])
    tmp = out.with_name(out.name + ".part")
    result.save(tmp, format="PNG")
    os.replace(tmp, out)
    return result.size, dur


def main(task_path):
    task = json.loads(Path(task_path).read_text(encoding="utf-8"))
    if task.get("mode") in TOOL_MODES:
        return main_tool(task)
    if task.get("mode") == "entrainement":
        return main_training(task)
    if task.get("mode") == "recettes":
        return main_batch(task)
    recipe_path = Path(task["recette"])
    graph0, meta = load_recipe(recipe_path)
    chain = meta.get("enchainement") or {}
    if task.get("mode") != "recette" and chain.get("creation") and chain.get("agrandir"):
        return main_chain(task, recipe_path, meta, chain)
    label = meta.get("titre") or recipe_path.stem
    model = meta.get("modele") or f"{recipe_path.stem} (ComfyUI)"
    own = ensure_server()
    client_id = f"nexus-{uuid.uuid4().hex[:12]}"
    try:
        ws = WS(client_id)
    except Exception:
        ws = None
    t_job = time.time()
    copied_input = None
    try:
        if task.get("mode") == "recette":
            src = Path(task["source"])
            copied_input = COMFY_DIR / "input" / f"nexus-{uuid.uuid4().hex[:10]}{src.suffix.lower() or '.png'}"
            copied_input.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, copied_input)
            graph = fill(copy.deepcopy(graph0), {"IMAGE": copied_input.name, "GRAINE": int(task.get("seed") or 1)})
            emit("image_start", index=1, total=1, prompt=label, seed=int(task.get("seed") or 1))
            outputs, dur = run_prompt(graph, client_id, ws, label)
            files, _ = take_outputs(outputs, graph)
            best, (w, h) = biggest(files)
            if not best:
                raise EngineError("La recette n'a enregistré aucune image (il faut un nœud « Save Image »).")
            out = Path(task["sortie"])
            to_rgb_png(best, out)
            for f in files:
                f.unlink(missing_ok=True)
            print(f"IMAGE enregistrée en {dur:.1f} s ({w} × {h})", flush=True)
            emit("image_done", filename=out.name, width=w, height=h, duration_s=dur, mode="recette")
        else:
            prompts = [str(p) for p in task.get("prompts") or []]
            count = max(1, int(task.get("count_per_prompt") or 1))
            seed0 = int(task.get("seed") or 1)
            width, height = int(task["width"]), int(task["height"])
            out_dir = Path(task["output_dir"])
            out_dir.mkdir(parents=True, exist_ok=True)
            reecrire = task.get("reecrire", True) is not False
            total, idx = len(prompts) * count, 0
            # Version 1.15.0 : recette « style d'une image » : l'image de référence (une de la galerie) est copiée une fois.
            ref_name = None
            if task.get("image_style"):
                src = Path(task["image_style"])
                ref_in = COMFY_DIR / "input" / f"nexus-{uuid.uuid4().hex[:10]}{src.suffix.lower() or '.png'}"
                ref_in.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(src, ref_in)
                ref_name = ref_in.name
            for p in prompts:
                for _ in range(count):
                    idx += 1
                    seed = seed0 + idx - 1
                    emit("image_start", index=idx, total=total, prompt=p, seed=seed)
                    holes = {"DESCRIPTION": p, "GRAINE": seed, "LARGEUR": width, "HAUTEUR": height}
                    if ref_name:
                        holes["IMAGE"] = ref_name
                    graph = fill(copy.deepcopy(graph0), holes)
                    rw = meta.get("reecriture") or {}
                    if not reecrire and rw.get("noeud") in graph and rw.get("encodeur") in graph:
                        graph[rw["encodeur"]]["inputs"]["text"] = p
                        graph.pop(rw["noeud"], None)
                        graph.pop(rw.get("apercu"), None)
                    if task.get("lora") or task.get("loras"):
                        apply_loras(graph, meta, task, reecrire)
                    outputs, dur = run_prompt(graph, client_id, ws, f"Image {idx}/{total}")
                    files, rewritten = take_outputs(outputs, graph)
                    best, (w, h) = biggest(files)
                    if not best:
                        raise EngineError("La recette n'a enregistré aucune image (il faut un nœud « Save Image »).")
                    out = unique_path(out_dir, seed)
                    rec = {
                        "filename": out.name, "prompt": p, "seed": seed, "width": w, "height": h,
                        "steps": int(meta.get("etapes") or task.get("steps") or 0), "duration_s": dur,
                        "created_at": datetime.now().isoformat(timespec="seconds"), "model": model, "recette": recipe_path.stem,
                    }
                    if rewritten and reecrire:
                        rec["prompt_reecrit"] = str(rewritten).strip()[:4000]
                    if task.get("lora"):
                        rec["lora"] = {"fichier": str(task["lora"]["fichier"]), "force": float(task["lora"].get("force", 1.0))}
                    if task.get("loras"):
                        rec["loras"] = [{"fichier": str(x["fichier"]), "force": float(x.get("force", 1.0))} for x in task["loras"]]
                    if task.get("style"):
                        rec["style"] = str(task["style"])
                    if task.get("comparaison"):
                        rec["nexus_comparaison"] = str(task["comparaison"])
                    if task.get("image_style_id"):
                        rec["style_image"] = str(task["image_style_id"])
                    out.with_suffix(".json").write_text(json.dumps(rec, ensure_ascii=False, indent=2), encoding="utf-8")
                    to_rgb_png(best, out)
                    for f in files:
                        f.unlink(missing_ok=True)
                    print(f"IMAGE enregistrée en {dur:.1f} s ({w} × {h})", flush=True)
                    emit("image_done", **rec)
            if ref_name:
                (COMFY_DIR / "input" / ref_name).unlink(missing_ok=True)
        emit("done", total_duration_s=round(time.time() - t_job, 1))
    except BaseException:
        if own is None:
            try:
                http("POST", "/interrupt", {"prompt_id": CURRENT_PROMPT.get("id")} if CURRENT_PROMPT.get("id") else {}, timeout=5)
            except Exception:
                pass
        raise
    finally:
        if ws:
            ws.close()
        if copied_input:
            copied_input.unlink(missing_ok=True)
        if own is not None:
            stop_server(own)
        else:
            try:
                http("POST", "/free", {"unload_models": True, "free_memory": True}, timeout=30)
            except Exception:
                pass


if __name__ == "__main__":
    if len(sys.argv) < 2:
        emit("error", message="Chemin du fichier de tâche JSON manquant.")
        sys.exit(2)
    try:
        main(sys.argv[1])
    except EngineError as exc:
        emit("error", message=str(exc))
        sys.exit(1)
    except Exception as exc:
        emit("error", message=f"{type(exc).__name__}: {exc}")
        sys.exit(1)
