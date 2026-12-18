/**
 * IA locale (Ollama, sur ce PC) pour réécrire une description d'image (version 1.6.0, demande du 10/12/2026).
 *
 * Pourquoi : « Améliorer ma description » passait par Gemini ou Claude ; la description sortait donc de la
 * machine et ces IA appliquent leurs propres règles de contenu. Ici rien ne sort : NEXUS ne parle qu'à
 * l'adresse locale d'Ollama (127.0.0.1), et le modèle est déchargé aussitôt après (`keep_alive: 0`) pour
 * rendre la mémoire de la carte graphique au générateur d'images. Rien n'est noté dans l'historique.
 * `think: false` : essai réel du 10/12, un modèle « qui réfléchit » use sinon toute sa réponse à réfléchir et ne rend rien.
 */

import { execFile, spawn as spawnChild } from 'node:child_process';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { macOllama } from './bureau.mjs';
import { killTree } from './proc.mjs';
import { getSettings } from './store.mjs';
import { setLocalModels, suggestLocalModel } from '../public/js/models.mjs';

const DEFAULT_URL = 'http://127.0.0.1:11434';
export const REWRITE_MAX_CHARS = 4000;
// Adaptée aux modèles récents sans prompt négatif → décrire seulement ce qu'on voit ; le texte à écrire dans l'image entre guillemets ; descriptions longues bien suivies.
export const REWRITE_INSTRUCTION = 'You rewrite a short image description into one detailed English prompt for a photorealistic text-to-image model. '
  + 'Keep every element the user asked for and do not remove, soften or judge anything. Add concrete visual details: subject, setting, era, lighting, framing, photographic style. '
  + 'This model has no negative prompt: describe only what is visible, never write "no", "without" or "avoid", and turn any exclusion into a positive description (for example "an empty street" rather than "no people"). '
  + 'If text must appear in the image (a sign, a title, a label), write that text exactly between double quotes and say where it appears. '
  + 'Answer with the prompt only, in English, in one paragraph of at most 180 words, with no title, no commentary and no quotes around the whole prompt.';

const bad = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

/**
 * Modèle qui réécrit les descriptions d'images : le premier installé de cette liste ; sinon le modèle local proposé
 * par défaut. Réglage `imagesModeleLocal` pour en imposer un autre sans toucher au code.
 */
export const REWRITE_MODELS = ['gemma4:12b', 'qwen3.5:9b'];

/** Modèle de réécriture pour cette liste de modèles installés (vide : aucun). */
export async function pickRewriteModel(list) {
  const settings = await getSettings().catch(() => ({}));
  const names = (list?.models || []).map((m) => m.name);
  const wanted = [String(settings.imagesModeleLocal || ''), ...REWRITE_MODELS].filter(Boolean);
  return wanted.find((n) => names.includes(n)) || list?.suggested || '';
}

/** Adresse d'Ollama : toujours sur ce PC (une autre adresse est refusée, pour que rien ne sorte). */
export function ollamaBase() {
  const raw = String(process.env.NEXUS_OLLAMA_URL || DEFAULT_URL).replace(/\/+$/, '');
  let url;
  try { url = new URL(raw); } catch { throw bad('Adresse d’Ollama invalide.', 500); }
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw bad('Adresse d’Ollama refusée : seulement sur ce PC (127.0.0.1).', 500);
  return raw;
}

/** Sur Apple Silicon, éviter de proposer d'emblée le gros modèle d'un Mac plus puissant.
 * La taille sur disque est un indicateur approximatif. Aucun choix manuel n'est interdit. */
export function suggestForMemory(models, unifiedBytes) {
  if (!unifiedBytes) return suggestLocalModel(models);
  const fitting = models.filter(m => m.sizeGo > 0 && m.sizeGo * 1e9 <= unifiedBytes * 0.6);
  if (!fitting.length) return models[0]?.name || '';
  return suggestLocalModel(fitting);
}

let lastLocal = { models: [], suggested: '' };
let lastLocalAt = 0;
/** Dernière liste connue, tout de suite (pour la page) ; relue en arrière-plan au plus toutes les 30 s. */
export function knownLocalModels() {
  if (Date.now() - lastLocalAt > 30000) { lastLocalAt = Date.now(); localModels().catch(() => {}); }
  return lastLocal;
}

/** Modèles de texte installés dans Ollama. Ollama arrêté : `available: false`, sans erreur. */
export async function localModels() {
  try {
    const res = await fetch(`${ollamaBase()}/api/tags`, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) throw new Error(`réponse ${res.status}`);
    const data = await res.json();
    const models = (data.models || [])
      // Les modèles d'incrustation ne savent pas écrire : pas dans la liste.
      .filter((m) => m.name && !/embed/i.test(m.name) && (!Array.isArray(m.capabilities) || m.capabilities.includes('completion')))
      .map((m) => ({ name: String(m.name), sizeGo: Math.round((Number(m.size) || 0) / 1e8) / 10, params: String(m.details?.parameter_size || ''), ...(Array.isArray(m.capabilities) ? { think: m.capabilities.includes('thinking') } : {}) }))
      .sort((x, y) => x.sizeGo - y.sizeGo);
    // Proposé d'abord : le plus petit modèle généraliste (pas un lecteur d'images ni de manuscrits, au moins 5 Go).
    const suggested = suggestForMemory(models, process.platform === 'darwin' && process.arch === 'arm64' ? os.totalmem() : 0);
    setLocalModels({ models, suggested });
    lastLocal = { models, suggested };
    const out = { available: true, models, suggested };
    out.rewriteModel = await pickRewriteModel(out);
    return out;
  } catch {
    return { available: false, models: [], reason: 'Ollama ne répond pas sur ce PC : lance l’appli Ollama, puis réessaie.' };
  }
}

/** Retire la réflexion d'un modèle « qui pense », les guillemets et les titres autour de la consigne. */
export function cleanRewrite(text) {
  let out = String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*<\/think>/i, '').trim();
  out = out.replace(/^(?:\*\*)?(?:prompt|consigne)\s*:?(?:\*\*)?\s*:?\s*/i, '').trim();
  // Guillemets autour de toute la réponse seulement (pas un texte à écrire dans l'image, comme "OPEN" … "BAKERY").
  out = out.replace(/^["“«]\s*([^"“”«»]*?)\s*["”»]$/, '$1').trim();
  return out.replace(/\s*\n+\s*/g, ' ').trim();
}

/** Réécrit une description avec un modèle local. `busy` : une création d'images occupe-t-elle la carte ? */
export async function rewriteImagePrompt({ text, busy = false } = {}) {
  const description = String(text || '').trim();
  if (!description) throw bad('Écris d’abord une description, même courte.');
  if (description.length > REWRITE_MAX_CHARS) throw bad(`Description trop longue (${description.length} caractères, ${REWRITE_MAX_CHARS} au plus).`);
  if (busy) throw bad('La carte graphique est occupée (création d’images, ou IA locale qui répond) : attends qu’elle ait fini (les deux ne tiennent pas ensemble dans sa mémoire).', 409);
  const list = await localModels();
  if (!list.available) throw bad(list.reason, 503);
  // Le modèle n'est plus choisi dans la page : NEXUS prend celui retenu pour ce travail (pickRewriteModel).
  const name = list.rewriteModel;
  if (!name) throw bad('Aucun modèle de texte installé dans Ollama : installes-en un (ollama pull <nom du modèle>, choix sur ollama.com).', 503);
  const started = Date.now();
  let res;
  try {
    res = await fetch(`${ollamaBase()}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: name, system: REWRITE_INSTRUCTION, prompt: `Description: ${description}`, stream: false, think: false, keep_alive: 0, options: { temperature: 0.7, num_predict: 700 } }),
      signal: AbortSignal.timeout(180000),
    });
  } catch (err) {
    throw bad(err?.name === 'TimeoutError' ? 'Le modèle local n’a pas répondu en 3 minutes : essaie un modèle plus petit.' : 'Ollama ne répond plus sur ce PC.', 504);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw bad(`Ollama a refusé la demande : ${String(data.error || res.status).slice(0, 300)}`, 502);
  const out = cleanRewrite(data.response);
  if (!out) throw bad(data.thinking ? 'Le modèle a réfléchi sans conclure : réessaie.' : 'Le modèle local n’a rien rendu : réessaie.', 502);
  return { text: out, model: name, seconds: Math.round((Date.now() - started) / 100) / 10 };
}

/* ---------- « Lancer Ollama » (version 1.8.0, fiche E1, validé par l'utilisateur le 10/12/2026) ---------- */

/** Ollama lancé par NEXUS (jamais celui de l'utilisateur) : le seul que « Arrêter Ollama » peut arrêter. */
let launched = null;
let launching = null;

/** Chemin de ollama.exe : réglage `ollamaExe`, sinon les emplacements connus sur ce PC. */
export async function ollamaExe() {
  const settings = await getSettings().catch(() => ({}));
  if (process.platform === 'darwin') return macOllama(settings.ollamaExe);
  const local = process.env.LOCALAPPDATA || '';
  const candidates = [
    typeof settings.ollamaExe === 'string' ? settings.ollamaExe : '',
    local && path.join(local, 'AMD', 'AI_Bundle', 'Ollama', 'ollama.exe'),
    local && path.join(local, 'Programs', 'Ollama', 'ollama.exe'),
  ].filter(Boolean);
  return candidates.find((p) => /ollama\.exe$/i.test(p) && fsSync.existsSync(p)) || '';
}

/** Variables OLLAMA_* de l'utilisateur, lues dans le registre (NEXUS a pu démarrer avant qu'elles soient posées). */
function userOllamaEnv() {
  if (process.platform !== 'win32') return Promise.resolve({});
  return new Promise((resolve) => {
    execFile('reg', ['query', 'HKCU\\Environment'], { windowsHide: true, timeout: 5000 }, (err, stdout) => {
      const env = {};
      if (!err) {
        for (const line of String(stdout).split(/\r?\n/)) {
          const m = line.match(/^\s+(OLLAMA_[A-Z0-9_]+)\s+REG_(?:EXPAND_)?SZ\s+(.*)$/);
          if (m) env[m[1]] = m[2].replace(/%([^%]+)%/g, (all, k) => process.env[k] ?? all);
        }
      }
      resolve(env);
    });
  });
}

let ollamaSpawner = spawnChild;
/** Tests seulement : remplace le lancement d'Ollama. */
export function setOllamaSpawnerForTests(fn) {
  ollamaSpawner = fn || spawnChild;
}

/** État pour la page : Ollama répond-il, NEXUS sait-il le lancer, l'a-t-il lancé ? */
export async function ollamaLaunchInfo() {
  return { canLaunch: Boolean(await ollamaExe()), launchedByNexus: Boolean(launched && launched.exitCode === null && !launched.signalCode) };
}

/**
 * « Lancer Ollama » : démarre `ollama.exe serve` en arrière-plan (sans fenêtre), à l'adresse qu'utilise NEXUS,
 * attend qu'il réponde (20 s au plus). Déjà en marche : rien n'est lancé.
 */
export async function startOllama({ remote = false, waitMs = 20000 } = {}) {
  if (remote) throw bad('Lancer Ollama ne marche que depuis ce PC (pas par Tailscale).', 403);
  if ((await localModels()).available) return { deja: true, ...(await localModels()) };
  if (launching) return launching;
  launching = (async () => {
    const exe = await ollamaExe();
    if (!exe) throw bad('Ollama introuvable sur cet ordinateur : lance l’appli Ollama toi-même, ou indique son chemin dans le réglage « ollamaExe ».', 404);
    const url = new URL(ollamaBase());
    const env = { ...process.env, ...(await userOllamaEnv()), OLLAMA_HOST: `${url.hostname}:${url.port || 11434}` };
    const child = ollamaSpawner(exe, ['serve'], { cwd: path.dirname(exe), env, windowsHide: true, stdio: 'ignore', shell: false });
    launched = child;
    child.on?.('exit', () => { if (launched === child) launched = null; });
    child.on?.('error', () => { if (launched === child) launched = null; });
    const until = Date.now() + waitMs;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 500));
      const list = await localModels();
      if (list.available) return { lance: true, pid: child.pid || 0, ...list };
      if (launched !== child) break;
    }
    if (launched === child) killTree(child);
    throw bad('Ollama a été lancé mais ne répond pas : lance l’appli Ollama toi-même.', 504);
  })();
  try {
    return await launching;
  } finally {
    launching = null;
  }
}

/**
 * IA locale de texte (version 1.9.0, fiche B4b) : Ollama doit répondre avant le lancement. S'il est arrêté,
 * NEXUS le lance comme « Lancer Ollama » (celui-là seul pourra être arrêté par NEXUS). Rend un message
 * d'erreur clair, ou '' si Ollama répond.
 */
export async function ensureOllamaForText() {
  if ((await localModels()).available) return '';
  try {
    await startOllama({});
    return '';
  } catch (err) {
    return err.message;
  }
}

/** « Arrêter Ollama » : seulement celui que NEXUS a lancé, jamais celui de l'utilisateur. */
export function stopOllama({ remote = false } = {}) {
  if (remote) throw bad('Arrêter Ollama ne marche que depuis ce PC (pas par Tailscale).', 403);
  if (!launched || launched.exitCode !== null || launched.signalCode) {
    throw bad('NEXUS n’a pas lancé d’Ollama : celui qui tourne est le tien, arrête-le depuis son appli si besoin.', 409);
  }
  const child = launched;
  launched = null;
  killTree(child);
  return { arrete: true };
}

/* ---------- Version 1.17.3 (lot B de l'audit) : légendes automatiques des photos d'entraînement de LoRA ---------- */

/**
 * Sans légende, le mot déclencheur « absorbe » aussi la tenue, le décor et la lumière des photos. L'IA locale (qui lit
 * les images) décrit ce qui VARIE d'une photo à l'autre et jamais ce que la LoRA doit apprendre. Tout reste sur ce PC.
 */
export const CAPTION_INSTRUCTIONS = {
  personne: 'Write a short training caption for this photo: one English sentence of 12 to 25 words. Describe ONLY the clothing, pose, action, setting, background, lighting and camera framing. Never describe the face, identity, age, ethnicity, hair, body shape or skin, and never guess who it is. Start directly with the description, no preamble.',
  objet: 'Write a short training caption for this photo: one English sentence of 12 to 25 words. Describe ONLY the setting, background, surface, lighting, camera angle and the other things around the main object. Do not describe the main object itself. Start directly with the description, no preamble.',
  style: 'Write a short training caption for this image: one English sentence of 12 to 25 words. Describe ONLY what is shown (subjects, place, composition, framing). Never describe the artistic style, medium, technique, colours or mood. Start directly with the description, no preamble.',
};

let captionerForTests = null;
export function setCaptionerForTests(fn) { captionerForTests = fn; }

/** Légende d'une photo (fichier PNG/JPEG) par le modèle local retenu ; le modèle reste chargé 2 min entre deux photos. */
export async function captionImage({ file, type = 'personne' }) {
  if (captionerForTests) return captionerForTests({ file, type });
  const list = await localModels();
  if (!list.available) throw bad(list.reason, 503);
  const name = list.rewriteModel;
  if (!name) throw bad('Aucun modèle local installé pour lire les images.', 503);
  const b64 = (await fsSync.promises.readFile(file)).toString('base64');
  const res = await fetch(`${ollamaBase()}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: name, prompt: CAPTION_INSTRUCTIONS[type] || CAPTION_INSTRUCTIONS.personne, images: [b64], stream: false, think: false, keep_alive: '2m', options: { temperature: 0.2, num_predict: 120 } }),
    signal: AbortSignal.timeout(120000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw bad(`Ollama a refusé la photo : ${String(data.error || res.status).slice(0, 200)}`, 502);
  return String(data.response || '').replace(/\s+/g, ' ').replace(/^["'«\s]+|["'»\s]+$/g, '').slice(0, 300);
}

/** Décharge le modèle local et attend que la carte soit rendue (30 s au plus). */
export async function unloadLocalModels() {
  if (captionerForTests) return;
  try {
    const ps = await fetch(`${ollamaBase()}/api/ps`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json());
    for (const m of ps.models || []) {
      await fetch(`${ollamaBase()}/api/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: m.name, keep_alive: 0 }), signal: AbortSignal.timeout(10000) }).catch(() => {});
    }
    for (let i = 0; i < 60; i++) {
      const now = await fetch(`${ollamaBase()}/api/ps`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json()).catch(() => ({ models: [] }));
      if (!(now.models || []).length) return;
      await new Promise((r) => setTimeout(r, 500));
    }
  } catch { /* Ollama arrêté : rien à décharger */ }
}
