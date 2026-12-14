#!/usr/bin/env node
/**
 * demander.mjs — envoyer une question (+ contexte + fichiers joints) à une IA via NEXUS, depuis un terminal.
 * Fait pour que Claude Code (ou toi) puisse demander un second avis à Gemini ou à Claude en
 * transmettant le contexte utile. L'échange passe par le serveur NEXUS déjà lancé : il apparaît
 * dans l'historique, avec les mêmes protections (mode plan par défaut, modèles du catalogue).
 *
 * Exemples :
 *   node outils/demander.mjs --agent agy --machine portable --modele gemini-4-neon --effort low \
 *        --question "Que penses-tu de ce plan ?" --contexte-fichier resume.txt --joindre plan.md
 *   node outils/demander.mjs --agent claude --modele claude-sonnet-5-5 --question-fichier q.txt
 *
 * Options :
 *   --agent agy|claude|local     IA à interroger (défaut : agy ; local = IA locale Ollama, sans quota, à vérifier)
 *   --machine <id|alias|nom>     local (défaut), ou un PC de la flotte (id, alias SSH ou nom)
 *   --modele <id>                modèle du catalogue (défaut : celui des Préférences)
 *   --effort low|medium|high|xhigh|max
 *   --mode plan|accept-edits|auto   (défaut : plan, lecture seule)
 *   --dossier <chemin>           dossier de travail de l'IA (obligatoire pour accept-edits/auto sur ce PC :
 *                                c'est là qu'elle crée et modifie les fichiers)
 *   --question "<texte>" | --question-fichier <f>
 *   --contexte "<texte>" | --contexte-fichier <f>
 *   --joindre <f1> [f2 ...]      fichiers joints (10 max, 20 Mo au total)
 *   --titre "<texte>"            titre dans l'historique NEXUS
 *   --port <n>                   port de NEXUS (défaut : NEXUS_PORT ou 4242)
 *   --delai <s>                  temps laissé à l'IA (15 à 1800 s ; défaut : celui des Préférences)
 *   --attente <s>                limite d'attente de la réponse (défaut : 600)
 *   --artefacts                  Gemini peut faire un plan / un artefact (fichier) : rapporté à la fin
 *   --simulation                 n'appelle aucune IA, montre la commande
 *
 * File d'attente (vague 4) : NEXUS fait passer deux Gemini à la fois au plus, dont un seul long (effort high
 * ou plus). Une demande de trop attend son tour ; l'outil le dit et ne compte pas cette attente dans --attente.
 * Si le quota de Gemini est épuisé, la file se met en pause jusqu'à la remise à zéro : préférer alors --agent claude.
 *
 * Sortie : les réponses sur la sortie standard. Code de sortie 0 si tout a réussi, 1 sinon.
 */
import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  const opts = { joindre: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`Argument inattendu : ${a}`);
    const key = a.slice(2);
    if (key === 'simulation') { opts.simulation = true; continue; }
    if (key === 'artefacts') { opts.artefacts = true; continue; }
    if (key === 'joindre') {
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) opts.joindre.push(argv[++i]);
      continue;
    }
    if (i + 1 >= argv.length) throw new Error(`Valeur manquante pour ${a}`);
    opts[key] = argv[++i];
  }
  return opts;
}

function readText(file) {
  return fs.readFileSync(path.resolve(file), 'utf8');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const port = Number(opts.port || process.env.NEXUS_PORT || 4242);
  const base = `http://127.0.0.1:${port}`;
  const question = opts['question-fichier'] ? readText(opts['question-fichier']) : opts.question;
  if (!question || !question.trim()) throw new Error('Il faut --question ou --question-fichier.');
  const context = opts['contexte-fichier'] ? readText(opts['contexte-fichier']) : (opts.contexte || '');
  const attachments = opts.joindre.map((f) => ({ name: path.basename(f), b64: fs.readFileSync(path.resolve(f)).toString('base64') }));

  const call = async (route, init = {}) => {
    const res = await fetch(base + route, { ...init, headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Nexus-Client': 'claude-code', ...(init.headers || {}) } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`NEXUS a répondu ${res.status} : ${body.error || JSON.stringify(body)}`);
    return body;
  };

  let state;
  try {
    state = await call('/api/state');
  } catch (err) {
    throw new Error(`NEXUS ne répond pas sur le port ${port} (lancé ?) : ${err.message}`);
  }
  const wanted = String(opts.machine || 'local').toLowerCase();
  const node = (state.nodes || []).find((n) => [n.id, n.sshAlias, n.name].some((v) => String(v || '').toLowerCase() === wanted))
    || (wanted === 'local' ? (state.nodes || []).find((n) => n.type === 'local') : null);
  if (!node) {
    throw new Error(`Machine inconnue : ${opts.machine}. Machines : ${(state.nodes || []).map((n) => `${n.id} (${n.name})`).join(', ')}`);
  }

  const agent = ['claude', 'local'].includes(opts.agent) ? opts.agent : 'agy';
  // Dossier de travail : sans lui, une IA qui écrit sur ce PC le ferait dans le dossier de NEXUS.
  let workDir = '';
  if (opts.dossier) {
    workDir = node.type === 'ssh' ? String(opts.dossier) : path.resolve(opts.dossier);
    if (node.type !== 'ssh' && !(fs.existsSync(workDir) && fs.statSync(workDir).isDirectory())) throw new Error(`Dossier introuvable : ${workDir}`);
  }
  if (['accept-edits', 'auto'].includes(opts.mode) && node.type !== 'ssh' && !workDir) {
    throw new Error(`--mode ${opts.mode} : donne --dossier <chemin>, le dossier où l'IA peut écrire.`);
  }
  const payload = {
    title: opts.titre || `Demande depuis le terminal : ${question.trim().slice(0, 50)}`,
    prompt: question.trim(),
    context,
    attachments,
    agent,
    nodeId: node.id,
    mode: opts.mode || 'plan',
    ...(workDir ? { cwd: workDir } : {}),
    dryRun: Boolean(opts.simulation),
    directAnswer: !opts.artefacts,
  };
  if (opts.modele !== undefined) payload.model = opts.modele;
  if (opts.effort) payload.effort = opts.effort;
  else if (agent === 'local') payload.effort = 'low'; // IA locale : « Rapide » (sans réflexion) par défaut, le plus juste en lecture d'actes
  if (opts.delai) payload.timeoutSec = Number(opts.delai);

  const run = await call('/api/run/mission', { method: 'POST', body: JSON.stringify(payload) });
  process.stderr.write(`[NEXUS] ${run.entries?.[0]?.label || agent} — exécution ${run.id}\n`);

  let limit = Date.now() + Number(opts.attente || 600) * 1000;
  let final = run;
  let toldQueue = false;
  while (final.status === 'running' || final.status === 'queued') {
    // File d'attente de NEXUS (2 Gemini à la fois au plus, dont un seul long) : l'attente n'est pas comptée.
    if (final.status === 'queued') {
      if (!toldQueue) process.stderr.write('[NEXUS] En file d’attente : la demande partira à son tour (cette attente ne compte pas dans --attente). Voir la page « File et quota ».\n');
      toldQueue = true;
      limit += 2000;
    } else if (toldQueue) {
      process.stderr.write('[NEXUS] La demande est partie.\n');
      toldQueue = false;
    }
    if (Date.now() > limit) throw new Error(`Pas de réponse après ${opts.attente || 600} s (exécution ${run.id} toujours en cours dans NEXUS).`);
    await new Promise((r) => setTimeout(r, 2000));
    final = await call(`/api/runs/${encodeURIComponent(run.id)}`);
  }

  const good = (status) => status === 'success' || status === 'dry-run';
  let ok = good(final.status);
  for (const e of final.entries || []) {
    process.stdout.write(`===== ${e.label} — ${e.status} (${Math.round((e.durationMs || 0) / 1000)} s) =====\n`);
    if (opts.simulation) process.stdout.write(`${e.displayCommand}\n`);
    process.stdout.write(`${(e.stdout || '').trim()}\n`);
    if (!good(e.status)) {
      ok = false;
      if (e.stderr) process.stdout.write(`[erreurs]\n${e.stderr.trim()}\n`);
    }
  }
  process.exitCode = ok ? 0 : 1;
}

main().catch((err) => {
  process.stderr.write(`[demander] ${err.message}\n`);
  process.exitCode = 1;
});
