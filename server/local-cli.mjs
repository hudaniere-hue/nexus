#!/usr/bin/env node
/**
 * IA locale (Ollama) vue par NEXUS comme une ligne de commande, à la manière de `claude -p` ou `agy --print` :
 * NEXUS la lance avec `node local-cli.mjs …`, lit sa sortie en direct, l'arrête au temps limite ou sur « Stop ».
 * Ainsi les missions, duels, relais, fils, l'historique et l'annulation marchent sans code à part.
 *
 * Options :
 *   --modele <nom Ollama>        le nom exact, ou « auto » (le plus adapté des modèles installés)
 *   --reflexion 0|1              mode réflexion (plus lent, souvent plus juste)
 *   --question-fichier <f>       la question (fichier lu puis effacé : pas de limite de longueur Windows)
 *   --session <uuid> [--reprendre]  conversation gardée dans data/local-sessions/<uuid>.json (fils)
 *   --joints <dossier>           fichiers joints : textes ajoutés à la question, images envoyées au modèle
 *   --dossier <dossier>          dossier du projet (annoncé ; lisible seulement avec --outils fichiers)
 *   --outils web,fichiers        option : recherche web + lecture de pages, lecture SEULE du projet et des joints
 *
 * Sans --outils, l'IA locale n'a ni Internet ni accès aux fichiers : elle ne voit que la question, le contexte et les joints.
 *
 * Version 1.9.0 de NEXUS. Particularités :
 *  - Ollama n'est plus lancé ici (processus détaché que NEXUS ne connaissait pas) : NEXUS le lance avant,
 *    comme « Lancer Ollama » (server/local-ai.mjs), et lui seul peut l'arrêter ;
 *  - chaque réponse finit par la mention « IA locale, à vérifier » (elle invente parfois noms et dates) ;
 *  - le modèle est déchargé de la carte graphique à la fin, pour la rendre au générateur d'images.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTool, toolDefinitions } from './local-tools.mjs';
import { suggestLocalModel } from '../public/js/models.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.NEXUS_DATA_DIR || path.join(HERE, '..', 'data');
const OLLAMA = (process.env.NEXUS_OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');
const SESSION_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TEXT_EXT = new Set(['.md', '.txt', '.json', '.csv', '.tsv', '.yaml', '.yml', '.xml', '.html', '.mjs', '.js', '.ts', '.py', '.log', '.srt']);
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const MAX_IMAGES = 8;
const MAX_TEXT_CHARS = 90000; // environ 25 000 jetons
const CTX_MIN = 8192;
const CTX_MAX = Number(process.env.NEXUS_LOCAL_CTX_MAX) || 32768;

const args = process.argv.slice(2);
const opt = (k, d = '') => { const i = args.indexOf(`--${k}`); return i < 0 ? d : args[i + 1]; };
const has = (k) => args.includes(`--${k}`);
const say = (t) => process.stderr.write(`[IA locale] ${t}\n`);
const fail = (t, code = 2) => { process.stderr.write(`[IA locale] ${t}\n`); process.exit(code); };

async function ping() {
  try {
    const r = await fetch(`${OLLAMA}/api/version`, { signal: AbortSignal.timeout(2500) });
    return r.ok;
  } catch {
    return false;
  }
}

/** Ollama doit déjà répondre : NEXUS le lance avant d'appeler ce script (server/local-ai.mjs). */
async function ensureServer() {
  if (await ping()) return;
  fail(`Ollama ne répond pas (${OLLAMA}). Lance-le (page Images, « Lancer Ollama », ou l'appli Ollama) puis réessaie.`);
}

/** Décharge le modèle de la carte graphique (pour le générateur d'images). Sans effet s'il n'est pas chargé. */
async function unload(model) {
  try {
    await fetch(`${OLLAMA}/api/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, keep_alive: 0 }), signal: AbortSignal.timeout(10000) });
  } catch { /* sans importance */ }
}

function readJoints(dir) {
  const texts = [];
  const images = [];
  if (!dir || !fs.existsSync(dir)) return { texts, images, skipped: [] };
  const skipped = [];
  let budget = MAX_TEXT_CHARS;
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    if (!fs.statSync(full).isFile()) continue;
    const ext = path.extname(name).toLowerCase();
    if (IMAGE_EXT.has(ext)) {
      if (images.length < MAX_IMAGES) images.push({ name, b64: fs.readFileSync(full).toString('base64') });
      else skipped.push(name);
    } else if (TEXT_EXT.has(ext)) {
      let t = fs.readFileSync(full, 'utf8');
      if (t.length > budget) { t = `${t.slice(0, Math.max(0, budget))}\n[… fichier coupé : trop long pour l'IA locale]`; }
      budget -= t.length;
      texts.push({ name, text: t });
    } else {
      skipped.push(name);
    }
  }
  return { texts, images, skipped };
}

const systemPrompt = (outils = []) => `Tu es une IA qui tourne en local sur le PC de l'utilisateur (via Ollama), appelée par NEXUS.
${outils.length
    ? `Tu as des outils : ${outils.includes('web') ? 'chercher_web et lire_page pour le web ; ' : ''}${outils.includes('fichiers') ? 'lister_dossier, lire_fichier et chercher_dans_fichiers pour lire (sans rien modifier) le dossier du projet ; ' : ''}sers-t'en dès qu'une réponse en dépend, puis cite précisément ce que tu as lu (adresse ou fichier et ligne).`
    : "Tu n'as ni Internet ni accès aux fichiers : tu ne vois que le message, le contexte et les fichiers joints qu'on te donne."}
Réponds en français, directement. Ne prétends jamais avoir consulté une source que tu n'as pas sous les yeux.
Si tu ne sais pas ou si tu lis mal une image, dis-le clairement plutôt que d'inventer (noms, dates, cotes, citations).`;

async function main() {
  let model = opt('modele');
  if (!model) fail('Modèle manquant (--modele).');
  let think = opt('reflexion', '0') === '1';
  const qFile = opt('question-fichier');
  if (!qFile || !fs.existsSync(qFile)) fail('Question introuvable.');
  const question = fs.readFileSync(qFile, 'utf8');
  try { fs.unlinkSync(qFile); } catch { /* déjà effacé */ }
  // Questions jamais lues (simulation, lancement refusé…) : effacées au bout de 6 h.
  try {
    const tmp = path.dirname(qFile);
    for (const f of fs.readdirSync(tmp)) {
      const full = path.join(tmp, f);
      if (/^local-q-[0-9a-f]+\.txt$/.test(f) && Date.now() - fs.statSync(full).mtimeMs > 6 * 3600 * 1000) fs.unlinkSync(full);
    }
  } catch { /* sans importance */ }

  const sessionId = opt('session');
  if (sessionId && !SESSION_RE.test(sessionId)) fail('Identifiant de session invalide.');
  const sessionsDir = path.join(DATA_DIR, 'local-sessions');
  const sessionFile = sessionId ? path.join(sessionsDir, `${sessionId}.json`) : '';
  let history = [];
  if (sessionFile && has('reprendre') && fs.existsSync(sessionFile)) {
    try { history = JSON.parse(fs.readFileSync(sessionFile, 'utf8')).messages || []; } catch { history = []; }
  }

  await ensureServer();
  const tags = await fetch(`${OLLAMA}/api/tags`).then((r) => r.json()).catch(() => ({ models: [] }));
  if (model === 'auto') {
    model = suggestLocalModel((tags.models || []).filter((m) => m.name && !/embed/i.test(m.name)).map((m) => ({ name: m.name, sizeGo: (Number(m.size) || 0) / 1e9 })).sort((a, b) => a.sizeGo - b.sizeGo));
    if (!model) fail('Aucun modèle installé dans Ollama : installe-en un (ollama pull <nom>, choix sur ollama.com).');
  }
  if (!(tags.models || []).some((m) => m.name === model || m.model === model)) {
    fail(`Le modèle « ${model} » n'est pas installé sur ce PC. Installe-le avec : ollama pull ${model}`);
  }

  const { texts, images, skipped } = readJoints(opt('joints'));
  let content = question;
  if (texts.length) {
    content += `\n\n=== Fichiers joints (texte) ===\n${texts.map((t) => `--- ${t.name} ---\n${t.text}`).join('\n\n')}`;
  }
  if (images.length) content += `\n\n(${images.length} image(s) jointe(s) : ${images.map((i) => i.name).join(', ')})`;
  const dossier = opt('dossier');
  const outils = opt('outils').split(',').map((s) => s.trim()).filter((s) => ['web', 'fichiers'].includes(s));
  const roots = outils.includes('fichiers') ? [dossier, opt('joints')].filter((d) => d && fs.existsSync(d)) : [];
  if (dossier && !roots.length) content += `\n\n(Dossier du projet : ${dossier}. Tu ne peux pas l'ouvrir : demande qu'on te colle ce dont tu as besoin.)`;
  if (roots.length) content += `\n\n(Tu peux lire, sans rien modifier, le dossier du projet${opt('joints') ? ' et les fichiers joints' : ''} avec tes outils : lister_dossier, lire_fichier, chercher_dans_fichiers.)`;
  if (outils.includes('web')) content += '\n\n(Tu peux chercher sur le web avec chercher_web puis lire_page. Cite l’adresse exacte de chaque page que tu as réellement lue ; n’invente jamais une source.)';
  if (skipped.length) say(`fichiers ignorés (format non lu ou trop d'images) : ${skipped.join(', ')}`);

  // Fil long : on oublie les plus vieux échanges pour tenir dans la mémoire du modèle.
  const budget = CTX_MAX * 3 - 12000 - content.length;
  while (history.length > 2 && history.reduce((n, m) => n + String(m.content).length, 0) > budget) history.splice(0, 2);
  const messages = [{ role: 'system', content: systemPrompt(outils) }, ...history, { role: 'user', content, ...(images.length ? { images: images.map((i) => i.b64) } : {}) }];
  const chars = messages.reduce((n, m) => n + String(m.content).length, 0);
  const numCtx = Math.min(CTX_MAX, Math.max(outils.length ? 24576 : CTX_MIN, Math.ceil((chars / 3 + images.length * 1500 + 6000) / 1024) * 1024));
  say(`modèle ${model}${think ? ' (réflexion)' : ''}, contexte ${numCtx} jetons${images.length ? `, ${images.length} image(s)` : ''}`);

  const controller = new AbortController();
  const stop = () => { controller.abort(); unload(model).finally(() => process.exit(130)); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);

  const tools = toolDefinitions(outils);
  if (tools.length) say(`outils : ${tools.map((t) => t.function.name).join(', ')}`);
  // Un tour = une réponse du modèle ; s'il appelle des outils, on les exécute et on relance (12 tours au plus).
  async function round(msgs, withTools) {
    const ask = () => fetch(`${OLLAMA}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({ model, messages: msgs, stream: true, think, keep_alive: '3m', ...(withTools && tools.length ? { tools } : {}), options: { num_ctx: numCtx, temperature: think ? 0.6 : 0.3 } }),
    }).catch((err) => fail(`Ollama injoignable : ${err.message}`));
    let res = await ask();
    if (!res.ok) {
      const why = (await res.text()).slice(0, 300);
      // Tous les modèles ne savent pas réfléchir, ni se servir d'outils : on refait sans, en le disant.
      if (/does not support thinking/i.test(why) && think) { say('ce modèle ne sait pas réfléchir : réponse directe.'); think = false; res = await ask(); }
      else if (/does not support tools/i.test(why) && withTools && tools.length) { say('ce modèle ne sait pas se servir d’outils : réponse sans outils.'); withTools = false; res = await ask(); }
      else fail(`Ollama a refusé la demande (${res.status}) : ${why}`);
      if (!res.ok) fail(`Ollama a refusé la demande (${res.status}) : ${(await res.text()).slice(0, 300)}`);
    }
    let text = '';
    const calls = [];
    let thinkingShown = false;
    let last = null;
    const decoder = new TextDecoder();
    let pending = '';
    for await (const chunk of res.body) {
      pending += decoder.decode(chunk, { stream: true });
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        let j;
        try { j = JSON.parse(line); } catch { continue; }
        if (j.error) fail(`Erreur d'Ollama : ${j.error}`);
        if (j.message?.thinking && !thinkingShown) { say('réflexion en cours…'); thinkingShown = true; }
        if (j.message?.content) { text += j.message.content; process.stdout.write(j.message.content); }
        if (j.message?.tool_calls) calls.push(...j.message.tool_calls);
        if (j.done) last = j;
      }
    }
    return { text, calls, last };
  }

  let answer = '';
  let last = null;
  const convo = [...messages];
  const MAX_ROUNDS = 12;
  for (let n = 1; ; n++) {
    const r = await round(convo, n < MAX_ROUNDS);
    answer += r.text;
    last = r.last;
    if (!r.calls.length) break;
    convo.push({ role: 'assistant', content: r.text, tool_calls: r.calls });
    for (const c of r.calls) {
      const name = c.function?.name;
      const args = c.function?.arguments || {};
      say(`outil ${name}(${JSON.stringify(args).slice(0, 160)})`);
      const out = await runTool(name, args, { roots });
      convo.push({ role: 'tool', tool_name: name, content: String(out) });
    }
    if (r.text) process.stdout.write('\n');
  }
  await unload(model);
  if (last?.eval_count && last?.eval_duration) {
    say(`${last.eval_count} jetons écrits, ${(last.eval_count / (last.eval_duration / 1e9)).toFixed(1)} jetons/s`);
  }
  if (!answer.trim()) fail('Réponse vide du modèle.', 3);
  // Mention demandée par l'audit (fiche B4b) : sur chaque réponse, dans le texte même (fil, historique, outils).
  process.stdout.write(`\n— IA locale (${model}), à vérifier : elle peut se tromper sur les noms, les dates et les citations.\n`);

  if (sessionFile) {
    fs.mkdirSync(sessionsDir, { recursive: true });
    // Les images ne sont pas gardées dans l'historique (seulement leur mention dans le texte).
    const kept = [...history, { role: 'user', content }, { role: 'assistant', content: answer }];
    fs.writeFileSync(sessionFile, JSON.stringify({ model, updatedAt: new Date().toISOString(), messages: kept }, null, 1));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => fail(`Erreur : ${err?.message || err}`));
}
