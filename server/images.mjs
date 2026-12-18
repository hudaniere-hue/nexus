/**
 * Page « Images » : l'interface de NEXUS pour le générateur d'images local (Z-Image-Turbo, carte graphique de ce PC).
 *
 * Depuis la version 1.5.0 (10/12/2026), NEXUS utilise le moteur du « Studio Images Local » du projet IA locale :
 *   python -I studio-generer.py <tâche.json>
 * Un seul processus pour tout le lot : le modèle n'est chargé qu'une fois, puis chaque image suit. Le moteur
 * annonce sa progression sur la sortie standard par des lignes « @@EVENT {json} » (phase, image_start, step,
 * image_done, done, error) et écrit chaque image avec sa fiche (.json : description, graine, taille, durée).
 *
 * La galerie est le dossier des créations lui-même (PNG + fiche .json) : NEXUS et le Studio montrent les mêmes
 * images. « Supprimer » déplace dans le sous-dossier « corbeille » (rien n'est détruit).
 *
 * MIOPEN_FIND_MODE=FAST est donné au moteur : sans cela, chaque nouvelle taille d'image déclenchait une longue
 * recherche de MIOpen pendant le décodage, des délais dépassés du pilote AMD et parfois une image noire (10/12/2026).
 *
 * La carte graphique ne fait qu'un travail à la fois : un seul lot en cours, un contrôle avant de lancer
 * (autre travail Python sur la carte, dont le Studio ; modèle chargé dans Ollama ; mémoire déjà prise), et un
 * témoin « _nexus_en_cours.json » dans le dossier des créations pendant le lot, que le Studio respecte.
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { openFolder } from './bureau.mjs';
import { getDataPaths } from './config.mjs';
import { killTree as killProcessTree } from './proc.mjs';
import { assertSafeId } from './security.mjs';
import { getSettings } from './store.mjs';
import { fondCarteRunning, localTextRunning } from './gpu-lock.mjs';
import { captionImage, ensureOllamaForText, unloadLocalModels } from './local-ai.mjs';

export const IMAGE_FORMATS = {
  carre: { label: 'Carré', largeur: 1024, hauteur: 1024 },
  paysage: { label: 'Paysage', largeur: 1280, hauteur: 768 },
  portrait: { label: 'Portrait', largeur: 768, hauteur: 1280 },
  'quatre-tiers': { label: '4:3', largeur: 1152, hauteur: 896 },
  rapide: { label: 'Rapide', largeur: 768, hauteur: 768 },
};
export const MAX_PROMPTS_PER_JOB = 20; // descriptions différentes dans un même lot (séparées par « || »)
export const MAX_PER_PROMPT = 4; // images par description (limite du moteur)
export const MAX_IMAGES_PER_JOB = 40;
export const MAX_IMAGE_PROMPT_CHARS = 2000;
export const STEPS_MIN = 1;
export const STEPS_MAX = 25;
export const DIM_MIN = 256;
export const DIM_MAX = 1536;
const DEFAULT_TIMEOUT_SEC = 240; // silence du moteur au-delà duquel NEXUS l'arrête (le chargement du modèle prend environ 40 s)
const DEFAULT_BUSY_PATTERNS = ['generer.py', 'retoucher.py', 'studio-comfy.py', 'entrain', 'train', 'lora', 'finetune'];
/** Version 1.12.0 : retouches (moteur studio-retoucher.py, à côté de studio-generer.py). */
export const RETOUCHE_MODES = {
  agrandir2: { mode: 'agrandir', facteur: 2, label: 'Agrandir ×2 (fidèle)', modele: 'Real-ESRGAN ×2', estimateSec: 15 },
  agrandir4: { mode: 'agrandir', facteur: 4, label: 'Agrandir ×4 (fidèle)', modele: 'Real-ESRGAN ×4', estimateSec: 20 },
  // 1.17.3 (audit B10.3) : 4 vrais pas d'affinage (15 × 0,3) au lieu d'un seul (9 × 0,2) ; mesuré : 67 → 92 s en 2048².
  affiner: { mode: 'affiner', facteur: 2, force: 0.3, label: 'Agrandir ×2 et affiner', modele: 'Real-ESRGAN ×2 + Z-Image-Turbo fp8', estimateSec: 95 },
  modifier: { mode: 'modifier', label: 'Modifier', modele: 'Qwen-Image-Edit-2511 Q4 + Lightning', estimateSec: 90 },
  // Version 1.16.0 (idée 11) : outils ComfyUI (graphes écrits dans le pont, modèles natifs).
  detourer: { mode: 'detourer', comfy: true, label: 'Détourer', modele: 'BiRefNet (ComfyUI)', estimateSec: 25 },
  zone: { mode: 'zone', comfy: true, label: 'Retoucher une zone', modele: 'Z-Image Turbo + ControlNet Union (ComfyUI)', estimateSec: 40 },
  cadre: { mode: 'cadre', comfy: true, label: 'Agrandir le cadre', modele: 'Z-Image Turbo + ControlNet Union (ComfyUI)', estimateSec: 40 },
  composer: { mode: 'composer', comfy: true, label: 'Même composition', modele: 'Z-Image Turbo + ControlNet Union (ComfyUI)', estimateSec: 35 },
  detailler: { mode: 'detailler', comfy: true, label: 'Repasser les détails', modele: 'WeVisOne-VL 2B + Z-Image Turbo (ComfyUI)', estimateSec: 55 },
};
const MAX_TOOL_SOURCE_PIXELS = 4096 * 4096; // outils (détourer…) : jusqu'à 16 Mpx
const MAX_MASK_BYTES = 700 * 1024; // masque peint dans la page (PNG noir et blanc, 1024 px de côté au plus : quelques dizaines de Ko)
const MAX_FRAME_ADD = 2048; // agrandir le cadre : 2048 px au plus de chaque côté
/** Détailleur : cibles toutes prêtes (mot donné au chercheur WeVisOne, en anglais) ; sinon un mot libre. */
export const DETAIL_TARGETS = {
  visages: { query: 'face', titre: 'les visages' },
  mains: { query: 'hand', titre: 'les mains' },
  personnes: { query: 'person', titre: 'les personnes' },
  batiments: { query: 'building', titre: 'les bâtiments' },
  animaux: { query: 'animal', titre: 'les animaux' },
};
const DETAIL_FORCES = { leger: 'légère', moyen: 'moyenne', fort: 'forte', refaire: 'redessinée' }; // 1.17.3 : « refaire » = vraie retouche
/** Même composition : ce qui est repris de l'image (la pose demande le modèle SDPose, 1,9 Go). */
const COMPOSE_MODES = { contours: 'contours', profondeur: 'profondeur', pose: 'pose' };
const COMPOSE_STRENGTHS = { souple: 'souple', moyen: 'moyenne', strict: 'stricte' };
export const POSE_MODEL = 'sdpose_wholebody_fp16.safetensors';
const poseModelFile = (config) => (config.lorasDir ? path.join(path.dirname(config.lorasDir), 'checkpoints', POSE_MODEL) : '');
export const MAX_RETOUCHE_CHARS = 1000;
const MAX_UPSCALE_SOURCE_PIXELS = 2048 * 2048; // au-delà, ×4 donnerait une image démesurée
const MAX_REFINE_SIDE = 1536; // « affiner » : 4 à 9 tuiles ; au-delà, trop long
const DEFAULT_CARTE_GO = 16; // valeur de repli quand Windows ne dit pas la taille de la carte ; réglable : images.carteGo
const DEFAULT_GPU_BUSY_GO = 5; // mémoire déjà prise au-delà de laquelle NEXUS prévient (réglable : images.gpuBusyGo)
const LOCK_NAME = '_nexus_en_cours.json';
const MAX_LOG_LINES = 40;
/*
 * Version 1.13.0 (10/12/2026, accord de l'utilisateur) : RECETTES ComfyUI. Chaque fichier .json du dossier des recettes
 * (par défaut data\recettes ; voir recettes\LISEZ-MOI.md) est une recette enregistrée depuis ComfyUI au
 * format API, avec des trous ({{DESCRIPTION}}, {{GRAINE}}, {{LARGEUR}}, {{HAUTEUR}} pour créer ; {{IMAGE}} pour
 * agrandir) et une clé facultative « _nexus » qui la décrit. Le pont studio-comfy.py (à côté de studio-generer.py)
 * l'exécute avec le même protocole que les autres moteurs ; il démarre ComfyUI au besoin.
 */
const comfyUrl = (config) => `http://127.0.0.1:${config?.comfyPort || 8188}`;
const COMFY_BRIDGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'moteurs', 'studio-comfy.py');
/** Python de ComfyUI selon la façon dont il a été installé (dépôt + venv, version portable, ComfyUI Desktop). */
export function findComfyPython(dir, platform = process.platform) {
  if (platform === 'darwin') {
    for (const prefix of ['', '..']) for (const env of ['.venv', 'venv']) for (const command of ['python', 'python3']) {
      const file = path.resolve(dir, prefix, env, 'bin', command);
      if (fsSync.existsSync(file)) return file;
    }
  }
  return [['venv', 'Scripts'], ['.venv', 'Scripts'], ['..', 'python_embeded'], ['..', 'venv', 'Scripts'], ['..', '.venv', 'Scripts']]
    .map((p) => path.resolve(dir, ...p, 'python.exe')).find((p) => fsSync.existsSync(p)) || '';
}
let cardGo; // taille de la carte la plus grosse (registre de Windows), lue une fois
function detectCardGo() {
  if (cardGo !== undefined) return cardGo;
  cardGo = 0;
  if (process.platform !== 'win32') return cardGo;
  try {
    const r = spawnSync('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}', '/s', '/v', 'HardwareInformation.qwMemorySize'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    for (const x of String(r.stdout || '').matchAll(/REG_QWORD\s+(0x[0-9a-f]+)/gi)) cardGo = Math.max(cardGo, Math.round(Number(x[1]) / 1024 ** 3));
  } catch { /* taille inconnue : valeur de repli */ }
  return cardGo;
}
/** Fichiers de modèles que réclame chaque outil intégré (ils ne sont pas fournis : l'outil reste caché sans eux). */
const Z_FILES = ['z_image_turbo_int8_convrot.safetensors', 'qwen_3_4b.safetensors', 'ae.safetensors', 'Z-Image-Turbo-Fun-Controlnet-Union-2.1-lite-2602-8steps.safetensors'];
const TOOL_FILES = { detourer: ['birefnet.safetensors'], zone: Z_FILES, cadre: Z_FILES, composer: Z_FILES, detailler: [...Z_FILES, 'wevisone_vl_2b_int8_convrot.safetensors'] };
let modelCache = { dir: '', at: 0, names: new Set() };
function modelNames(dir) {
  if (modelCache.dir === dir && Date.now() - modelCache.at < 30000) return modelCache.names;
  const names = new Set();
  const walk = (d, depth) => {
    let list = [];
    try { list = fsSync.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of list) { if (e.isDirectory()) { if (depth < 3) walk(path.join(d, e.name), depth + 1); } else names.add(e.name.toLowerCase()); }
  };
  if (dir) walk(dir, 0);
  modelCache = { dir, at: Date.now(), names };
  return names;
}
/** Outils utilisables sur ce PC : { agrandir2: true, zone: false… }. */
function availableTools(config) {
  const out = {};
  for (const [id, k] of Object.entries(RETOUCHE_MODES)) {
    if (commandForTests) out[id] = true;
    else if (k.comfy) { const names = modelNames(config.modelesDir); out[id] = fsSync.existsSync(config.comfyScript) && TOOL_FILES[id].every((f) => names.has(f.toLowerCase())); }
    else out[id] = Boolean(config.retoucheScript && fsSync.existsSync(config.retoucheScript));
  }
  return out;
}
function assertTool(config, id) {
  if (!RETOUCHE_MODES[id] || availableTools(config)[id]) return;
  const files = TOOL_FILES[id];
  throw bad(files ? `« ${RETOUCHE_MODES[id].label} » a besoin de modèles absents de ComfyUI : ${files.filter((f) => !modelNames(config.modelesDir).has(f.toLowerCase())).join(', ')}.`
    : `« ${RETOUCHE_MODES[id].label} » n’est pas disponible sur ce PC : dépose plutôt une recette ComfyUI d’agrandissement (voir recettes/LISEZ-MOI.md).`, 400);
}
const RECIPE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/;
export const COMFY_DIM_MAX = 2048;
const COMFY_MAX_PIXELS = 4200000;
let recipesCache = null;
/* Version 1.14.0 : import d'images (galerie privée) et images de référence pour « Modifier ». */
export const MAX_IMPORT_BYTES = 40 * 1024 * 1024;
export const MAX_REFERENCES = 2;
/* Version 1.14.0 : LoRA. Le dossier models\loras de ComfyUI ; une LoRA entraînée par NEXUS a une fiche <nom>.nexus.json. */
const LORA_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,100}\.safetensors$/;
// Version 1.17.0 : entraînement sur Z-Image de base int8 (6 Go, tient entier sur la carte, sans déchargement : 2,2 s par pas
// en 512 px, mémoire partagée plate à 2,5 Go le 11/12). En 768 px, la partagée bondit à 11 Go : 512 px est la limite sûre.
export const TRAIN_MODEL = 'z_image_int8_convrot.safetensors';
export const TRAIN_MIN_IMAGES = 4;
export const TRAIN_MAX_IMAGES = 40;
// Durées mesurées le 11/12 : 2,2 s par pas en 512 px (+ ≈ 1 min de chargement).
const TRAIN_SEC_PER_STEP = 2.3;
export const TRAIN_PRESETS = {
  rapide: { titre: 'Rapide', etapes: 400, rang: 16, cote: 512, aide: 'Pour voir si ça marche.' },
  normal: { titre: 'Normal', etapes: 800, rang: 16, cote: 512, aide: 'Le bon compromis.' },
  soigne: { titre: 'Soigné', etapes: 1600, rang: 16, cote: 512, aide: 'Plus fidèle, deux fois plus long.' },
};
/** Famille d'une LoRA ou d'une recette : une LoRA ne marche qu'avec les moteurs de sa famille. */
const familyOf = (text) => (/krea/i.test(text) ? 'krea2' : /z[-_ ]?image|beyond|zit\b/i.test(text) ? 'zimage' : '');
let lorasCache = null;
const IMPORT_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'outils', 'importer-image.py');

const bad = (message, statusCode = 400, extra = {}) => Object.assign(new Error(message), { statusCode, ...extra });

/* ---------- Réglages ---------- */

/** Valide `settings.images` (chemins du générateur). Rend la version propre ou lève une erreur 400. */
export function validateImageSettings(raw) {
  if (raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw bad('Réglages du générateur d’images invalides.');
  const python = String(raw.python || '').trim();
  const script = String(raw.script || '').trim();
  const outDir = String(raw.outDir || '').trim();
  if (python && (!path.isAbsolute(python) || !/^python[\d.]*(\.exe)?$/i.test(path.basename(python)))) throw bad('Générateur d’images : « python » doit être le chemin complet de Python.');
  if (script && (!path.isAbsolute(script) || !/\.py$/i.test(script))) throw bad('Générateur d’images : « script » doit être le chemin complet d’un fichier .py.');
  if (outDir && !path.isAbsolute(outDir)) throw bad('Générateur d’images : le dossier des images doit être un chemin complet.');
  const sharedDir = String(raw.sharedDir || '').trim();
  if (sharedDir && !path.isAbsolute(sharedDir)) throw bad('Générateur d’images : le dossier partagé doit être un chemin complet.');
  if (sharedDir && outDir && path.resolve(sharedDir).toLowerCase() === path.resolve(outDir).toLowerCase()) throw bad('Générateur d’images : le dossier partagé doit être différent du dossier privé.');
  const clean = { python, script };
  const comfyPython = String(raw.comfyPython || '').trim();
  if (comfyPython && (!path.isAbsolute(comfyPython) || !/^python[\d.]*(\.exe)?$/i.test(path.basename(comfyPython)))) throw bad('Générateur d’images : « comfyPython » doit être le chemin complet de Python.');
  if (comfyPython) clean.comfyPython = path.resolve(comfyPython);
  const comfyPort = Number(raw.comfyPort);
  if (Number.isInteger(comfyPort) && comfyPort >= 1024 && comfyPort <= 65535) clean.comfyPort = comfyPort;
  const reserveGo = Number(raw.reserveGo);
  if (raw.reserveGo !== undefined && raw.reserveGo !== '' && Number.isFinite(reserveGo) && reserveGo >= 0) clean.reserveGo = Math.min(64, reserveGo);
  const comfyOptions = String(raw.comfyOptions || '').trim();
  if (comfyOptions && !/^(--(lowvram|novram|highvram|cpu|directml|force-fp16|disable-pinned-memory|disable-smart-memory|fp16-vae|fp32-vae|cpu-vae)(\s+|$))+$/.test(comfyOptions)) throw bad('Générateur d’images : « comfyOptions » n’accepte que les options de mémoire de ComfyUI (--lowvram, --novram, --cpu, --directml…).');
  if (comfyOptions) clean.comfyOptions = comfyOptions;
  if (outDir) clean.outDir = path.resolve(outDir);
  if (sharedDir) clean.sharedDir = path.resolve(sharedDir);
  const timeoutSec = Number(raw.timeoutSec);
  if (Number.isFinite(timeoutSec) && timeoutSec > 0) clean.timeoutSec = Math.max(60, Math.min(1800, Math.round(timeoutSec)));
  const gpuBusyGo = Number(raw.gpuBusyGo);
  if (Number.isFinite(gpuBusyGo) && gpuBusyGo > 0) clean.gpuBusyGo = Math.max(1, Math.min(64, gpuBusyGo));
  const carteGo = Number(raw.carteGo);
  if (Number.isFinite(carteGo) && carteGo > 0) clean.carteGo = Math.max(2, Math.min(256, carteGo));
  // Version 1.15.0 (détail 11e de la 1.14.0) : les chemins réglés à la main ne disparaissent plus quand la page enregistre.
  for (const key of ['comfyDir', 'modelesDir', 'recettesDir', 'lorasDir', 'trainModelFile']) {
    const v = String(raw[key] || '').trim();
    if (v && !path.isAbsolute(v)) throw bad(`Générateur d’images : « ${key} » doit être un chemin complet.`);
    if (v) clean[key] = path.resolve(v);
  }
  if (typeof raw.garderPret === 'boolean') clean.garderPret = raw.garderPret;
  if (typeof raw.entrainementActif === 'boolean') clean.entrainementActif = raw.entrainementActif;
  const partMax = Number(raw.partageeMaxGo);
  if (raw.partageeMaxGo !== undefined && Number.isFinite(partMax)) clean.partageeMaxGo = partMax === 0 ? 0 : Math.max(4, Math.min(30, partMax));
  const garderMin = Number(raw.garderMin);
  if (Number.isFinite(garderMin) && garderMin > 0) clean.garderMin = Math.max(1, Math.min(60, Math.round(garderMin)));
  if (Array.isArray(raw.busyPatterns)) clean.busyPatterns = raw.busyPatterns.map((x) => String(x).trim().slice(0, 60)).filter(Boolean).slice(0, 12);
  return clean;
}

let commandForTests = null;
/** Tests seulement : remplace python + script par un faux moteur (ex. node + script .mjs). */
export function setImageCommandForTests(cmd) {
  commandForTests = cmd || null;
  listCache.clear();
}

function outDirOf(settings) {
  return settings.images?.outDir || path.join(getDataPaths().dataDir, 'images');
}

/**
 * Version 1.10.2 : dossier PARTAGÉ avec les IA (Claude, Gemini), à côté du dossier privé : « partage-ia ».
 * Le dossier privé (outDir) leur est interdit ; une image n'arrive ici que si l'utilisateur l'a voulu
 * (case « Création privée » décochée, ou « Partager avec mes IA » sur une image).
 */
function sharedDirOf(settings, outDir) {
  return settings.images?.sharedDir || path.join(path.dirname(outDir), 'partage-ia');
}

/** Le générateur est-il réglé et présent ? */
export async function imageConfig() {
  const settings = await getSettings();
  const outDir = outDirOf(settings);
  const sharedDir = sharedDirOf(settings, outDir);
  if (commandForTests) return { ready: true, reason: '', outDir, sharedDir, retoucheScript: commandForTests.retoucheScript || commandForTests.script, comfyScript: commandForTests.comfyScript || commandForTests.script, recettesDir: commandForTests.recettesDir || '', ...commandForTests, timeoutSec: commandForTests.timeoutSec || 20, busyPatterns: DEFAULT_BUSY_PATTERNS, gpuBusyBytes: DEFAULT_GPU_BUSY_GO * 1024 ** 3, carteBytes: DEFAULT_CARTE_GO * 1024 ** 3, partageeMaxBytes: commandForTests.partageeMaxBytes ?? DEFAULT_SHARED_MAX_GO * 1024 ** 3, entrainementActif: commandForTests.entrainementActif !== false, garderPret: commandForTests.garderPret === true, garderMin: commandForTests.garderMin || DEFAULT_WARM_MIN };
  const script = settings.images?.script || '';
  const comfyDir = settings.images?.comfyDir || '';
  const python = settings.images?.comfyPython || (comfyDir && findComfyPython(comfyDir)) || settings.images?.python || '';
  const carteGo = settings.images?.carteGo || detectCardGo() || DEFAULT_CARTE_GO;
  const modelesDir = settings.images?.modelesDir || (comfyDir ? path.join(comfyDir, 'models') : script ? path.join(path.dirname(script), '..', 'comfyui', 'models') : '');
  let reason = '';
  if (!comfyDir && !script) reason = 'Les images ne sont pas branchées (facultatif). Il faut ComfyUI sur ce PC : demande à ton IA « branche mes images ComfyUI sur NEXUS », la marche à suivre est dans INSTALLER.md. Tout le reste de NEXUS marche sans.';
  else if (!script && !fsSync.existsSync(comfyDir)) reason = `Dossier de ComfyUI introuvable : ${comfyDir}`;
  else if (!python) reason = `Le Python de ComfyUI n’a pas été trouvé autour de ${comfyDir} : indique-le dans le réglage « images.comfyPython ».`;
  else if (!fsSync.existsSync(python)) reason = `Python introuvable : ${python}`;
  else if (script && !fsSync.existsSync(script)) reason = `Moteur du générateur introuvable : ${script}`;
  else if (script && path.basename(script).toLowerCase() === 'generer.py') reason = 'Le réglage « images » pointe encore sur l’ancien script generer.py. Depuis la version 1.5.0, NEXUS utilise le moteur du Studio : studio-generer.py (même dossier).';
  return {
    ready: !reason,
    reason,
    outDir,
    sharedDir,
    python,
    script,
    retoucheScript: script ? path.join(path.dirname(script), 'studio-retoucher.py') : '',
    zimage: Boolean(script), // moteur « Z-Image rapide » : seulement si un studio-generer.py est réglé (pas fourni)
    comfyScript: COMFY_BRIDGE,
    comfyDir: comfyDir || (modelesDir ? path.dirname(modelesDir) : ''),
    comfyPort: settings.images?.comfyPort || 8188,
    reserveGo: settings.images?.reserveGo,
    comfyOptions: settings.images?.comfyOptions || '',
    modelesDir,
    recettesDir: settings.images?.recettesDir || path.join(getDataPaths().dataDir, 'recettes'),
    lorasDir: settings.images?.lorasDir || (modelesDir ? path.join(modelesDir, 'loras') : ''),
    // 1.17.0 : un ancien réglage qui nomme Krea 2 RAW désigne le dossier ; le fichier est celui de TRAIN_MODEL.
    trainModelFile: settings.images?.trainModelFile ? (path.basename(settings.images.trainModelFile) === TRAIN_MODEL ? settings.images.trainModelFile : path.join(path.dirname(settings.images.trainModelFile), TRAIN_MODEL)) : (modelesDir ? path.join(modelesDir, 'diffusion_models', TRAIN_MODEL) : ''),
    // -I : Python isolé (ignore les variables PYTHON*) ; -X utf8 : sorties en UTF-8 quand même, sinon une
    // description avec un caractère hors de l'alphabet de Windows fait planter le moteur.
    prefixArgs: ['-I', '-X', 'utf8'],
    // ComfyUI seul : le pont surveille lui-même les blocages (15 min) ; un premier chargement peut être long sur un petit PC.
    timeoutSec: settings.images?.timeoutSec || (script ? DEFAULT_TIMEOUT_SEC : 1200),
    busyPatterns: settings.images?.busyPatterns || DEFAULT_BUSY_PATTERNS,
    // Limites à la taille du PC : carte déjà prise à un tiers ; débordement limité à un tiers de la mémoire du PC.
    gpuBusyBytes: (settings.images?.gpuBusyGo || Math.max(2.5, carteGo * 0.31)) * 1024 ** 3,
    carteBytes: carteGo * 1024 ** 3,
    partageeMaxBytes: (settings.images?.partageeMaxGo ?? Math.max(5, Math.min(30, Math.round((os.totalmem() / 1024 ** 3) * 0.34)))) * 1024 ** 3,
    entrainementActif: settings.images?.entrainementActif !== false, // 1.17.0 : réactivé (méthode sûre trouvée)
    garderPret: settings.images?.garderPret === true,
    garderMin: settings.images?.garderMin || DEFAULT_WARM_MIN,
  };
}

/* ---------- Galerie : le dossier des créations (PNG + fiche .json) ---------- */

const listCache = new Map(); // chemin du PNG → { mtimeMs, item }

function formatOf(largeur, hauteur, recette = '') {
  const exact = Object.entries(IMAGE_FORMATS).find(([, f]) => f.largeur === largeur && f.hauteur === hauteur)?.[0];
  if (exact) return exact;
  // 1.17.3 (audit E1.6) : une image d'une recette ComfyUI (≈ 2 Mpx) garde les proportions d'un format : « Reprendre »
  // le retrouve au lieu de passer en « Sur mesure » (les tailles sur mesure de Z-Image restent « libre »).
  if (!recette || !largeur || !hauteur) return 'libre';
  const r = largeur / hauteur;
  return Object.entries(IMAGE_FORMATS).find(([k, f]) => k !== 'rapide' && Math.abs(f.largeur / f.hauteur - r) < 0.03)?.[0] || 'libre';
}

async function readItem(outDir, name, stat, partagee = false) {
  const full = path.join(outDir, name);
  const cached = listCache.get(full);
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached.item;
  const id = name.slice(0, -4);
  let meta = {};
  let hasMeta = false;
  try { meta = JSON.parse(await fs.readFile(path.join(outDir, `${id}.json`), 'utf8')) || {}; hasMeta = true; } catch { /* image sans fiche : on montre ce qu'on sait */ }
  const largeur = Number(meta.width) || 1024;
  const hauteur = Number(meta.height) || 1024;
  const item = {
    id,
    fichier: name,
    prompt: String(meta.prompt || id),
    format: formatOf(largeur, hauteur, meta.recette),
    largeur,
    hauteur,
    etapes: meta.importee ? null : Number(meta.steps) || 9,
    importee: Boolean(meta.importee),
    lora: meta.lora && typeof meta.lora === 'object' ? { fichier: String(meta.lora.fichier || '').slice(0, 120), force: Number(meta.lora.force) || 1 } : null,
    loras: Array.isArray(meta.loras) ? meta.loras.slice(0, 3).filter((x) => x && x.fichier).map((x) => ({ fichier: String(x.fichier).slice(0, 120), force: Number(x.force) || 1 })) : [],
    graine: Number.isFinite(Number(meta.seed)) ? Number(meta.seed) : null,
    creeLe: meta.created_at ? new Date(meta.created_at).toISOString() : new Date(stat.mtimeMs).toISOString(),
    dureeSec: Number(meta.duration_s) || null,
    modele: String(meta.model || ''),
    recette: String(meta.recette || ''),
    promptReecrit: String(meta.prompt_reecrit || '').slice(0, 4000),
    lot: String(meta.nexus_lot || ''),
    partagee,
    // Version 1.15.0 (idée 2) : image marquée d'une étoile (« préférée »), pour l'agrandir avec d'autres en un seul lot.
    favori: meta.favori === true,
    // Version 1.18.0 : aperçu masqué (pour montrer NEXUS sans montrer l'image) : hors de la galerie, des préférées et de
    // la recherche ; seulement dans « Images masquées », sans aperçu ni description.
    masquee: meta.masquee === true,
    style: String(meta.style || '').slice(0, 120),
    styleImage: String(meta.style_image || '').slice(0, 120),
    // Version 1.15.0 : comparaison de deux moteurs (même description, même graine) : identifiant commun du lot.
    comparaison: String(meta.nexus_comparaison || ''),
    // Version 1.13.2 : change quand le fichier change ; ajouté à l'adresse de l'image, il empêche le navigateur de
    // garder 24 h une image lue pendant son écriture (vignette abîmée, 10/12).
    version: Math.round(stat.mtimeMs).toString(36) + (stat.size || 0).toString(36),
    // Version 1.12.0 : image issue d'une retouche (agrandie, affinée, modifiée) : d'où elle vient.
    retouche: meta.retouche && typeof meta.retouche === 'object' ? {
      mode: String(meta.retouche.mode || ''),
      facteur: Number(meta.retouche.facteur) || null,
      consigne: String(meta.retouche.consigne || ''),
      source: String(meta.retouche.source || ''),
      recette: String(meta.retouche.recette || ''),
      references: Array.isArray(meta.retouche.references) ? meta.retouche.references.map(String).slice(0, MAX_REFERENCES) : [],
      reglages: meta.retouche.reglages && typeof meta.retouche.reglages === 'object' ? Object.fromEntries(Object.entries(meta.retouche.reglages).slice(0, 8).map(([k, v]) => [String(k).slice(0, 20), typeof v === 'number' || typeof v === 'boolean' ? v : String(v).slice(0, k === 'description' ? 1000 : 200)])) : null,
    } : null,
    // Version 1.16.0 : PNG avec transparence (détourage) : la page met un damier derrière.
    transparent: meta.transparent === true,
  };
  // Une image encore sans fiche (en cours d'écriture) est relue la fois suivante.
  if (hasMeta) listCache.set(full, { mtimeMs: stat.mtimeMs, item });
  return item;
}

/** Les images d'un dossier, avec leur date. */
async function listDir(dir, partagee) {
  let names;
  try {
    names = await fs.readdir(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const items = [];
  for (const name of names) {
    if (!/^[a-zA-Z0-9_-]{1,80}\.png$/.test(name)) continue;
    const stat = await fs.stat(path.join(dir, name)).catch(() => null);
    if (!stat?.isFile()) continue;
    items.push({ t: stat.mtimeMs, item: await readItem(dir, name, stat, partagee) });
  }
  return items;
}

/** Toutes les images : dossier privé et dossier partagé (1.10.2), la plus récente en tête. */
async function listImages(config) {
  const items = [...await listDir(config.outDir, false), ...await listDir(config.sharedDir, true)];
  items.sort((a, b) => b.t - a.t || b.item.id.localeCompare(a.item.id));
  return items.map((x) => x.item);
}

/* ---------- Carte graphique : libre ou prise ? ---------- */

function isInside(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

let gpuProbe = defaultGpuProbe;
/** Tests seulement : remplace la lecture de l'état de la carte. */
export function setGpuProbeForTests(fn) {
  gpuProbe = fn || defaultGpuProbe;
  gpuCache = null;
}

// Version 1.15.0 : en plus, la mémoire de la carte prise par CHAQUE programme (compteurs « GPU Process Memory » de
// Windows, valables pour toute carte), et la mémoire partagée (débordement de la carte dans la mémoire du PC).
const PROBE_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  "$procs = @(Get-CimInstance Win32_Process -Filter \"Name='python.exe' OR Name='pythonw.exe'\" | ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; cmd = [string]$_.CommandLine } })",
  '$ad = @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory)',
  '$max = 0; $shared = 0; foreach ($m in $ad) { if ([double]$m.DedicatedUsage -gt $max) { $max = [double]$m.DedicatedUsage; $shared = [double]$m.SharedUsage } }',
  '$byPid = @{}; foreach ($g in @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUProcessMemory)) { if ($g.Name -match "pid_(\\d+)_") { $k = [int]$Matches[1]; $byPid[$k] = [double]$byPid[$k] + [double]$g.DedicatedUsage } }',
  '$users = @(foreach ($k in $byPid.Keys) { if ($byPid[$k] -ge 100MB) { $p = Get-Process -Id $k; [pscustomobject]@{ pid = $k; name = [string]$p.ProcessName; title = [string]$p.MainWindowTitle; bytes = $byPid[$k] } } })',
  '[pscustomobject]@{ procs = $procs; dedicated = $max; shared = $shared; users = $users } | ConvertTo-Json -Depth 4 -Compress',
].join('; ');

const asArray = (v) => (Array.isArray(v) ? v : v ? [v] : []);

function defaultGpuProbe() {
  if (process.platform !== 'win32') return Promise.resolve({ procs: [], dedicatedBytes: null, unknown: true, users: [] });
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PROBE_SCRIPT], { timeout: 12000, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      try {
        const data = JSON.parse(String(stdout || '').trim());
        resolve({
          procs: asArray(data.procs).map((p) => ({ pid: p.pid, cmd: String(p.cmd || '') })),
          dedicatedBytes: Number(data.dedicated) || null,
          sharedBytes: Number(data.shared) || 0,
          users: asArray(data.users).map((u) => ({ pid: Number(u.pid) || 0, name: String(u.name || ''), title: String(u.title || '').slice(0, 80), bytes: Number(u.bytes) || 0 })),
        });
      } catch {
        resolve({ procs: [], dedicatedBytes: null, unknown: true, users: [] });
      }
    });
  });
}

/*
 * Version 1.15.0 (idée 1 de l'utilisateur, 10/12) : qui occupe la carte. Chaque programme est rangé dans une famille ;
 * un programme inconnu qui prend plus de 1 Go est sans doute un jeu ou une appli 3D. Les conseils ne disent que ce qui
 * est sûr (fermer l'appli libère sa mémoire) ; NEXUS ne ferme jamais rien lui-même.
 */
const GPU_FAMILIES = [
  { famille: 'windows', re: /^(dwm|csrss|explorer|ShellExperienceHost|StartMenuExperienceHost|SearchHost|TextInputHost|LockApp|ApplicationFrameHost|SystemSettings|ShellHost|Widgets|WidgetService|PhoneExperienceHost|RuntimeBroker|sihost|ctfmon|WindowsTerminal|OpenConsole|Taskmgr|SnippingTool|ScreenClippingHost|msedgewebview2)$/i, label: 'Windows (affichage)' },
  { famille: 'amd', re: /^(AMDRSServ|AMDRSSrcExt|RadeonSoftware|amdow|atieclxx|cncmd|AMDRadeonSoftware)$/i, label: 'Logiciel AMD' },
  { famille: 'nexus', re: /^(python|pythonw)$/i, label: 'Calcul d’images ou d’IA (Python)' },
  { famille: 'ollama', re: /^(ollama|ollama app|ollama_llama_server|llama-server)$/i, label: 'IA locale (Ollama)' },
  { famille: 'navigateur', re: /^(chrome|msedge|firefox|brave|opera|vivaldi)$/i, label: 'Navigateur', conseil: 'fermer les onglets lourds (vidéos, jeux) libère un peu' },
  { famille: 'appli', re: /^(Discord|Riot Client|RiotClientServices|XboxPcApp|XboxApp|GamingServices|steamwebhelper|steam|EpicGamesLauncher|EADesktop|Battle\.net|Spotify|Teams|ms-teams|slack|obs64|Overwolf|Medal|GeForceExperience|Code|Cursor|Claude|ChatGPT|WhatsApp|Telegram)$/i, label: 'Appli', conseil: 'la fermer (ou couper son accélération matérielle) libère sa mémoire' },
];

const prettyName = (u) => ({ dwm: 'Windows (affichage)', explorer: 'Explorateur Windows', XboxPcApp: 'Appli Xbox', 'Riot Client': 'Riot Client', msedge: 'Edge', chrome: 'Chrome' }[u.name] || u.name);

/** Range les programmes qui occupent la carte et repère un jeu probable. */
export function classifyGpuUsers(users, { ownPids = [] } = {}) {
  const own = new Set(ownPids);
  return users.map((u) => {
    const fam = GPU_FAMILIES.find((f) => f.re.test(u.name));
    const go = Math.round((u.bytes / 1024 ** 3) * 10) / 10;
    let famille = fam?.famille || (u.bytes >= 1024 ** 3 ? 'jeu' : 'autre');
    if (famille === 'nexus' && own.has(u.pid)) famille = 'nexus-lot';
    const conseil = famille === 'jeu' ? 'un jeu ou une appli 3D : la fermer libère toute sa mémoire' : fam?.conseil || '';
    // Un jeu est montré par le titre de sa fenêtre (« Forza Horizon 6 ») ; le nom du programme seulement s'il apporte quelque chose.
    const flat = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const nom = famille === 'jeu' && u.title ? (flat(u.title).includes(flat(u.name)) || flat(u.name).includes(flat(u.title)) ? u.title : `${u.title} (${u.name})`) : prettyName(u);
    return { pid: u.pid, nom, programme: u.name, famille, go, conseil };
  }).sort((a, b) => b.go - a.go);
}

async function ollamaLoaded() {
  try {
    const res = await fetch('http://127.0.0.1:11434/api/ps', { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return [];
    const data = await res.json();
    return (data.models || []).map((m) => String(m.name || m.model || '')).filter(Boolean);
  } catch {
    return []; // Ollama absent ou arrêté : rien de chargé
  }
}

let gpuCache = null;
/**
 * État de la carte graphique : raisons de ne pas lancer maintenant (vide = libre).
 * @returns {Promise<{ reasons: string[], dedicatedBytes: number|null, unknown: boolean, at: string }>}
 */
export async function gpuStatus({ force = false } = {}) {
  if (!force && gpuCache && Date.now() - gpuCache.t < 10000) return gpuCache.value;
  const config = await imageConfig();
  const [probe, models] = await Promise.all([gpuProbe(), gpuProbe === defaultGpuProbe ? ollamaLoaded() : []]);
  const reasons = [];
  const ownPids = new Set([...(current?.pid ? [current.pid] : []), ...(warm?.child?.pid ? [warm.child.pid] : [])]);
  const patterns = config.busyPatterns.map((p) => p.toLowerCase());
  const busy = current?.pid ? [] : (probe.procs || []).filter((p) => !ownPids.has(p.pid) && patterns.some((pat) => p.cmd.toLowerCase().includes(pat)));
  if (busy.some((p) => /studio-generer\.py/i.test(p.cmd))) reasons.push('Le Studio Images Local est en train de créer une image : attends qu’il ait fini.');
  else if (busy.length) reasons.push(`Un autre travail Python utilise sans doute la carte graphique (entraînement ou autre image) : ${busy.map((p) => path.basename(p.cmd.split(/\s+/).find((w) => /\.py"?$/i.test(w)) || 'python').replace(/"/g, '')).join(', ')}.`);
  if (localTextRunning()) reasons.push('L’IA locale est en train de répondre (une demande ou une conversation) : attends sa fin, la carte ne fait qu’un travail à la fois.');
  if (fondCarteRunning()) reasons.push(`Travail de fond en cours sur la carte graphique : « ${fondCarteRunning()} ». Attends sa fin ou arrête-le (fiche du projet).`);
  if (models.length) reasons.push(`Ollama garde un modèle chargé sur la carte (${models.join(', ')}). Il se décharge seul après quelques minutes sans demande.`);
  // Version 1.15.0 : qui occupe la carte, programme par programme.
  const users = classifyGpuUsers(probe.users || [], { ownPids: [...ownPids] });
  const games = users.filter((u) => u.famille === 'jeu');
  const fmt = (go) => String(go).replace('.', ',');
  if (!current?.pid && games.length) {
    reasons.push(`${games.length > 1 ? 'Des jeux ou applis 3D occupent' : 'Un jeu ou une appli 3D occupe'} la carte : ${games.map((g) => `${g.nom} (${fmt(g.go)} Go)`).join(', ')}. Ferme-${games.length > 1 ? 'les' : 'le'} avant de créer : sinon tout sera très lent, et le jeu aussi.`);
  } else if (!current?.pid && probe.dedicatedBytes && probe.dedicatedBytes > config.gpuBusyBytes) {
    // Mémoire déjà prise : ne compte pas quand c'est notre propre lot qui tourne (pid connu = générateur lancé).
    const top = users.filter((u) => u.famille !== 'windows').slice(0, 3).map((u) => `${u.nom} ${fmt(u.go)} Go`).join(', ');
    reasons.push(`La carte graphique a déjà ${(probe.dedicatedBytes / 1024 ** 3).toFixed(1).replace('.', ',')} Go de mémoire pris${top ? ` (${top})` : ''}. Le générateur peut en demander beaucoup : il risque d’être très lent ou d’échouer.`);
  }
  // Pour l'IA locale de texte (version 1.9.0) : seulement ce qui l'empêche vraiment (image ou entraînement en cours).
  const textBlockers = busy.length ? [reasons[0]] : [];
  if (fondCarteRunning()) textBlockers.push(`Travail de fond en cours sur la carte graphique : « ${fondCarteRunning()} ». Attends sa fin ou arrête-le (fiche du projet).`);
  const totalBytes = process.platform === 'darwin' && probe.unknown ? null : config.carteBytes;
  const value = {
    reasons, textBlockers, ...(process.platform === 'darwin' && process.arch === 'arm64' ? { unifiedBytes: os.totalmem() } : {}), dedicatedBytes: probe.dedicatedBytes ?? null, sharedBytes: probe.sharedBytes || 0, totalBytes,
    libreBytes: probe.dedicatedBytes ? Math.max(0, totalBytes - probe.dedicatedBytes) : null,
    users, jeu: games.length > 0, unknown: Boolean(probe.unknown), at: new Date().toISOString(),
  };
  gpuCache = { t: Date.now(), value };
  return value;
}

/* ---------- Noms neutres (version 1.10.1) ---------- */

// Le moteur nomme l'image avec le début de sa description : la simple liste du dossier la dévoilerait.
// NEXUS renomme donc chaque image en « date_heure_s<graine> » ; la description reste dans la fiche .json, lue par la galerie.
const NEUTRAL_RE = /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_s\d+(?:_\d+)?$|^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(?:_\d+)?$/;
const pad2 = (n) => String(n).padStart(2, '0');
const stampOf = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}_${pad2(d.getHours())}-${pad2(d.getMinutes())}-${pad2(d.getSeconds())}`;

/** Le nom (sans .png) est-il déjà neutre (date, heure, graine) ? */
export function isNeutralImageName(stem) {
  return NEUTRAL_RE.test(String(stem || ''));
}

/**
 * Renomme `<dossier>/<nom>.png` (et sa fiche .json) en nom neutre. Rend le nouveau nom sans .png
 * (l'ancien si rien n'a été fait). `seed` : graine connue ; `when` : date à défaut de date dans le nom.
 */
export function anonymizeImageFile(outDir, name, { seed, when } = {}) {
  const stem = String(name).replace(/\.png$/i, '');
  if (isNeutralImageName(stem)) return stem;
  const m = stem.match(/^(\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2})(?:_|$)/);
  const stamp = m ? m[1] : stampOf(when instanceof Date && !Number.isNaN(when.getTime()) ? when : new Date());
  const seedNum = seed === null || seed === undefined || seed === '' ? NaN : Number(seed);
  const fromName = stem.match(/_s(\d+)(?:_\d+)?$/);
  const s = Number.isInteger(seedNum) && seedNum >= 0 ? seedNum : fromName ? Number(fromName[1]) : null;
  const base = s === null ? stamp : `${stamp}_s${s}`;
  const taken = (c) => fsSync.existsSync(path.join(outDir, `${c}.png`)) || fsSync.existsSync(path.join(outDir, `${c}.json`));
  let target = base;
  for (let k = 2; taken(target); k++) target = `${base}_${k}`;
  try {
    fsSync.renameSync(path.join(outDir, `${stem}.png`), path.join(outDir, `${target}.png`));
  } catch {
    return stem;
  }
  const oldMeta = path.join(outDir, `${stem}.json`);
  const newMeta = path.join(outDir, `${target}.json`);
  if (fsSync.existsSync(oldMeta)) {
    try {
      const meta = JSON.parse(fsSync.readFileSync(oldMeta, 'utf8'));
      if (meta && typeof meta === 'object' && !Array.isArray(meta)) meta.filename = `${target}.png`;
      fsSync.writeFileSync(newMeta, JSON.stringify(meta, null, 2), 'utf8');
      fsSync.rmSync(oldMeta, { force: true });
    } catch {
      try { fsSync.renameSync(oldMeta, newMeta); } catch { /* fiche laissée : l'image s'affiche sans elle */ }
    }
  }
  return target;
}

/* ---------- Lot d'images en cours ---------- */

/** @type {null | { id: string, prompt: string, prompts: string[], total: number, done: number, step: string, startedAt: string, child?: any, cancelled?: boolean, images: string[], error?: string }} */
let current = null;
let lastFinished = null;

function publicJob(job) {
  if (!job) return null;
  const { child, stderrTail, items, suite, tempFiles, before, ...rest } = job;
  return rest;
}

/** Les recettes ComfyUI du dossier des recettes (relu au plus toutes les 3 s). */
export async function listRecipes(config) {
  const dir = config.recettesDir;
  if (!dir) return [];
  if (recipesCache && recipesCache.dir === dir && Date.now() - recipesCache.at < 3000) return recipesCache.list;
  let names = [];
  try { names = (await fs.readdir(dir)).filter((n) => n.toLowerCase().endsWith('.json')).sort((a, b) => a.slice(0, -5).localeCompare(b.slice(0, -5))); } catch { names = []; }
  const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : d; };
  const list = [];
  for (const name of names) {
    const id = name.slice(0, -5);
    if (!RECIPE_ID_RE.test(id)) continue;
    let raw = '';
    let graph = null;
    try { raw = await fs.readFile(path.join(dir, name), 'utf8'); graph = JSON.parse(raw); } catch { continue; }
    if (!graph || typeof graph !== 'object' || Array.isArray(graph)) continue;
    const meta = graph._nexus && typeof graph._nexus === 'object' ? graph._nexus : {};
    const hasImage = raw.includes('{{IMAGE}}');
    const type = meta.type === 'agrandir' || (meta.type !== 'creation' && hasImage) ? 'agrandir' : 'creation';
    if (type === 'agrandir' ? !hasImage : !raw.includes('{{DESCRIPTION}}')) continue;
    list.push({
      id, type, file: path.join(dir, name),
      titre: String(meta.titre || id).slice(0, 60),
      description: String(meta.description || '').slice(0, 300),
      modele: String(meta.modele || `${id} (ComfyUI)`).slice(0, 80),
      estimationSec: num(meta.estimationSec, type === 'agrandir' ? 60 : 40, 1, 3600),
      mpx: num(meta.mpx, 1, 0.2, 4),
      etapes: Math.round(num(meta.etapes, 8, 1, 100)),
      facteur: num(meta.facteur, 2, 1, 8),
      maxPixels: num(meta.maxPixels, 2300000, 100000, 20000000),
      reecriture: Boolean(meta.reecriture && meta.reecriture.noeud),
      // Version 1.15.0 : mémoire de la carte qu'il faut pour que tout tienne (sinon : plus lent), en Go.
      memoireGo: num(meta.memoireGo, type === 'agrandir' ? 9 : 13, 1, 64),
      lora: Boolean(meta.lora && meta.lora.modele),
      famille: ['krea2', 'zimage'].includes(meta.famille) ? meta.famille : familyOf(String(meta.modele || '')),
      // Version 1.15.0 : recette de création qui suit le style d'une image de la galerie (trou {{IMAGE}}).
      styleImage: type === 'creation' && meta.styleImage === true && hasImage,
    });
  }
  recipesCache = { at: Date.now(), dir, list };
  return list;
}

/**
 * Version 1.15.0 (idée 7) : les styles officiels de Krea 2 (dépôt Comfy-Org/Krea-2), avec un nom français et la
 * phrase qui les déclenche (sans elle, le style ne prend pas : essai du 11/12, image restée photographique).
 */
export const KREA_STYLES = {
  'krea2_softwatercolor.safetensors': { titre: 'Aquarelle douce', declencheur: 'art deco watercolor style', aide: 'Aquarelle légère, lavis et contours art déco.' },
  'krea2_darkbrush.safetensors': { titre: 'Encre au pinceau', declencheur: 'monochrome ink wash style', aide: 'Lavis d’encre noire, monochrome.' },
  'krea2_dotmatrix.safetensors': { titre: 'Pointillé', declencheur: 'monochrome stippling style', aide: 'Gravure en points, monochrome.' },
  'krea2_kidsdrawing.safetensors': { titre: 'Dessin d’enfant', declencheur: 'naive expressive sketch style', aide: 'Trait naïf et spontané.' },
  'krea2_neondrip.safetensors': { titre: 'Néon abstrait', declencheur: 'textured abstract style', aide: 'Matières abstraites, couleurs vives.' },
  'krea2_rainywindow.safetensors': { titre: 'Vitre sous la pluie', declencheur: 'rainy window style', aide: 'Comme vu derrière une vitre mouillée.' },
  'krea2_retroanime.safetensors': { titre: 'Anime rétro', declencheur: 'purple retro anime style', aide: 'Dessin animé japonais années 80-90, teintes violettes.' },
  'krea2_sunsetblur.safetensors': { titre: 'Flou de mouvement', declencheur: 'ethereal motion blur style', aide: 'Lumière douce, mouvement flou, atmosphère rêveuse.' },
  'krea2_vintagetarot.safetensors': { titre: 'Carte de tarot ancienne', declencheur: 'vintage tarot style', aide: 'Illustration de carte de tarot ancienne.' },
};
/** LoRA qui ne sont pas des styles à choisir (servent à une recette précise). */
const HIDDEN_LORAS = new Set(['krea2_style_reference.safetensors']);

/** Les LoRA du dossier models\\loras de ComfyUI (relu au plus toutes les 3 s). */
export async function listLoras(config) {
  const dir = config.lorasDir;
  if (!dir) return [];
  if (lorasCache && lorasCache.dir === dir && Date.now() - lorasCache.at < 3000) return lorasCache.list;
  let names = [];
  try { names = (await fs.readdir(dir)).filter((n) => LORA_FILE_RE.test(n)); } catch { names = []; }
  const list = [];
  for (const fichier of names) {
    if (HIDDEN_LORAS.has(fichier)) continue;
    const stem = fichier.slice(0, -'.safetensors'.length);
    let meta = null;
    try { meta = JSON.parse(await fs.readFile(path.join(dir, `${stem}.nexus.json`), 'utf8')); } catch { meta = null; }
    const style = !meta ? KREA_STYLES[fichier] : null;
    list.push({
      fichier,
      titre: String(meta?.titre || style?.titre || stem).slice(0, 60),
      declencheur: String(meta?.declencheur || style?.declencheur || '').slice(0, 60),
      style: Boolean(style),
      aide: style?.aide || '',
      type: String(meta?.type || (style ? 'style' : '')),
      photos: Number(meta?.photos) || null,
      etapes: Number(meta?.etapes) || null,
      creeLe: String(meta?.created_at || ''),
      nexus: Boolean(meta),
      famille: ['krea2', 'zimage'].includes(meta?.famille) ? meta.famille : style ? 'krea2' : familyOf(String(meta?.base || fichier)),
    });
  }
  list.sort((a, b) => (Number(b.nexus) - Number(a.nexus)) || (Number(a.style) - Number(b.style)) || b.creeLe.localeCompare(a.creeLe) || a.titre.localeCompare(b.titre, 'fr'));
  lorasCache = { at: Date.now(), dir, list };
  return list;
}

function publicRecipe(rec) {
  const { file, ...rest } = rec;
  return rest;
}

/** Taille d'une création par recette : le format choisi ramené à la surface conseillée de la recette (multiple de 16). */
function comfySize(body, recipe) {
  const snap = (v) => Math.max(DIM_MIN, Math.min(COMFY_DIM_MAX, Math.round((Number(v) || 1024) / 16) * 16));
  if (body.largeur !== undefined || body.hauteur !== undefined) {
    let w = snap(body.largeur ?? 1024);
    let h = snap(body.hauteur ?? 1024);
    if (w * h > COMFY_MAX_PIXELS) {
      const f = Math.sqrt(COMFY_MAX_PIXELS / (w * h));
      w = snap(w * f - 8);
      h = snap(h * f - 8);
    }
    return { largeur: w, hauteur: h, format: 'libre' };
  }
  const key = IMAGE_FORMATS[body.format] ? body.format : 'carre';
  const p = IMAGE_FORMATS[key];
  const f = Math.sqrt(((key === 'rapide' ? 1 : recipe.mpx) * 1e6) / (p.largeur * p.hauteur));
  return { largeur: snap(p.largeur * f), hauteur: snap(p.hauteur * f), format: key };
}

/** Reconnaît une image à ses premiers octets (le reste est vérifié par l'outil d'import). */
function sniffImage(buf) {
  if (buf.length < 12) return '';
  if (buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (buf.toString('latin1', 0, 2) === 'BM') return 'bmp';
  if (buf.toString('latin1', 0, 3) === 'GIF') return 'gif';
  return '';
}

/**
 * Importe une image (PNG, JPEG, WebP…) dans la galerie PRIVÉE, avec un nom neutre et une fiche « Image importée ».
 * L'outil Python la vérifie, la redresse et retire ses métadonnées (GPS, appareil). Pas de carte graphique.
 */
export async function importImage(buffer, { note = '' } = {}) {
  const config = await imageConfig();
  if (!buffer?.length) throw bad('Fichier vide.');
  if (buffer.length > MAX_IMPORT_BYTES) throw bad(`Fichier trop lourd : ${Math.round(buffer.length / 1048576)} Mo, ${MAX_IMPORT_BYTES / 1048576} au plus.`, 413);
  if (!sniffImage(buffer)) throw bad('Ce fichier n’est pas une image reconnue : PNG, JPEG ou WebP.');
  if (!commandForTests && !config.python) throw bad('Python des images non réglé (réglages des images).', 400);
  const dir = config.outDir;
  await fs.mkdir(dir, { recursive: true });
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const base = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}_import`;
  let id = base;
  for (let k = 2; fsSync.existsSync(path.join(dir, `${id}.png`)) || fsSync.existsSync(path.join(dir, `${id}.json`)); k++) id = `${base}_${k}`;
  const tmp = path.join(os.tmpdir(), `nexus-import-${crypto.randomBytes(6).toString('hex')}`);
  await fs.writeFile(tmp, buffer);
  const script = commandForTests?.importScript || IMPORT_SCRIPT;
  try {
    const out = await new Promise((resolve) => {
      execFile(config.python, [...(config.prefixArgs || []), script, tmp, path.join(dir, `${id}.png`), cleanPrompt(note).slice(0, 300)],
        { windowsHide: true, timeout: 120000, maxBuffer: 1024 * 1024, env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } },
        (err, stdout) => resolve({ err, stdout: String(stdout || '') }));
    });
    let res = {};
    try { res = JSON.parse(out.stdout.trim().split(/\r?\n/).pop() || '{}'); } catch { res = {}; }
    if (out.err || res.error || !fsSync.existsSync(path.join(dir, `${id}.png`))) {
      await fs.rm(path.join(dir, `${id}.json`), { force: true });
      throw bad(res.error || 'L’image n’a pas pu être importée.');
    }
    return { id, largeur: res.width, hauteur: res.height };
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

/** Une description : une seule ligne, sans caractères de contrôle. */
function cleanPrompt(raw) {
  return String(raw || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** « || » sépare plusieurs descriptions d'un même lot (comme dans le Studio). */
function splitPrompts(body) {
  const raw = Array.isArray(body.prompts) ? body.prompts : String(body.prompt || '').split(/\|\|+/);
  return raw.map(cleanPrompt).filter(Boolean);
}

/** Dimension bornée et ramenée au multiple de 16 le plus proche (exigence du modèle). */
export function snapDim(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return 1024;
  return Math.max(DIM_MIN, Math.min(DIM_MAX, Math.round(Math.max(DIM_MIN, Math.min(DIM_MAX, n)) / 16) * 16));
}

/** Arrête le moteur et ses enfants (le python.exe d'un environnement virtuel lance le vrai Python en enfant). */
function killTree(child) {
  killProcessTree(child, { tree: !commandForTests });
}

/** Lance le moteur pour tout le lot et suit ses événements. */
/** Lecture des lignes d'un moteur (événements @@EVENT et journal), pour un travail. */
function workerHandlers(config, job, state) {
    const onEvent = (evt) => {
      if (job.cancelled) return;
      if (evt.type === 'phase') job.step = String(evt.message || evt.phase || job.step).replace(/\.\.\.$/, '');
      else if (evt.type === 'comfy_prompt') job.comfyPromptId = String(evt.prompt_id || '').slice(0, 80);
      else if (evt.type === 'image_start') {
        job.imageIndex = Number(evt.index) || job.done + 1;
        job.stepNow = 0;
        job.imageStartedAt = new Date().toISOString();
        job.prompt = String(evt.prompt || job.prompt);
      } else if (evt.type === 'step') {
        if (job.kind === 'retouche' && !job.items) job.imageIndex = 1;
        job.stepNow = Number(evt.step) || 0;
        job.stepTotal = Number(evt.steps) || job.stepTotal;
      } else if (evt.type === 'image_done') {
        const name = String(evt.filename || '');
        if (job.kind === 'retouche') job.images.push(finishRetouche(job, evt));
        else if (job.kind === 'entrainement') finishTraining(job, evt);
        else if (/^[a-zA-Z0-9_-]{1,80}\.png$/.test(name)) job.images.push(anonymizeImageFile(job.partage ? config.sharedDir : config.outDir, name, { seed: evt.seed }));
        job.done += 1;
        if (Number(evt.duration_s) > 0) job.lastImageSec = Number(evt.duration_s);
      } else if (evt.type === 'done') state.finished = true;
      else if (evt.type === 'error') job.error = String(evt.message || 'Erreur du moteur.').slice(0, 600);
    };
    const onLine = (line) => {
      if (!line.trim()) return;
      if (line.startsWith('@@EVENT ')) {
        try { return onEvent(JSON.parse(line.slice(8))); } catch { /* ligne abîmée : gardée dans le journal */ }
      }
      // Le moteur écrit « IMAGE <nom> en … s » : le nom reprend la description, il n'est pas gardé.
      job.logs.push(line.replace(/^IMAGE \S+/, 'IMAGE enregistrée').slice(0, 300));
      if (job.logs.length > MAX_LOG_LINES) job.logs.splice(0, job.logs.length - MAX_LOG_LINES);
    };
    return { onEvent, onLine };
}

const MEMORY_ERROR = 'La carte graphique n’avait plus assez de mémoire : ferme ce qui l’utilise (jeu, IA locale, entraînement, Studio) et réessaie.';

/** Où est ComfyUI et comment le lancer : lu par le pont studio-comfy.py. */
function comfyEnv(config) {
  const env = { ...process.env };
  if (config.comfyDir) env.NEXUS_COMFY_DIR = config.comfyDir;
  if (config.comfyPort) env.NEXUS_COMFY_PORT = String(config.comfyPort);
  if (config.python && config.comfyDir) env.NEXUS_COMFY_PYTHON = config.python;
  if (config.reserveGo !== undefined) env.NEXUS_COMFY_RESERVE = String(config.reserveGo);
  if (config.comfyOptions) env.NEXUS_COMFY_EXTRA = config.comfyOptions;
  return env;
}

function runWorker(config, job, jobFile) {
  return new Promise((resolve) => {
    const engine = job.script || config.script;
    job.comfyPort = config.comfyPort;
    const child = spawn(config.python, [...(config.prefixArgs || []), engine, jobFile], { cwd: path.dirname(engine), env: { ...comfyEnv(config), PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', MIOPEN_FIND_MODE: process.env.MIOPEN_FIND_MODE || 'FAST' }, windowsHide: true });
    job.child = child;
    job.pid = child.pid;
    let buffer = '';
    let timedOut = false;
    const state = { finished: false };
    let timer = null;
    // Chien de garde : le moteur parle à chaque étape ; un long silence veut dire qu'il est bloqué.
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => { timedOut = true; killTree(child); }, config.timeoutSec * 1000); };
    arm();
    const { onLine } = workerHandlers(config, job, state);
    child.stdout.on('data', (chunk) => {
      arm();
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop();
      lines.forEach(onLine);
    });
    child.stderr.on('data', (chunk) => { arm(); job.stderrTail = ((job.stderrTail || '') + chunk.toString('utf8')).slice(-4000); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: `Lancement impossible : ${e.message}` }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (buffer) onLine(buffer);
      job.child = null;
      job.pid = undefined;
      if (job.cancelled) return resolve({ ok: false, cancelled: true });
      if (timedOut) return resolve({ ok: false, error: `Le moteur n’a plus rien dit pendant ${config.timeoutSec} s : il a été arrêté.` });
      if (code === 0 && state.finished && !job.error) return resolve({ ok: true });
      const tail = `${job.stderrTail || ''}\n${job.logs.join('\n')}\n${job.error || ''}`;
      if (/out of memory|OutOfMemory|CUDA error|HIP out of memory/i.test(tail)) return resolve({ ok: false, error: MEMORY_ERROR });
      const lastLine = (job.stderrTail || '').trim().split('\n').filter(Boolean).pop() || job.logs[job.logs.length - 1] || '';
      resolve({ ok: false, error: job.error || `Le moteur s’est arrêté (code ${code}). ${lastLine.slice(0, 300)}` });
    });
  });
}

/* ---------- Version 1.16.0 : Z-Image gardé prêt (idée 3 ; éteint par défaut) ----------
 * Un moteur Z-Image reste lancé entre deux créations, ses modèles dans la MÉMOIRE DU PC (environ 14 Go) : la carte
 * retombe à 0,1 Go entre deux demandes. Une image seule : environ 15 s au lieu de 40. Les demandes passent par un dossier
 * d'échange (fichiers « *.demande », « stop »). Il s'arrête tout seul après garderMin minutes sans demande, quand on
 * l'éteint, et AVANT tout autre travail sur la carte (ComfyUI, retouches, entraînement), pour ne jamais cumuler. */
const DEFAULT_WARM_MIN = 10;
let warm = null; // { child, box, listener, lastUsed, minutes, buffer }
let warmWanted = null; // choix fait dans la page (null : réglage images.garderPret)
let warmMinutes = null;

function warmOn(config) { return (warmWanted ?? config.garderPret) === true; }
function warmMin(config) { return warmMinutes || config.garderMin || DEFAULT_WARM_MIN; }

function startWarm(config) {
  const box = path.join(getDataPaths().dataDir, ['images', 'travail'].join('-'), 'z-image-pret');
  fsSync.mkdirSync(box, { recursive: true });
  for (const f of fsSync.readdirSync(box)) fsSync.rmSync(path.join(box, f), { force: true });
  const minutes = warmMin(config);
  const child = spawn(config.python, [...(config.prefixArgs || []), config.script, '--serve', String(minutes), box], { cwd: path.dirname(config.script), env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', MIOPEN_FIND_MODE: process.env.MIOPEN_FIND_MODE || 'FAST' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const w = { child, box, listener: null, lastUsed: Date.now(), minutes, buffer: '', startedAt: Date.now(), ready: false };
  child.stdout.on('data', (chunk) => {
    w.buffer += chunk.toString('utf8');
    const lines = w.buffer.split(/\r?\n/);
    w.buffer = lines.pop();
    for (const line of lines) {
      if (line.includes('"warm_idle"')) { w.ready = true; w.lastUsed = Date.now(); }
      w.listener?.line(line);
    }
  });
  child.stderr.on('data', (chunk) => w.listener?.stderr(chunk));
  const gone = (code) => { if (warm === w) warm = null; w.listener?.close(code); };
  child.on('error', () => gone(-1));
  child.on('close', gone);
  warm = w;
  return w;
}

/** Arrête le moteur gardé prêt (fichier « stop », puis arrêt forcé au bout de 5 s). */
let warmStopping = null; // 1.17.1 (audit Gemini B8) : arrêt en cours, attendu par tout lancement suivant
export async function stopWarm() {
  const w = warm;
  if (!w) return warmStopping || undefined;
  warm = null;
  warmStopping = stopWarmProcess(w).finally(() => { warmStopping = null; });
  return warmStopping;
}
async function stopWarmProcess(w) {
  await fs.writeFile(path.join(w.box, 'stop'), '').catch(() => {});
  const closed = new Promise((r) => { if (w.child.exitCode !== null) r(); else w.child.once('close', r); });
  const t = setTimeout(() => killTree(w.child), 5000);
  await closed;
  clearTimeout(t);
}
// 1.17.1 (audit Gemini B8) : à l'arrêt de NEXUS, tuer les ARBRES de processus (le python.exe du venv lance un second
// python : child.kill seul laissait l'enfant, et ses Go de mémoire, en orphelin), moteur gardé prêt ET travail en cours.
process.once('exit', () => {
  for (const c of [warm?.child, current?.child]) {
    if (!c?.pid || c.exitCode !== null) continue;
    try {
      if (process.platform === 'win32' && !commandForTests) spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F'], { windowsHide: true, timeout: 4000 });
      else c.kill();
    } catch { /* rien */ }
  }
});

function runWarm(config, job, jobFile) {
  return new Promise((resolve) => {
    const w = warm || startWarm(config);
    job.child = w.child;
    job.pid = w.child.pid;
    job.pret = true;
    const state = { finished: false };
    const { onLine } = workerHandlers(config, job, state);
    let timer = null;
    let timedOut = false;
    let ended = false;
    const end = (res) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      w.listener = null;
      w.lastUsed = Date.now();
      job.child = null;
      job.pid = undefined;
      resolve(res);
    };
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => { timedOut = true; killTree(w.child); }, config.timeoutSec * 1000); };
    arm();
    w.listener = {
      line(line) {
        arm();
        onLine(line);
        if (!line.startsWith('@@EVENT ')) return;
        let type = '';
        try { type = JSON.parse(line.slice(8)).type; } catch { return; }
        if (type === 'done') end(job.error ? { ok: false, error: job.error } : { ok: true });
        else if (type === 'error') end({ ok: false, error: /out of memory|HIP out of memory/i.test(job.error) ? MEMORY_ERROR : job.error });
      },
      stderr(chunk) { arm(); job.stderrTail = ((job.stderrTail || '') + chunk.toString('utf8')).slice(-4000); },
      close(code) {
        if (job.cancelled) return end({ ok: false, cancelled: true });
        if (timedOut) return end({ ok: false, error: `Le moteur n’a plus rien dit pendant ${config.timeoutSec} s : il a été arrêté.` });
        const tail = `${job.stderrTail || ''}\n${job.error || ''}`;
        if (/out of memory|OutOfMemory|HIP out of memory/i.test(tail)) return end({ ok: false, error: MEMORY_ERROR });
        end({ ok: false, error: job.error || `Le moteur gardé prêt s’est arrêté (code ${code}).` });
      },
    };
    const ask = path.join(w.box, `${job.id}.demande`);
    fs.writeFile(`${ask}.tmp`, jobFile, 'utf8').then(() => fs.rename(`${ask}.tmp`, ask)).catch((err) => { killTree(w.child); end({ ok: false, error: `Moteur gardé prêt injoignable : ${err.message}` }); });
  });
}

/** Allume ou éteint « garder Z-Image prêt » (choix de la page, jusqu'au prochain redémarrage de NEXUS). */
export async function setWarm(body = {}) {
  const config = await imageConfig();
  if (typeof body.actif !== 'boolean') throw bad('Dis s’il faut garder Z-Image prêt (actif : vrai ou faux).');
  const m = Number(body.minutes);
  if (body.minutes !== undefined && !(Number.isFinite(m) && m >= 1 && m <= 60)) throw bad('Durée : de 1 à 60 minutes.');
  warmWanted = body.actif;
  if (body.minutes !== undefined) warmMinutes = Math.round(m);
  if (!body.actif || body.liberer === true || (warm && warm.minutes !== warmMin(config) && !warm.listener)) { if (!current) await stopWarm(); }
  return warmState(config);
}

function warmState(config) {
  const min = warmMin(config);
  const idle = warm && !warm.listener;
  return {
    actif: warmOn(config), minutes: min, charge: Boolean(warm), pret: Boolean(warm?.ready), occupe: Boolean(warm?.listener),
    libreDansSec: idle && warm.ready ? Math.max(0, Math.round(min * 60 - (Date.now() - warm.lastUsed) / 1000)) : null,
  };
}

/** Pour les tests : attendre que le moteur gardé prêt soit parti. */
export function warmPidForTests() { return warm?.child?.pid || null; }

/**
 * Démarre un lot d'images. Rend tout de suite ; la progression se lit avec `imagesState()`.
 * @param {{ prompt?: string, prompts?: string[], format?: string, largeur?: number, hauteur?: number, nombre?: number, graine?: number, etapes?: number, force?: boolean }} body
 */
export async function startImageJob(body) {
  const config = await imageConfig();
  if (!config.ready) throw bad(config.reason, 400);
  if (current) throw bad('Une création d’images est déjà en cours : la carte graphique ne fait qu’un travail à la fois. Attends la fin ou arrête-la.', 409);
  // L'IA locale de texte répond : refus même avec « Lancer quand même » (les deux ne tiennent pas dans la carte).
  if (localTextRunning()) throw bad('L’IA locale est en train de répondre : attends sa fin, puis relance l’image (la carte ne fait qu’un travail à la fois).', 409, { code: 'gpu-busy', reasons: ['IA locale en cours'] });
  // Version 1.11.0 : un travail de fond « carte » (entraînement…) : refus net, même avec « Lancer quand même ».
  if (fondCarteRunning()) throw bad(`Un travail de fond occupe la carte graphique (« ${fondCarteRunning()} ») : attends sa fin ou arrête-le dans la fiche du projet.`, 409, { code: 'gpu-busy', reasons: [`Travail de fond : ${fondCarteRunning()}`] });
  const prompts = splitPrompts(body);
  if (!prompts.length) throw bad('Décris l’image à créer.');
  if (prompts.length > MAX_PROMPTS_PER_JOB) throw bad(`Trop de descriptions dans ce lot : ${prompts.length}, ${MAX_PROMPTS_PER_JOB} au plus.`);
  const tooLong = prompts.find((p) => p.length > MAX_IMAGE_PROMPT_CHARS);
  if (tooLong) throw bad(`Description trop longue : ${tooLong.length} caractères, ${MAX_IMAGE_PROMPT_CHARS} au plus.`);
  // Version 1.13.0 : « moteur » = zimage (par défaut) ou « recette:<id> » (recette ComfyUI de création).
  const sansZ = !commandForTests && !config.zimage;
  const moteur = String(body.moteur || (sansZ ? `recette:${(await listRecipes(config)).find((x) => x.type === 'creation')?.id || ''}` : 'zimage'));
  if (sansZ && (moteur === 'recette:' || moteur === 'zimage' || body.comparer === 'zimage')) throw bad('Choisis une recette ComfyUI : le moteur rapide intégré n’est pas installé sur ce PC. Voir recettes/LISEZ-MOI.md.');
  let recipe = null;
  if (moteur !== 'zimage') {
    const m = moteur.match(/^recette:(.+)$/);
    recipe = m ? (await listRecipes(config)).find((x) => x.id === m[1] && x.type === 'creation') || null : null;
    if (!recipe) throw bad('Moteur inconnu : Z-Image, ou une recette ComfyUI de création du dossier des recettes.');
    if (!commandForTests && !fsSync.existsSync(config.comfyScript)) throw bad(`Pont ComfyUI introuvable : ${config.comfyScript}`, 400);
  }
  // Version 1.14.0 : une LoRA (dossier models\\loras), sur une recette qui le permet ; force de 0 à 1,5.
  let lora = null;
  const wanted = [...(Array.isArray(body.loras) ? body.loras : []), ...(body.lora ? [body.lora] : [])].filter((x) => x && x.fichier);
  if (wanted.length > 3) throw bad('Trois LoRA au plus à la fois (par exemple un style et une LoRA à toi).');
  const loras = [];
  for (const w of wanted) {
    if (!recipe || !recipe.lora) throw bad('Un style ou une LoRA se branche sur une recette ComfyUI qui le permet (Krea 2, Z-Image réaliste), pas sur le Z-Image rapide du Studio.');
    const found = (await listLoras(config)).find((x) => x.fichier === String(w.fichier));
    if (!found) throw bad('LoRA introuvable (dossier models\\loras de ComfyUI).', 404);
    if (recipe.famille && found.famille && recipe.famille !== found.famille) throw bad(`La LoRA « ${found.titre} » a été faite pour ${found.famille === 'krea2' ? 'Krea 2' : 'Z-Image'} : elle ne marche pas avec « ${recipe.titre} ».`, 400, { code: 'lora-famille' });
    if (loras.some((x) => x.fichier === found.fichier)) continue;
    const f = Number(w.force);
    loras.push({ fichier: found.fichier, titre: found.titre, style: found.style, famille: found.famille, force: Number.isFinite(f) ? Math.max(0, Math.min(1.5, Math.round(f * 100) / 100)) : 1, declencheur: found.declencheur });
  }
  if (loras.length) lora = loras[0];
  // Version 1.15.0 : « le style d'une de mes images » : l'image de la galerie qui donne le style.
  let styleRef = null;
  if (recipe && recipe.styleImage) {
    if (!body.styleImage) throw bad('Choisis l’image dont il faut suivre le style.');
    const found = await findImage(String(body.styleImage)).catch(() => null);
    if (!found) throw bad('Image de style introuvable dans la galerie.', 404);
    styleRef = { id: found.item.id, file: found.file };
  }
  const custom = body.largeur !== undefined || body.hauteur !== undefined;
  const preset = IMAGE_FORMATS[body.format] || IMAGE_FORMATS.carre;
  const sized = recipe ? comfySize(body, recipe) : null;
  const largeur = sized ? sized.largeur : custom ? snapDim(body.largeur ?? preset.largeur) : preset.largeur;
  const hauteur = sized ? sized.hauteur : custom ? snapDim(body.hauteur ?? preset.hauteur) : preset.hauteur;
  const format = sized ? sized.format : formatOf(largeur, hauteur);
  const nombre = Math.max(1, Math.min(MAX_PER_PROMPT, Math.round(Number(body.nombre) || 1)));
  const total = prompts.length * nombre;
  if (total > MAX_IMAGES_PER_JOB) throw bad(`Trop d’images dans ce lot : ${total}, ${MAX_IMAGES_PER_JOB} au plus.`);
  const steps = Math.round(Number(body.etapes));
  const etapes = recipe ? recipe.etapes : Number.isFinite(steps) && steps > 0 ? Math.max(STEPS_MIN, Math.min(STEPS_MAX, steps)) : 9;
  const asked = body.graine === '' || body.graine === null || body.graine === undefined ? NaN : Number(body.graine);
  const graine = Number.isInteger(asked) && asked >= 0 && asked <= 2147483000 ? asked : crypto.randomInt(1, 2000000000);
  // Version 1.15.0 (idée 6) : comparer deux moteurs : même description, même graine, même format ; le second part tout
  // seul quand le premier a fini (la carte ne fait qu'un travail à la fois). Les images portent le même repère.
  let suite = null;
  const comparaisonId = String(body.comparaisonId || '').match(/^cmp-[a-z0-9-]{4,40}$/) ? String(body.comparaisonId) : '';
  if (body.comparer) {
    const other = String(body.comparer);
    if (other === moteur) throw bad('Pour comparer, choisis un autre moteur que celui du dessin.');
    let otherRecipe = null;
    if (other !== 'zimage') {
      otherRecipe = (await listRecipes(config)).find((x) => `recette:${x.id}` === other && x.type === 'creation' && !x.styleImage) || null;
      if (!otherRecipe) throw bad('Moteur de comparaison inconnu.');
    }
    if (total > 4) throw bad('Comparaison : 4 images au plus (chaque moteur les refait toutes).');
    suite = {
      prompts, format: body.format, largeur: body.largeur, hauteur: body.hauteur, nombre, etapes: body.etapes, prive: body.prive, reecrire: body.reecrire,
      moteur: other, graine, comparaisonId: `cmp-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`, comparaisonEtape: 2,
      // 1.17.1 (audit Gemini B10.1) : seulement les LoRA de la famille du 2e moteur (sinon la 2e image échouait).
      ...(otherRecipe?.lora ? { loras: loras.filter((x) => !otherRecipe.famille || !x.famille || x.famille === otherRecipe.famille).map((x) => ({ fichier: x.fichier, force: x.force })) } : {}),
    };
  }

  // Réservation tout de suite (deux demandes en même temps : une seule passe), puis contrôle de la carte.
  // Version 1.10.2 : privé sauf demande contraire (`prive: false` = dossier partagé avec les IA).
  const partage = body.prive === false;
  const targetDir = partage ? config.sharedDir : config.outDir;
  const job = { id: `lot-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, partage, prompt: prompts[0], prompts, format, largeur, hauteur, etapes, graine, nombre, total, done: 0, imageIndex: 0, stepNow: 0, stepTotal: etapes, step: 'vérification de la carte graphique', startedAt: new Date().toISOString(), images: [], logs: [], error: '' };
  if (recipe) Object.assign(job, { script: config.comfyScript, comfy: true, moteur: recipe.id, modele: recipe.modele, estimateSec: recipe.estimationSec, reecrire: body.reecrire !== false });
  if (lora) job.lora = { fichier: lora.fichier, titre: loras.map((x) => x.titre).join(' + '), force: lora.force };
  if (styleRef) job.styleImage = styleRef.id;
  if (suite) Object.assign(job, { suite, comparaison: { id: suite.comparaisonId, etape: 1, autre: suite.moteur } });
  else if (comparaisonId) job.comparaison = { id: comparaisonId, etape: Number(body.comparaisonEtape) === 2 ? 2 : 1 };
  assertGpuNotHeld(); // 1.17.1 (audit B4) : revérifié juste avant de prendre la carte (deux demandes rapprochées)
  current = job;
  const workDir = path.join(getDataPaths().dataDir, 'images-travail');
  const jobFile = path.join(workDir, `${job.id}.json`);
  const lockFile = path.join(config.outDir, LOCK_NAME);
  try {
    if (body.force !== true) {
      const gpu = await gpuStatus({ force: true });
      if (gpu.reasons.length) throw bad(`La carte graphique semble prise. ${gpu.reasons.join(' ')}`, 409, { code: 'gpu-busy', reasons: gpu.reasons });
    }
    await fs.mkdir(config.outDir, { recursive: true });
    await fs.mkdir(targetDir, { recursive: true });
    await fs.mkdir(workDir, { recursive: true });
    await fs.writeFile(jobFile, JSON.stringify({ job_id: job.id, prompts, count_per_prompt: nombre, seed: graine, width: largeur, height: hauteur, steps: etapes, output_dir: targetDir, ...(recipe ? { recette: recipe.file, reecrire: body.reecrire !== false } : {}), ...(loras.length ? { loras: loras.map((x) => ({ fichier: x.fichier, force: x.force, declencheur: x.declencheur })), lora: { fichier: lora.fichier, force: lora.force, declencheur: lora.declencheur }, style: loras.filter((x) => x.style).map((x) => x.titre).join(', ') } : {}), ...(styleRef ? { image_style: styleRef.file, image_style_id: styleRef.id } : {}) }, null, 2), 'utf8');
    await fs.writeFile(lockFile, JSON.stringify({ par: 'NEXUS', lot: job.id, total, depuis: job.startedAt, pid: process.pid }), 'utf8');
  } catch (err) {
    current = null;
    throw err;
  }
  lastFinished = null;
  job.step = 'démarrage du moteur (chargement du modèle)';
  launchJob(config, job, jobFile, lockFile);
  return publicJob(job);
}

/* ---------- Version 1.16.0 : garde-fou de mémoire (plantage du PC le 11/12 à 2 h 12) ----------
 * Pendant un entraînement de LoRA, la carte (16 Go) était pleine et Windows avait ajouté près de 16 Go de mémoire
 * partagée (la mémoire du PC) : écran bleu 0x0A. Les travaux réussis montaient jusqu'à 10 Go de partagée. Pendant
 * chaque travail, NEXUS lit donc cette mémoire chaque seconde et ARRÊTE le travail (moteur et ComfyUI) au-delà de la
 * limite (11 Go par défaut, réglage images.partageeMaxGo, de 4 à 30 ; 0 = sans garde-fou). */
const DEFAULT_SHARED_MAX_GO = 11;
let sharedSampler = null; // tests : fonction qui rend la mémoire partagée en octets
export function setSharedMemorySamplerForTests(fn) { sharedSampler = fn; }

function startMemoryGuard(config, job) {
  const limit = config.partageeMaxBytes;
  if (!limit) return () => {};
  let blind = 0;
  const check = (bytes) => {
    if (!Number.isFinite(bytes) || bytes < 0) {
      // 1.17.1 (audit B3) : compteur de Windows illisible : le dire au lieu de laisser tourner sans protection muette.
      if (++blind === 8 && current === job) job.logs.push('ATTENTION : le garde-fou ne lit plus la mémoire partagée (compteur de Windows illisible) : surveille la carte.');
      return;
    }
    blind = 0;
    job.partageeMaxGo = Math.max(job.partageeMaxGo || 0, Math.round((bytes / 1024 ** 3) * 10) / 10);
    if (bytes < limit || job.stopReason || current !== job) return;
    const go = (bytes / 1024 ** 3).toFixed(1).replace('.', ',');
    job.stopReason = `Arrêté pour protéger le PC : la carte graphique débordait de ${go} Go sur la mémoire du PC (limite ${Math.round(limit / 1024 ** 3)} Go). Ce travail est trop lourd tel quel : essaie plus petit (format, nombre d’images, réglage « Rapide »), ou ferme ce qui occupe la carte.`;
    job.step = 'arrêt de protection';
    killTree(job.child);
    // 1.17.1 (audit B1) : un ComfyUI ouvert à la main (pas enfant du pont) survivrait au pont : on l'arrête et on le vide.
    if (job.comfy && !commandForTests) {
      const post = (route, body) => fetch(`${comfyUrl(config)}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(3000) }).catch(() => {});
      post('/interrupt', job.comfyPromptId ? { prompt_id: job.comfyPromptId } : {});
      if (job.comfyPromptId) post('/queue', { delete: [job.comfyPromptId] });
      setTimeout(() => post('/free', { unload_models: true, free_memory: true }), 500);
    }
  };
  if (sharedSampler) {
    const t = setInterval(async () => check(await sharedSampler()), 30);
    return () => clearInterval(t);
  }
  if (commandForTests || process.platform !== 'win32') return () => {};
  const script = "while ($true) { try { $s = (Get-Counter '\\GPU Adapter Memory(*)\\Shared Usage' -ErrorAction Stop).CounterSamples | Measure-Object -Property CookedValue -Maximum; [Console]::Out.WriteLine([int64]$s.Maximum) } catch { try { $c = (Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory -ErrorAction Stop | Measure-Object -Property SharedUsage -Maximum).Maximum; [Console]::Out.WriteLine([int64]$c) } catch { [Console]::Out.WriteLine(-1) } }; Start-Sleep -Milliseconds 700 }";
  const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  let buf = '';
  ps.stdout.on('data', (d) => {
    buf += d.toString();
    const lines = buf.split(/\r?\n/);
    buf = lines.pop();
    for (const l of lines) check(Number(l.trim()));
  });
  ps.on('error', () => {});
  return () => { try { ps.kill(); } catch { /* déjà fini */ } };
}

/** Lance le moteur et range le lot à la fin (création ou retouche). */
function launchJob(config, job, jobFile, lockFile) {
  const stopGuard = startMemoryGuard(config, job);
  // Z-Image gardé prêt : seulement pour une création Z-Image ; tout autre travail l'arrête d'abord (jamais deux sur la carte).
  const useWarm = !job.kind && !job.script && warmOn(config);
  // 1.17.3 : étape préalable éventuelle (légendes automatiques d'un entraînement), sous le garde-fou et le verrou de la carte.
  const pre = job.before ? Promise.resolve().then(() => job.before()) : Promise.resolve();
  const run = pre.then(() => (job.cancelled ? { ok: false, cancelled: true } : useWarm ? (warmStopping || Promise.resolve()).then(() => runWarm(config, job, jobFile)) : stopWarm().then(() => runWorker(config, job, jobFile))));
  run.then((res) => {
    if (!res.ok && !res.cancelled) job.error = res.error;
  }).catch((err) => { job.error = err.message; }).finally(async () => {
    stopGuard();
    if (useWarm && !warmOn(config)) await stopWarm();
    if (job.stopReason) job.error = job.stopReason;
    job.finishedAt = new Date().toISOString();
    job.step = job.cancelled ? 'arrêté' : job.error ? 'erreur' : 'terminé';
    await fs.rm(lockFile, { force: true }).catch(() => {});
    await fs.rm(jobFile, { force: true }).catch(() => {});
    for (const f of job.tempFiles || []) await fs.rm(f, { force: true }).catch(() => {});
    // Version 1.15.0 : comparaison : les images reçoivent le repère commun, puis le second moteur part.
    if (job.comparaison) await tagComparison(job).catch(() => {});
    lastFinished = publicJob(job);
    if (current === job) current = null;
    gpuCache = null;
    if (job.suite && !job.cancelled && !job.error) {
      try {
        await startImageJob({ ...job.suite, force: true });
      } catch (err) {
        if (lastFinished) lastFinished.error = `Comparaison : le second moteur n’a pas pu partir (${err.message}).`;
      }
    }
  });
}

/** Note le repère de comparaison dans la fiche de chaque image du lot. */
async function tagComparison(job) {
  const id = job.comparaison.id;
  for (const stem of job.images) {
    const found = await findImage(String(stem)).catch(() => null);
    if (!found) continue;
    const sidecar = path.join(found.dir, `${found.item.id}.json`);
    let meta = {};
    try { meta = JSON.parse(await fs.readFile(sidecar, 'utf8')) || {}; } catch { continue; }
    meta.nexus_comparaison = id;
    await fs.writeFile(`${sidecar}.part`, JSON.stringify(meta, null, 2), 'utf8');
    await fs.rename(`${sidecar}.part`, sidecar);
    listCache.delete(found.file);
  }
}

/* ---------- Retouches (version 1.12.0, accord de l'utilisateur du 10/12/2026) ---------- */

/** Ce qui empêche un travail sur la carte de partir maintenant (refus net, même avec « Lancer quand même »). */
function assertGpuNotHeld() {
  if (current) throw bad('Une création ou une retouche est déjà en cours : la carte graphique ne fait qu’un travail à la fois. Attends la fin ou arrête-la.', 409);
  if (localTextRunning()) throw bad('L’IA locale est en train de répondre : attends sa fin, puis relance (la carte ne fait qu’un travail à la fois).', 409, { code: 'gpu-busy', reasons: ['IA locale en cours'] });
  if (fondCarteRunning()) throw bad(`Un travail de fond occupe la carte graphique (« ${fondCarteRunning()} ») : attends sa fin ou arrête-le dans la fiche du projet.`, 409, { code: 'gpu-busy', reasons: [`Travail de fond : ${fondCarteRunning()}`] });
}

/** LoRA entraînée : sa fiche <nom>.nexus.json à côté d'elle (titre, mot déclencheur ; rien des photos). */
function finishTraining(job, evt) {
  const stem = job.lora.fichier.slice(0, -'.safetensors'.length);
  const meta = {
    titre: job.lora.titre, declencheur: job.lora.declencheur, type: job.lora.type, photos: job.lora.photos, etapes: job.lora.etapes,
    reglage: job.lora.reglage, base: 'Z-Image de base int8', famille: 'zimage', duree_s: Number(evt.duration_s) || null, created_at: new Date().toISOString().slice(0, 19),
  };
  try { fsSync.writeFileSync(path.join(job.lorasDir, `${stem}.nexus.json`), JSON.stringify(meta, null, 2), 'utf8'); } catch { /* la LoRA reste utilisable */ }
  job.loraFaite = job.lora.fichier;
  lorasCache = null;
}

/** Image retouchée enregistrée : sa fiche (description de l'originale, d'où elle vient), à côté d'elle. */
function finishRetouche(job, evt) {
  if (job.items) {
    // Lot d'agrandissement (1.15.0) : l'élément est retrouvé par son fichier de sortie, sinon par son rang.
    const it = job.items.find((x) => `${x.outName}.png` === String(evt.filename || '')) || job.items[(Number(evt.index) || job.done + 1) - 1];
    if (!it) return '';
    Object.assign(job, { outDir: it.dir, outName: it.outName, source: it.source, graine: it.graine });
  }
  const meta = {
    filename: `${job.outName}.png`,
    prompt: job.source.prompt,
    seed: job.graine,
    width: Number(evt.width) || null,
    height: Number(evt.height) || null,
    steps: job.source.etapes,
    duration_s: Number(evt.duration_s) || null,
    vram_gb: Number(evt.vram_gb) || null,
    created_at: new Date().toISOString().slice(0, 19),
    model: job.modele,
    retouche: { mode: job.mode, facteur: job.facteur || null, consigne: job.consigne || '', source: job.source.id, ...(job.recetteId ? { recette: job.recetteId } : {}), ...(job.references?.length ? { references: job.references } : {}), ...(job.outil && Object.keys(job.outil).length ? { reglages: job.outil } : {}) },
    ...(job.mode === 'detourer' && (job.outil?.fond || 'transparent') === 'transparent' ? { transparent: true } : {}),
    ...(evt.garde !== undefined && evt.garde !== null ? { garde: Number(evt.garde) } : {}),
    // 1.18.0 : la retouche d'une image masquée est masquée aussi (elle ne surgit pas dans la galerie).
    ...(job.source.masquee ? { masquee: true } : {}),
  };
  if (job.mode === 'composer' && job.outil?.description) {
    // Nouvelle image : sa description est la nouvelle (Reprendre, Copier la description), pas celle de l'image d'origine.
    meta.prompt = job.outil.description;
    const { description, ...shown } = meta.retouche.reglages || {};
    meta.retouche.reglages = shown;
  }
  if (job.mode === 'detailler' && Number.isFinite(Number(evt.objets))) {
    const { description, ...shown } = meta.retouche.reglages || {};
    meta.retouche.reglages = { ...shown, objets: Number(evt.objets) };
  }
  try {
    fsSync.writeFileSync(path.join(job.outDir, `${job.outName}.json`), JSON.stringify(meta, null, 2), 'utf8');
  } catch { /* l'image s'affiche quand même, sans sa fiche */ }
  return job.outName;
}

/**
 * Agrandir, agrandir et affiner, ou modifier une image de la galerie. L'originale n'est jamais touchée : le résultat
 * est une nouvelle image, dans le même dossier (privé ou partagé), avec un nom neutre.
 * @param {string} id
 * @param {{ type: 'agrandir2'|'agrandir4'|'affiner'|'modifier', consigne?: string, force?: boolean }} body
 */
export async function startRetouche(id, body = {}) {
  const config = await imageConfig();
  if (!config.ready) throw bad(config.reason, 400);
  let kind = RETOUCHE_MODES[body.type];
  assertTool(config, String(body.type || ''));
  const rm = String(body.type || '').match(/^recette:(.+)$/);
  if (rm) {
    const rec = (await listRecipes(config)).find((x) => x.id === rm[1] && x.type === 'agrandir');
    if (!rec) throw bad('Recette d’agrandissement inconnue (dossier des recettes ComfyUI).');
    if (!commandForTests && !fsSync.existsSync(config.comfyScript)) throw bad(`Pont ComfyUI introuvable : ${config.comfyScript}`, 400);
    kind = { mode: 'agrandir', facteur: rec.facteur, label: rec.titre, modele: rec.modele, estimateSec: rec.estimationSec, recette: rec };
  } else if (kind?.comfy) {
    if (!commandForTests && !fsSync.existsSync(config.comfyScript)) throw bad(`Pont ComfyUI introuvable : ${config.comfyScript}`, 400);
  } else if (!commandForTests && !fsSync.existsSync(config.retoucheScript)) throw bad(`Moteur de retouche introuvable : ${config.retoucheScript}`, 400);
  if (!kind) throw bad('Retouche inconnue : agrandir2, agrandir4, affiner, modifier, detourer, zone, cadre, detailler, composer ou une recette d’agrandissement.');
  assertGpuNotHeld();
  const found0 = await findImage(id);
  const { item, file } = found0;
  let { dir } = found0;
  if (kind.comfy && item.largeur * item.hauteur > MAX_TOOL_SOURCE_PIXELS) throw bad('Image trop grande pour cet outil (16 Mpx au plus) : prends l’originale.');
  // Réglages des outils (1.16.0), lus ici et passés au pont tels quels (valeurs connues seulement).
  const outil = {};
  if (kind.mode === 'detourer') {
    outil.fond = ['blanc', 'noir', 'flou'].includes(body.fond) ? body.fond : 'transparent'; // 1.17.1 : noir et flou
    outil.precision = body.precision === 'fin' ? 'fin' : 'normal';
  }
  // Version 1.16.0 : retoucher une zone (masque peint) et agrandir le cadre ; la description dit quoi dessiner.
  let maskPng = null;
  if (kind.mode === 'zone' || kind.mode === 'cadre') {
    const description = cleanPrompt(body.description ?? (kind.mode === 'cadre' ? item.prompt : ''));
    if (!description) throw bad(kind.mode === 'zone' ? 'Décris ce qu’il faut dessiner dans la zone.' : 'Décris la scène (sans description, les bords restent gris).');
    if (description.length > MAX_RETOUCHE_CHARS) throw bad(`Description trop longue : ${description.length} caractères, ${MAX_RETOUCHE_CHARS} au plus.`);
    outil.description = description;
  }
  if (kind.mode === 'composer') {
    if (!Object.hasOwn(COMPOSE_MODES, body.controle)) throw bad('Choisis ce qu’il faut reprendre : contours, profondeur ou pose.');
    if (body.controle === 'pose' && !fsSync.existsSync(poseModelFile(config))) throw bad(`La pose demande le modèle SDPose (${POSE_MODEL}, 1,9 Go) dans comfyui\\models\\checkpoints.`, 409, { code: 'pose-model-missing' });
    const description = cleanPrompt(body.description);
    if (!description) throw bad('Décris la nouvelle image (la composition vient de celle-ci, le reste de ta description).');
    if (description.length > MAX_RETOUCHE_CHARS) throw bad(`Description trop longue : ${description.length} caractères, ${MAX_RETOUCHE_CHARS} au plus.`);
    outil.controle = body.controle;
    outil.intensite = Object.hasOwn(COMPOSE_STRENGTHS, body.intensite) ? body.intensite : 'moyen';
    outil.description = description;
  }
  if (kind.mode === 'detailler') {
    const preset = DETAIL_TARGETS[body.cible];
    const libre = String(body.cibleLibre || '').normalize('NFC').replace(/[^\p{L}\p{N} ,'’-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!preset && !libre) throw bad('Choisis quoi repasser (visages, mains, bâtiments…) ou écris un mot.');
    outil.cible = preset ? preset.query : libre;
    outil.cibleTitre = preset ? preset.titre : `« ${libre} »`;
    // « intensite » et pas « force » : body.force veut déjà dire « lancer quand même » (carte prise).
    outil.force = Object.hasOwn(DETAIL_FORCES, body.intensite) ? body.intensite : 'moyen';
    if (!(item.importee && item.prompt === 'Image importée')) outil.description = cleanPrompt(item.prompt || '').slice(0, MAX_RETOUCHE_CHARS);
  }
  if (kind.mode === 'zone') {
    const m = String(body.masque || '').match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
    if (!m) throw bad('Peins d’abord la zone à retoucher.');
    maskPng = Buffer.from(m[1], 'base64');
    if (maskPng.length > MAX_MASK_BYTES) throw bad('Masque trop lourd : peins-le dans la page NEXUS.');
    if (maskPng.length < 8 || maskPng.readUInt32BE(0) !== 0x89504e47) throw bad('Masque illisible (PNG attendu).');
    outil.inverse = body.inverse === true;
  }
  if (kind.mode === 'cadre') {
    for (const k of ['gauche', 'droite', 'haut', 'bas']) {
      const v = Math.round(Number(body[k] || 0));
      if (!Number.isFinite(v) || v < 0 || v > MAX_FRAME_ADD) throw bad(`Agrandir le cadre : ${MAX_FRAME_ADD} px au plus de chaque côté.`);
      outil[k] = v;
    }
    if (!outil.gauche && !outil.droite && !outil.haut && !outil.bas) throw bad('Choisis de quel côté agrandir le cadre.');
    if ((item.largeur + outil.gauche + outil.droite) * (item.hauteur + outil.haut + outil.bas) > MAX_TOOL_SOURCE_PIXELS) throw bad('Le résultat dépasserait 16 Mpx : agrandis moins, ou pars d’une image plus petite.');
  }
  if (kind.mode !== 'modifier' && !kind.comfy && item.largeur * item.hauteur > MAX_UPSCALE_SOURCE_PIXELS) throw bad('Cette image est déjà très grande : agrandis plutôt l’originale.');
  if (kind.recette && item.largeur * item.hauteur > kind.recette.maxPixels) throw bad(`« ${kind.label} » se fait sur une image de ${(kind.recette.maxPixels / 1e6).toFixed(1).replace('.', ',')} Mpx au plus : prends l’originale.`);
  if (kind.mode === 'affiner' && Math.max(item.largeur, item.hauteur) > MAX_REFINE_SIDE) throw bad(`« Affiner » se fait sur une image de ${MAX_REFINE_SIDE} px de côté au plus : prends l’originale, ou « Agrandir ×2 (fidèle) ».`);
  const consigne = kind.mode === 'modifier' ? cleanPrompt(body.consigne) : '';
  if (kind.mode === 'modifier' && !consigne) throw bad('Écris ce qu’il faut changer dans l’image.');
  if (consigne.length > MAX_RETOUCHE_CHARS) throw bad(`Consigne trop longue : ${consigne.length} caractères, ${MAX_RETOUCHE_CHARS} au plus.`);
  // Version 1.14.0 : images de référence (2 au plus) pour « Modifier » ; si l'une est privée, le résultat l'est aussi.
  const refIds = kind.mode === 'modifier' && Array.isArray(body.references) ? [...new Set(body.references.map(String))] : [];
  if (refIds.length > MAX_REFERENCES) throw bad(`${MAX_REFERENCES} images de référence au plus.`);
  if (refIds.includes(item.id)) throw bad('L’image modifiée ne peut pas être aussi sa propre référence.');
  const refs = [];
  for (const rid of refIds) {
    const found = await findImage(rid).catch(() => null);
    if (!found) throw bad('Une image de référence est introuvable (supprimée ou renommée ?).', 404);
    refs.push(found);
  }
  if (refs.length && dir === config.sharedDir && refs.some((x) => x.dir !== config.sharedDir)) dir = config.outDir;
  const graine = crypto.randomInt(1, 2000000000);
  const base = `${stampOf(new Date())}_s${graine}`;
  let outName = base;
  for (let k = 2; fsSync.existsSync(path.join(dir, `${outName}.png`)) || fsSync.existsSync(path.join(dir, `${outName}.json`)); k++) outName = `${base}_${k}`;
  const label = kind.mode === 'modifier' ? `Modifier : « ${consigne.length > 120 ? `${consigne.slice(0, 120)}…` : consigne} »` : kind.label;
  const job = {
    id: `ret-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, kind: 'retouche', type: body.type, mode: kind.mode, facteur: kind.facteur || null,
    consigne, modele: kind.modele, estimateSec: kind.estimateSec + refs.length * 40, partage: dir === config.sharedDir, prompt: label, prompts: [label],
    format: item.format, largeur: item.largeur, hauteur: item.hauteur, etapes: item.etapes, graine, nombre: 1, total: 1, done: 0, imageIndex: 0, stepNow: 0, stepTotal: 0,
    step: 'vérification de la carte graphique', startedAt: new Date().toISOString(), images: [], logs: [], error: '',
    script: kind.recette || kind.comfy ? config.comfyScript : config.retoucheScript, source: { id: item.id, prompt: item.prompt, etapes: item.etapes, masquee: item.masquee }, outDir: dir, outName, outil,
    references: refs.map((x) => x.item.id),
    ...(kind.recette ? { comfy: true, recetteId: kind.recette.id } : {}),
    ...(kind.comfy ? { comfy: true } : {}),
  };
  if (kind.mode === 'zone' || kind.mode === 'cadre') {
    const d = outil.description.length > 100 ? `${outil.description.slice(0, 100)}…` : outil.description;
    job.prompt = job.prompts[0] = kind.mode === 'zone' ? `${outil.inverse ? 'Refaire autour de la zone' : 'Retoucher une zone'} : « ${d} »` : `Agrandir le cadre : « ${d} »`;
    if (kind.mode === 'cadre') { job.largeur = item.largeur + outil.gauche + outil.droite; job.hauteur = item.hauteur + outil.haut + outil.bas; }
  }
  if (kind.mode === 'composer') {
    const d = outil.description.length > 100 ? `${outil.description.slice(0, 100)}…` : outil.description;
    job.prompt = job.prompts[0] = `Même composition (${COMPOSE_MODES[outil.controle]}) : « ${d} »`;
  }
  if (kind.mode === 'detailler') job.prompt = job.prompts[0] = outil.force === 'refaire' ? `Redessiner : ${outil.cibleTitre}` : `Repasser les détails : ${outil.cibleTitre} (force ${DETAIL_FORCES[outil.force]})`;
  if (kind.mode === 'detourer') job.prompt = job.prompts[0] = `Détourer (fond ${outil.fond})${outil.precision === 'fin' ? ', détails fins' : ''}`;
  assertGpuNotHeld(); // 1.17.1 (audit B4) : revérifié juste avant de prendre la carte (deux demandes rapprochées)
  current = job;
  const workDir = path.join(getDataPaths().dataDir, ['images', 'travail'].join('-'));
  const jobFile = path.join(workDir, `${job.id}.json`);
  const lockFile = path.join(config.outDir, LOCK_NAME);
  try {
    if (body.force !== true) {
      const gpu = await gpuStatus({ force: true });
      if (gpu.reasons.length) throw bad(`La carte graphique semble prise. ${gpu.reasons.join(' ')}`, 409, { code: 'gpu-busy', reasons: gpu.reasons });
    }
    await fs.mkdir(workDir, { recursive: true });
    const maskFile = maskPng ? path.join(workDir, `${job.id}-masque.png`) : null;
    if (maskFile) { await fs.writeFile(maskFile, maskPng); job.tempFiles = [maskFile]; }
    if (kind.comfy) await fs.writeFile(jobFile, JSON.stringify({ job_id: job.id, mode: kind.mode, libelle: job.prompt, source: file, sortie: path.join(dir, `${outName}.png`), seed: graine, ...outil, ...(maskFile ? { masque: maskFile } : {}) }, null, 2), 'utf8');
    else if (kind.recette) await fs.writeFile(jobFile, JSON.stringify({ job_id: job.id, mode: 'recette', recette: kind.recette.file, source: file, sortie: path.join(dir, `${outName}.png`), seed: graine }, null, 2), 'utf8');
    else await fs.writeFile(jobFile, JSON.stringify({ job_id: job.id, references: refs.map((x) => x.file), mode: kind.mode, facteur: kind.facteur || 2, force: kind.force || 0.2, source: file, sortie: path.join(dir, `${outName}.png`), description: item.prompt, consigne, seed: graine }, null, 2), 'utf8');
    await fs.writeFile(lockFile, JSON.stringify({ par: 'NEXUS', lot: job.id, total: 1, depuis: job.startedAt, pid: process.pid }), 'utf8');
  } catch (err) {
    current = null;
    throw err;
  }
  lastFinished = null;
  job.step = 'démarrage du moteur (chargement du modèle)';
  launchJob(config, job, jobFile, lockFile);
  return publicJob(job);
}

/**
 * Version 1.14.0 : entraîne une LoRA (personne, objet ou style) sur des images de la galerie, avec Z-Image de base dans ComfyUI (1.17.0 ; avant : Krea 2 RAW).
 * La LoRA s'utilise ensuite avec Z-Image réaliste : son mot déclencheur est ajouté à la description.
 * @param {{ titre, declencheur, type, reglage, images: Array<{id, legende?}>, remplacer?, force? }} body
 */
export async function startTraining(body = {}) {
  const config = await imageConfig();
  // Version 1.16.0 : l'essai du 11/12 (30 pas, 5 images en 768) a fait planter le PC (carte pleine + 16 Go débordés).
  // En pause tant que l'utilisateur ne l'a pas réactivé (réglage images.entrainementActif = true).
  if (!config.entrainementActif) throw bad('Entraînement en pause (réglage « entrainementActif » à faux dans les réglages des images).', 409, { code: 'train-paused' });
  if (!config.ready) throw bad(config.reason, 400);
  if (!commandForTests && !fsSync.existsSync(config.comfyScript)) throw bad(`Pont ComfyUI introuvable : ${config.comfyScript}`, 400);
  if (!config.lorasDir) throw bad('Dossier des LoRA inconnu (réglages des images).', 400);
  if (!config.trainModelFile || !fsSync.existsSync(config.trainModelFile)) throw bad(`Le modèle d’entraînement n’est pas encore là : Z-Image de base int8 (${TRAIN_MODEL}, 5,9 Go, Comfy-Org/Z-Image), à mettre dans comfyui\\models\\diffusion_models.`, 409, { code: 'train-model-missing' });
  assertGpuNotHeld();
  const titre = cleanPrompt(body.titre).slice(0, 60);
  if (!titre) throw bad('Donne un nom à ta LoRA.');
  const slug = titre.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (!slug) throw bad('Nom de LoRA invalide : mets au moins une lettre ou un chiffre.');
  const fichier = `nexus-${slug}.safetensors`;
  const declencheur = String(body.declencheur || '').trim();
  if (!/^[\p{L}\p{N}_-]{2,30}$/u.test(declencheur)) throw bad('Mot déclencheur : un seul mot de 2 à 30 lettres ou chiffres, inventé (par exemple « zqxlea »).');
  const type = ['personne', 'objet', 'style'].includes(body.type) ? body.type : 'personne';
  const reglage = TRAIN_PRESETS[body.reglage] ? body.reglage : 'normal';
  const preset = TRAIN_PRESETS[reglage];
  const asked = Array.isArray(body.images) ? body.images : [];
  const seen = new Set();
  const picked = [];
  for (const it of asked) {
    const id = String(it?.id ?? it ?? '');
    if (!id || seen.has(id)) continue;
    seen.add(id);
    picked.push({ id, legende: cleanPrompt(it?.legende || '').slice(0, 300) });
  }
  if (picked.length < TRAIN_MIN_IMAGES) throw bad(`Choisis au moins ${TRAIN_MIN_IMAGES} images (idéalement 10 à 25).`);
  if (picked.length > TRAIN_MAX_IMAGES) throw bad(`${TRAIN_MAX_IMAGES} images au plus.`);
  const images = [];
  for (const it of picked) {
    const found = await findImage(it.id).catch(() => null);
    if (!found) throw bad('Une des images choisies est introuvable (supprimée ?).', 404);
    images.push({ fichier: found.file, legende: it.legende });
  }
  const out = path.join(config.lorasDir, fichier);
  if (fsSync.existsSync(out) && body.remplacer !== true) throw bad(`Une LoRA « ${titre} » existe déjà : choisis un autre nom, ou remplace-la.`, 409, { code: 'lora-exists' });
  const graine = crypto.randomInt(1, 2000000000);
  const label = `Entraînement de la LoRA « ${titre} » (${images.length} images)`;
  const job = {
    id: `ent-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, kind: 'entrainement', type: 'entrainement', modele: 'Z-Image de base int8 (ComfyUI)',
    estimateSec: Math.round(preset.etapes * TRAIN_SEC_PER_STEP + 90), partage: false, prompt: label, prompts: [label], format: '', largeur: 0, hauteur: 0,
    etapes: preset.etapes, graine, nombre: 1, total: 1, done: 0, imageIndex: 0, stepNow: 0, stepTotal: preset.etapes,
    step: 'vérification de la carte graphique', startedAt: new Date().toISOString(), images: [], logs: [], error: '',
    script: config.comfyScript, comfy: true, lorasDir: config.lorasDir,
    lora: { fichier, titre, declencheur, type, photos: images.length, etapes: preset.etapes, reglage },
  };
  assertGpuNotHeld(); // 1.17.1 (audit B4) : revérifié juste avant de prendre la carte (deux demandes rapprochées)
  current = job;
  const workDir = path.join(getDataPaths().dataDir, ['images', 'travail'].join('-'));
  const jobFile = path.join(workDir, `${job.id}.json`);
  const lockFile = path.join(config.outDir, LOCK_NAME);
  try {
    if (body.force !== true) {
      const gpu = await gpuStatus({ force: true });
      if (gpu.reasons.length) throw bad(`La carte graphique semble prise. ${gpu.reasons.join(' ')}`, 409, { code: 'gpu-busy', reasons: gpu.reasons });
    }
    await fs.mkdir(workDir, { recursive: true });
    await fs.mkdir(config.lorasDir, { recursive: true });
    const writeTask = () => fs.writeFile(jobFile, JSON.stringify({ job_id: job.id, mode: 'entrainement', images, declencheur, sortie: out, etapes: preset.etapes, rang: preset.rang, taux: 0.0001, cote: preset.cote, seed: graine, modele_brut: TRAIN_MODEL }, null, 2), 'utf8');
    await writeTask();
    // 1.17.3 (lot B) : légendes automatiques par l'IA locale pour les photos sans légende (case cochée par défaut).
    // Rien n'en est gardé : elles vont dans la tâche du pont (effacée à la fin), jamais dans la fiche de la LoRA.
    const missing = images.filter((x) => !x.legende);
    if (body.legendesAuto !== false && missing.length) {
      job.legendesAuto = { faites: 0, total: missing.length };
      job.before = async () => {
        const why = commandForTests ? '' : await ensureOllamaForText();
        if (why) { job.logs.push(`Légendes automatiques impossibles (${why}) : entraînement sans elles.`); return; }
        try {
          for (const it of missing) {
            if (job.cancelled) return;
            job.step = `légendes automatiques (IA locale) : ${job.legendesAuto.faites + 1} sur ${missing.length}`;
            it.legende = cleanPrompt(await captionImage({ file: it.fichier, type })).slice(0, 300);
            job.legendesAuto.faites += 1;
          }
        } catch (err) {
          job.logs.push(`Légendes automatiques arrêtées (${err.message}) : entraînement avec celles déjà faites.`);
        } finally {
          job.step = 'IA locale déchargée de la carte, démarrage de l’entraînement';
          await unloadLocalModels();
        }
        await writeTask();
      };
    }
    await fs.writeFile(lockFile, JSON.stringify({ par: 'NEXUS', lot: job.id, total: 1, depuis: job.startedAt, pid: process.pid }), 'utf8');
  } catch (err) {
    current = null;
    throw err;
  }
  lastFinished = null;
  job.step = 'démarrage (préparation des photos)';
  launchJob(config, job, jobFile, lockFile);
  return publicJob(job);
}

/** Supprime une LoRA faite par NEXUS (celles du dossier qui ont une fiche .nexus.json) et sa fiche. */
export async function deleteLora(fichier) {
  const config = await imageConfig();
  const name = String(fichier || '');
  if (!LORA_FILE_RE.test(name)) throw bad('Nom de LoRA refusé.', 400);
  const found = (await listLoras(config)).find((x) => x.fichier === name);
  if (!found) throw bad('LoRA introuvable.', 404);
  if (!found.nexus) throw bad('Cette LoRA n’a pas été faite par NEXUS : supprime-la toi-même dans le dossier de ComfyUI si tu veux.', 403);
  if (current?.lora?.fichier === name) throw bad('Cette LoRA est en cours d’utilisation : attends la fin du travail.', 409);
  const stem = name.slice(0, -'.safetensors'.length);
  await fs.rm(path.join(config.lorasDir, name), { force: true });
  await fs.rm(path.join(config.lorasDir, `${stem}.nexus.json`), { force: true });
  lorasCache = null;
  return { deleted: name };
}

/**
 * Version 1.15.0 (idée 2) : marque ou retire l'étoile d'une image (champ « favori » de sa fiche .json ; une fiche
 * minimale est créée pour une image qui n'en a pas). Rien d'autre n'est touché.
 */
export async function setFavorite(id, favori) {
  return setFlag(id, 'favori', favori === true);
}

/** Version 1.18.0 : masque ou remet l'aperçu d'une image (champ « masquee » de sa fiche .json). L'image ne bouge pas. */
export async function setHidden(id, masquee) {
  return setFlag(id, 'masquee', masquee === true);
}

/** Pose (true) ou retire un marqueur de la fiche .json d'une image ; une fiche minimale est créée s'il n'y en a pas. */
async function setFlag(id, field, on) {
  const { item, file, dir } = await findImage(id);
  const sidecar = path.join(dir, `${item.id}.json`);
  let meta = {};
  try { meta = JSON.parse(await fs.readFile(sidecar, 'utf8')) || {}; } catch { meta = { filename: path.basename(file) }; }
  if (on) meta[field] = true;
  else delete meta[field];
  const tmp = `${sidecar}.part`;
  await fs.writeFile(tmp, JSON.stringify(meta, null, 2), 'utf8');
  await fs.rename(tmp, sidecar);
  listCache.delete(file);
  return { id: item.id, [field]: on };
}

export const MAX_BATCH_UPSCALE = 24;
const BATCH_TYPES = { agrandir2: RETOUCHE_MODES.agrandir2, agrandir4: RETOUCHE_MODES.agrandir4 };

/**
 * Version 1.15.0 (idée 2 : « choisir, puis agrandir ») : agrandit plusieurs images en UN seul travail (moteur chargé une
 * fois ; pour une recette ComfyUI, un ComfyUI qui vient de démarrer). Chaque résultat est une nouvelle image à côté de
 * son originale, qui n'est jamais touchée.
 * @param {{ ids: string[], type: string, force?: boolean }} body
 */
export async function startUpscaleBatch(body = {}) {
  const config = await imageConfig();
  if (!config.ready) throw bad(config.reason, 400);
  const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(String))];
  if (!ids.length) throw bad('Choisis au moins une image (étoile).');
  if (ids.length > MAX_BATCH_UPSCALE) throw bad(`${MAX_BATCH_UPSCALE} images au plus par lot d’agrandissement.`);
  let kind = BATCH_TYPES[body.type];
  const rm = String(body.type || '').match(/^recette:(.+)$/);
  if (rm) {
    const rec = (await listRecipes(config)).find((x) => x.id === rm[1] && x.type === 'agrandir');
    if (!rec) throw bad('Recette d’agrandissement inconnue (dossier des recettes ComfyUI).');
    if (!commandForTests && !fsSync.existsSync(config.comfyScript)) throw bad(`Pont ComfyUI introuvable : ${config.comfyScript}`, 400);
    kind = { mode: 'agrandir', facteur: rec.facteur, label: rec.titre, modele: rec.modele, estimateSec: rec.estimationSec, recette: rec };
  } else if (kind) assertTool(config, String(body.type));
  if (!kind) throw bad('Agrandissement inconnu : agrandir2, agrandir4 ou une recette d’agrandissement.');
  assertGpuNotHeld();
  const items = [];
  const skipped = [];
  const reserved = new Set();
  for (const id of ids) {
    const found = await findImage(id).catch(() => null);
    if (!found) { skipped.push({ id, raison: 'introuvable' }); continue; }
    const { item, file, dir } = found;
    const limit = kind.recette ? kind.recette.maxPixels : MAX_UPSCALE_SOURCE_PIXELS;
    if (item.largeur * item.hauteur > limit) { skipped.push({ id, raison: 'déjà trop grande' }); continue; }
    const graine = crypto.randomInt(1, 2000000000);
    const base = `${stampOf(new Date())}_s${graine}`;
    let outName = base;
    for (let k = 2; reserved.has(`${dir}|${outName}`) || fsSync.existsSync(path.join(dir, `${outName}.png`)) || fsSync.existsSync(path.join(dir, `${outName}.json`)); k++) outName = `${base}_${k}`;
    reserved.add(`${dir}|${outName}`);
    items.push({ source: { id: item.id, prompt: item.prompt, etapes: item.etapes, largeur: item.largeur, hauteur: item.hauteur, masquee: item.masquee }, file, dir, outName, graine });
  }
  if (!items.length) throw bad(`Aucune de ces images ne peut être agrandie ici (${skipped.map((x) => x.raison).join(', ')}).`);
  const label = `${kind.label} : ${items.length} image${items.length > 1 ? 's' : ''}`;
  const job = {
    id: `lotag-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, kind: 'retouche', lotAgrandir: true, type: body.type, mode: 'agrandir', facteur: kind.facteur || null,
    consigne: '', modele: kind.modele, estimateSec: kind.estimateSec, partage: false, prompt: label, prompts: [label],
    format: '', largeur: 0, hauteur: 0, etapes: null, graine: items[0].graine, nombre: 1, total: items.length, done: 0, imageIndex: 0, stepNow: 0, stepTotal: 0,
    step: 'vérification de la carte graphique', startedAt: new Date().toISOString(), images: [], logs: [], error: '', skipped,
    script: kind.recette ? config.comfyScript : config.retoucheScript, items, references: [],
    ...(kind.recette ? { comfy: true, recetteId: kind.recette.id } : {}),
  };
  assertGpuNotHeld(); // 1.17.1 (audit B4) : revérifié juste avant de prendre la carte (deux demandes rapprochées)
  current = job;
  const workDir = path.join(getDataPaths().dataDir, ['images', 'travail'].join('-'));
  const jobFile = path.join(workDir, `${job.id}.json`);
  const lockFile = path.join(config.outDir, LOCK_NAME);
  try {
    if (body.force !== true) {
      const gpu = await gpuStatus({ force: true });
      if (gpu.reasons.length) throw bad(`La carte graphique semble prise. ${gpu.reasons.join(' ')}`, 409, { code: 'gpu-busy', reasons: gpu.reasons });
    }
    await fs.mkdir(workDir, { recursive: true });
    const list = items.map((x) => ({ source: x.file, sortie: path.join(x.dir, `${x.outName}.png`), seed: x.graine }));
    if (kind.recette) await fs.writeFile(jobFile, JSON.stringify({ job_id: job.id, mode: 'recettes', recette: kind.recette.file, items: list }, null, 2), 'utf8');
    else await fs.writeFile(jobFile, JSON.stringify({ job_id: job.id, mode: 'lot', facteur: kind.facteur || 2, items: list }, null, 2), 'utf8');
    await fs.writeFile(lockFile, JSON.stringify({ par: 'NEXUS', lot: job.id, total: items.length, depuis: job.startedAt, pid: process.pid }), 'utf8');
  } catch (err) {
    current = null;
    throw err;
  }
  lastFinished = null;
  job.step = 'démarrage du moteur (chargement du modèle)';
  launchJob(config, job, jobFile, lockFile);
  return publicJob(job);
}

/** Arrête le lot en cours (les images déjà créées sont gardées). */
export function cancelImageJob() {
  if (!current) return { cancelled: false };
  current.cancelled = true;
  current.step = 'arrêt demandé';
  killTree(current.child);
  // Recette : ComfyUI lancé par le pont s'arrête avec lui ; un ComfyUI ouvert par l'utilisateur continuerait le travail
  // envoyé : on interrompt (ou retire de sa file) CE travail seulement.
  const promptId = current.comfyPromptId;
  if (current.comfy && promptId && !commandForTests) {
    const base = comfyUrl({ comfyPort: current.comfyPort });
    const post = (route, body) => fetch(`${base}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(3000) }).catch(() => {});
    post('/interrupt', { prompt_id: promptId });
    post('/queue', { delete: [promptId] });
  }
  return { cancelled: true };
}

/**
 * Ce qui empêche l'IA locale de texte de partir maintenant (vide : rien) : une création d'images de NEXUS,
 * du Studio, ou un entraînement (travaux Python reconnus). Version 1.9.0, fiche B4b.
 */
export async function gpuBlockersForText() {
  if (current) return ['Une création d’images est en cours dans NEXUS : la carte graphique ne fait qu’un travail à la fois. Relance quand elle aura fini.'];
  const gpu = await gpuStatus({ force: true });
  return gpu.textBlockers || [];
}

/** Une création d'images est-elle en cours ? (l'IA locale de texte attend alors : la mémoire de la carte est prise) */
export function imageJobRunning() {
  return Boolean(current);
}

/** Tests : attend la fin du lot en cours. */
export async function waitImageJobForTests() {
  for (let i = 0; i < 400 && (current || !lastFinished); i++) await new Promise((r) => setTimeout(r, 25));
  return lastFinished;
}

/** Ce que la page affiche : réglage, lot en cours, dernier lot fini, galerie (la plus récente en tête). */
/** 1.17.3 (audit O4) : filtre et recherche de la galerie (sur toutes les images, pas seulement les affichées). */
const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
export const GALLERY_FILTERS = {
  importees: (x) => x.importee,
  retouchees: (x) => Boolean(x.retouche),
  creees: (x) => !x.importee && !x.retouche,
  lora: (x) => Boolean(x.lora || x.loras?.length),
  partagees: (x) => x.partagee,
  privees: (x) => !x.partagee,
  masquees: (x) => x.masquee,
};
function filterGallery(list, filtre, q) {
  // 1.18.0 : une image masquée n'apparaît que dans « Images masquées » (ni dans « Toutes », ni dans les autres filtres).
  const base = filtre === 'masquees' ? list : list.filter((x) => !x.masquee);
  let out = GALLERY_FILTERS[filtre] ? base.filter(GALLERY_FILTERS[filtre]) : base;
  const words = fold(q).split(/\s+/).filter(Boolean).slice(0, 8);
  if (words.length) out = out.filter((x) => { const hay = fold(`${x.prompt} ${x.promptReecrit || ''}`); return words.every((w) => hay.includes(w)); });
  return out;
}

export async function imagesState({ limit = 60, offset = 0, filtre = '', q = '' } = {}) {
  const config = await imageConfig();
  const all = await listImages(config);
  const list = filterGallery(all, String(filtre || ''), String(q || '').slice(0, 200));
  const recipes = await listRecipes(config);
  const loras = await listLoras(config);
  const lim = Math.max(1, Math.min(200, Number(limit) || 60));
  const off = Math.max(0, Number(offset) || 0);
  // Durée d'une image Z-Image Turbo. 1.17.4 (11/12 : NEXUS annonçait 2 min par image au lieu d'une dizaine de secondes) :
  // valeur du milieu (médiane) des 12 dernières créations, plus la moyenne (une image lente isolée ne fausse plus tout) ;
  // seulement celles du moteur actuel (poids fp8 sur la carte) dès qu'il y en a 3, pour oublier les anciennes plus lentes.
  // À défaut, 10 s mesurées le 11/12 (lot de 4 en 41 s, 1 Mpx).
  const moteurs = [...(!commandForTests && !config.zimage ? [] : ['zimage']), ...recipes.filter((x) => x.type === 'creation')];
  const made = all.filter((x) => !x.retouche && !x.recette && x.dureeSec > 0);
  const fp8Made = made.filter((x) => /fp8/i.test(x.modele || ''));
  const recent = (fp8Made.length >= 3 ? fp8Made : made).slice(0, 12).map((x) => x.dureeSec).sort((a, b) => a - b);
  const mid = recent.length >> 1;
  const secondsPerImage = recent.length ? Math.round(recent.length % 2 ? recent[mid] : (recent[mid - 1] + recent[mid]) / 2) : 10;
  return {
    config: { ready: config.ready && moteurs.length > 0, reason: config.reason || (moteurs.length ? '' : `ComfyUI est branché, mais aucune recette de création n’est posée dans ${config.recettesDir}. Demande à ton IA « prépare-moi une recette ComfyUI », ou suis recettes/LISEZ-MOI.md.`), outDir: config.outDir, sharedDir: config.sharedDir, secondsPerImage, secondsToLoad: 40 },
    formats: IMAGE_FORMATS,
    outils: availableTools(config),
    moteurs: [...(!commandForTests && !config.zimage ? [] : [{ id: 'zimage', titre: 'Z-Image Turbo', type: 'creation', description: 'Rapide : bon pour essayer des idées. 1 Mpx (1024 × 1024).', estimationSec: secondsPerImage, memoireGo: 13 }]), ...recipes.filter((x) => x.type === 'creation').map((x) => ({ ...publicRecipe(x), id: `recette:${x.id}` }))],
    agrandisseurs: recipes.filter((x) => x.type === 'agrandir').map((x) => ({ ...publicRecipe(x), id: `recette:${x.id}` })),
    comfyLimits: { dimMax: COMFY_DIM_MAX },
    loras,
    composition: { pose: Boolean(fsSync.existsSync(poseModelFile(config))), poseModele: POSE_MODEL },
    pret: warmState(config),
    entrainement: {
      actif: config.entrainementActif === true, modelePresent: Boolean(config.trainModelFile && fsSync.existsSync(config.trainModelFile)), modele: TRAIN_MODEL, min: TRAIN_MIN_IMAGES, max: TRAIN_MAX_IMAGES,
      reglages: Object.entries(TRAIN_PRESETS).map(([id, p]) => ({ id, ...p, estimationSec: Math.round(p.etapes * TRAIN_SEC_PER_STEP + 90) })),
    },
    limits: { prompts: MAX_PROMPTS_PER_JOB, perPrompt: MAX_PER_PROMPT, images: MAX_IMAGES_PER_JOB, promptChars: MAX_IMAGE_PROMPT_CHARS, stepsMin: STEPS_MIN, stepsMax: STEPS_MAX, dimMin: DIM_MIN, dimMax: DIM_MAX },
    job: publicJob(current),
    last: lastFinished,
    total: list.length,
    // Version 1.15.0 : toutes les préférées (même au-delà des images affichées), pour « Agrandir les préférées ».
    favoris: all.filter((x) => x.favori && !x.masquee).slice(0, 200),
    filtre: GALLERY_FILTERS[filtre] ? filtre : '',
    recherche: String(q || '').slice(0, 200),
    // 1.18.0 : les images masquées sont comptées à part.
    totalGalerie: all.filter((x) => !x.masquee).length,
    masquees: all.filter((x) => x.masquee).length,
    images: list.slice(off, off + lim),
  };
}

async function findImage(id) {
  assertSafeId(id);
  const config = await imageConfig();
  // Dossier privé d'abord, puis dossier partagé (1.10.2).
  for (const [dir, partagee] of [[config.outDir, false], [config.sharedDir, true]]) {
    const file = path.resolve(dir, `${id}.png`);
    if (!isInside(dir, file) || path.dirname(file) !== path.resolve(dir)) throw bad('Chemin d’image refusé.', 400);
    const stat = await fs.stat(file).catch(() => null);
    if (stat?.isFile()) return { config, item: await readItem(dir, `${id}.png`, stat, partagee), file, dir };
  }
  throw bad('Image introuvable.', 404);
}

/** Chemin du PNG à servir (contrôlé : toujours dans le dossier des images). */
export async function imageFilePath(id) {
  const { file } = await findImage(id);
  return file;
}

/** Supprimer = déplacer l'image et sa fiche dans la corbeille du dossier des images (rien n'est détruit). */
export async function deleteImage(id) {
  const { config, item, file, dir } = await findImage(id);
  // La corbeille est toujours dans le dossier privé, même pour une image partagée.
  const bin = path.join(config.outDir, 'corbeille');
  await fs.mkdir(bin, { recursive: true });
  await fs.rename(file, path.join(bin, path.basename(file)));
  const sidecar = path.join(dir, `${id}.json`);
  if (fsSync.existsSync(sidecar)) await fs.rename(sidecar, path.join(bin, `${id}.json`));
  listCache.delete(file);
  await fs.appendFile(path.join(bin, 'corbeille.jsonl'), `${JSON.stringify({ ...item, supprimeLe: new Date().toISOString() })}\n`, 'utf8');
  return { deleted: true, corbeille: bin };
}

/** Copie une image dans le sous-dossier `images-nexus` d'un projet de ce PC (jamais un projet en lecture seule). */
export async function copyImageToProject(id, project) {
  if (!project) throw bad('Projet introuvable.', 404);
  if (project.nodeId && project.nodeId !== 'local') throw bad('Ce projet est sur un autre PC : la copie ne marche que vers un dossier de ce PC.');
  if (project.editPolicy === 'none') throw bad(`Le projet « ${project.name} » est réglé « édition : aucune » : NEXUS n’y écrit rien.`, 403);
  const { item, file } = await findImage(id);
  const dir = path.join(project.path, 'images-nexus');
  await fs.mkdir(dir, { recursive: true });
  const target = path.join(dir, `${item.id}.png`);
  await fs.copyFile(file, target);
  // Version 1.10.1 : la description d'une image privée n'est pas recopiée (les IA qui travaillent dans le projet la liraient).
  await fs.writeFile(path.join(dir, `${item.id}.txt`), `${item.partagee ? `${item.prompt}\n\n` : ''}graine ${item.graine ?? '?'} · ${item.largeur} × ${item.hauteur} · ${item.etapes} étapes · créée le ${item.creeLe}\n`, 'utf8');
  return { copied: true, path: target };
}

/**
 * Version 1.10.2 : « Partager avec mes IA » (`partage: true`) déplace l'image et sa fiche dans le dossier partagé ;
 * `partage: false` la remet dans le dossier privé. Rend le nouvel identifiant (un suffixe s'il est déjà pris).
 */
export async function shareImage(id, partage) {
  const { config, item, file, dir } = await findImage(id);
  const want = partage === true;
  if (item.partagee === want) return { id, partagee: want, deja: true };
  const target = want ? config.sharedDir : config.outDir;
  await fs.mkdir(target, { recursive: true });
  const taken = (c) => fsSync.existsSync(path.join(target, `${c}.png`)) || fsSync.existsSync(path.join(target, `${c}.json`));
  let newId = id;
  for (let k = 2; taken(newId); k++) newId = `${id}_${k}`;
  await fs.rename(file, path.join(target, `${newId}.png`));
  const sidecar = path.join(dir, `${id}.json`);
  if (fsSync.existsSync(sidecar)) {
    try {
      const meta = JSON.parse(await fs.readFile(sidecar, 'utf8'));
      if (meta && typeof meta === 'object' && !Array.isArray(meta)) meta.filename = `${newId}.png`;
      await fs.writeFile(path.join(target, `${newId}.json`), JSON.stringify(meta, null, 2), 'utf8');
      await fs.rm(sidecar, { force: true });
    } catch {
      await fs.rename(sidecar, path.join(target, `${newId}.json`)).catch(() => {});
    }
  }
  listCache.delete(file);
  return { id: newId, partagee: want };
}

let folderOpener = openFolder;
/** Tests seulement : remplace l'ouverture de l'Explorateur. */
export function setImagesOpenerForTests(fn) {
  folderOpener = fn || folderOpener;
}

/** Ouvre le dossier des images dans l'Explorateur de ce PC. `local` : la requête vient-elle de ce PC ? */
export async function openImagesFolder({ local }) {
  if (!local) throw bad('Ouvrir le dossier ne marche que sur ce PC (pas depuis le téléphone ni par Tailscale).', 403);
  const config = await imageConfig();
  await fs.mkdir(config.outDir, { recursive: true });
  await folderOpener(config.outDir);
  return { opened: config.outDir };
}
