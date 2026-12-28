#!/usr/bin/env node
/**
 * nexus.mjs — l'outil durable de Claude Code pour piloter NEXUS depuis un terminal (audit, fiche D6).
 * Tout passe par le serveur NEXUS déjà lancé : ce que fait l'outil apparaît dans la page, avec la mention
 * « lancé par Claude Code ». À lire au lieu de relire le code : `node outils/nexus.mjs aide`.
 *
 * Aucune dépendance. Port : --port, sinon NEXUS_PORT, sinon 4242.
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const AIDE = `NEXUS en ligne de commande (pour Claude Code). Le serveur NEXUS doit tourner.

  node outils/nexus.mjs <commande> [options]

Où en est-on
  notes retenir <projet> --titre "..." --texte "..." --auteur "..."    retenir selon le mode du projet
  notes relier <projet> --version <id> --cible <projet> --vers <version>   relier deux fiches partagées
  notes lister <projet>                  références approuvées seulement
  notes chercher <projet> --mot "..."    extrait des versions approuvées
  notes lire <projet> --version <id>     copie approuvée
  notes proposer <projet> --titre "..." --texte "..."   soumettre une nouvelle note
  notes completer <projet> --version <id> --texte "..." proposer un ajout
  ici [--dossier <chemin>]        détecte le projet NEXUS du dossier courant et affiche son contexte + commandes
  accueil                         ce qui attend l'utilisateur, ce qui tourne, l'état des projets
  quota                           quotas de Gemini, Codex et Claude Code, sans lancer d'IA
  file                            file d'attente : ce qui tourne, ce qui attend, pause éventuelle
  projets                         liste des projets (id, nom, état en une ligne)

Projets
  projet etat <id>                affiche l'état et le journal récent du projet
  projet etat <id> --ecrire <f> --version <v> [--forcer]
                                  remplace l'état par le contenu du fichier (« - » : entrée standard)
                                  --version : celle affichée par « projet etat <id> ». Refusé si l'état a changé
                                  depuis : relire, reporter son changement, recommencer (jamais deux IA l'une sur l'autre)
                                  forme attendue : « ## Où on en est » puis « ## Prochaines étapes »
                                  (lance le contrôle de confidentialité du projet s'il en a un ; --forcer après accord)
  projet versions <id> [--lire <nom>]
                                  les 20 dernières versions de l'état (pour retrouver un passage effacé)
  projet consigner <id> --texte "…" | --fichier <f> [--fil <id>] [--auteur <nom>] [--forcer]
                                  ajoute une entrée datée au journal (fait, trouvé, reste à faire, pièges)
  projet journal <id> [--n 20|all] [--chercher "<mot>"]
                                  lit le journal du projet avec pagination et recherche insensible aux accents
  projet reponses <id> [--lire <nom>]
                                  liste ou lit les réponses gardées dans le projet
  projet pistes <id> [--etat a_demander|archive_en_ligne|a_verifier|bloque|resolue] [--priorite haute|moyenne|basse]
                  [--branche <saga>] [--id <piste>]
                                  pistes de recherche du projet (son leads.json, lecture seule ; sans --etat : les ouvertes)
  projet actions <id>             les actions du projet (data/projets/<id>/actions.json) et leur dernier résultat
  projet action <id> <action> [--confirme] [--attente <s>]
                                  lance une action, attend sa fin et affiche sa sortie ; --confirme
                                  obligatoire pour une action qui modifie des fichiers. Action « fond » :
                                  lancée en travail de fond, rend son identifiant aussitôt (voir « fond »)

Travaux de fond (actions « fond » : tournent hors de NEXUS, survivent à son redémarrage)
  fond liste [--projet <id>]      en cours et 10 derniers
  fond journal <id> [--lignes N] [--suivre]
                                  fin du journal (40 lignes) ; --suivre : relit toutes les 3 s jusqu'à la fin
  fond arreter <id>               arrête la commande et ce qu'elle a lancé (le journal est gardé)

Conversations (fils)
  fil liste [--projet <id>]       les conversations, les plus récentes d'abord
  fil lire <id> [--dernier]       tous les messages, ou seulement la dernière réponse d'une IA
  fil creer --question "…" | --question-fichier <f>
            [--projet <id>] [--agent agy|claude] [--modele <id>] [--effort low|medium|high|xhigh|max]
            [--titre "…"] [--joindre <f1> <f2> …] [--accord] [--cle <texte>] [--attendre]
                                  une conversation avec UNE IA (défaut : agy, gemini-4-neon, medium)
                                  --accord : Claude demande l'accord de l'utilisateur dans la page
                                  --cle : anti-doublon ; sans elle, la clé est tirée du projet, de l'IA et
                                  de la question : relancer la même commande dans les 24 h rend la
                                  conversation déjà créée au lieu d'en ouvrir une seconde
  fil tour <id> --texte "…" | --fichier <f> [--effort …] [--cible a|b] [--modifier] [--attendre]
                                  envoie la suite à l'IA de la conversation
                                  --modifier : pendant CE tour seulement, l'IA modifie les fichiers du dossier
                                  du projet de la conversation (accord de l'utilisateur d'abord ; refusé sans
                                  projet sur ce PC ou pour un projet réglé « édition : aucune »)
  fil avis <id> [--agent agy|claude] [--effort …] [--relire] [--texte "…"] [--attendre]
                                  ajoute une deuxième IA : son avis, ou (--relire) une relecture
  fil reflexion <id> [--message <id>]   réflexion de Gemini pour une réponse (la dernière par défaut ; Gemini sur ce PC)
  fil attendre <id> [--attente <s>]
                                  attend la fin du tour en cours et affiche la réponse (défaut 1800 s ;
                                  le temps passé dans la file d'attente n'est pas compté)

IA locale (Ollama, carte graphique de ce PC, sans quota ; réponses À VÉRIFIER : elle invente parfois noms et dates)
  local demander --question "…" | --question-fichier <f> [--modele <nom Ollama>] [--reflexion]
                 [--projet <id>] [--contexte <f>] [--joindre <f1> …] [--outils web,fichiers] [--attente <s>]
                                  une demande à l'IA locale par NEXUS (visible dans la page, une à la fois,
                                  refusée si une image ou un entraînement occupe la carte) ; affiche la réponse
  fil creer … --agent local [--outils web,fichiers] et fil avis … --agent local marchent aussi.

Lots pour l'appli Gemini
  lot liste [--etat <état>]       états : a-classer, prepare, envoye, recu, verifie, integre
  lot scanner                     relit le dossier des lots (inscrit les nouveaux dossiers « à classer »)
  lot inscrire <dossier> [--id <ID>] [--projet <id>] [--titre "…"] [--piste "…"] [--etat prepare]
                                  inscrit un dossier placé sous la racine des lots
  lot etat <ID> [--etat <état>] [--paquets 1,2,3] [--notes "…"] [--projet <id>]
                                  sans option : affiche le lot ; sinon le met à jour (changement tracé)
  lot preparer --id <ID> --titre "…" [--projet <id>] [--images <dossier>] --consigne <fichier.json>
               [--parpaquet 10] [--piste "…"] [--essai]
                                  crée le dossier du lot (création seulement : refus s'il existe), y COPIE
                                  les images par paquets, écrit consigne.md, inscrit le lot « prepare ».
                                  consigne.json : { "source", "contexte", "cherche" (obligatoire), "format",
                                  "synthese", "regles" (vide : règles par défaut) }. --essai : montre tout,
                                  n'écrit rien. Jamais depuis Tailscale.

Livrables (F10, dans NEXUS et l’Atelier T3 : rapports Markdown/Mermaid/Chart.js, visuels HTML, SVG, images, lots Gemini)
  presenter --titre "…" [--fichier <f> | --texte "…" | --stdin | --lot <ID>] [--format md|html|svg|image|texte]
            [--projet <id>] [--resume "…"] [--auteur <nom>] [--epingle]
            [--parent <ap-id>] [--fil <id> --origine nexus|t3] [--tour <id>] [--environnement <id>]
            [--projet-t3 <id>] [--message <id>] [--piece <id>] [--cote A|B]
                                  --parent ajoute une version à la plus récente, dans le même projet
                                  envoie un rapport, un visuel ou un lot d'images (--lot) dans Livrables
                                  (en HTML, /vendor/chart.umd.min.js et /vendor/mermaid.min.js sont disponibles hors-ligne ;
                                  en Markdown, les blocs \`\`\`mermaid et \`\`\`chart (JSON Chart.js) sont rendus directement)
  apercu envoyer …                même commande que « presenter »
  apercu liste [--projet <id>] [--fil <id>] [--document <ap-id>] [--offset <n>] [--limit <n>]
                                  liste les versions récentes, les annotations et la validation
  apercu notes <id>               lit les annotations laissées sur cette version
  apercu supprimer <id> [--version <majLe>]    supprime une version si elle n’est plus protégée

À savoir
  - File d'attente : deux Gemini (Antigravity) à la fois au plus, dont un seul long (effort high ou plus).
    Une demande de trop attend son tour. Quota épuisé : la file est en pause jusqu'à la remise à zéro ;
    passer alors par --agent claude.
  - Gemini Drive piloté : outils/fil-gemini.mjs. Second avis ponctuel sans conversation : outils/demander.mjs.
  - Code de sortie : 0 si tout a réussi, 1 sinon. Les réponses sortent sur la sortie standard.
`;

function parse(argv) {
  const words = [];
  const opts = { joindre: [] };
  const flags = new Set(['attendre', 'accord', 'relire', 'dernier', 'json', 'confirme', 'essai', 'suivre', 'forcer', 'modifier', 'stdin', 'epingle']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { words.push(a); continue; }
    const key = a.slice(2);
    if (flags.has(key)) { opts[key] = true; continue; }
    if (key === 'joindre') {
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) opts.joindre.push(argv[++i]);
      continue;
    }
    if (i + 1 >= argv.length) throw new Error(`Valeur manquante pour ${a}`);
    opts[key] = argv[++i];
  }
  return { words, opts };
}

const readText = (file) => (file === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(path.resolve(file), 'utf8'));
// Ne renvoie rien : `show()` (option --json) s'en sert pour savoir que le JSON est déjà affiché.
const out = (text) => { process.stdout.write(`${text}\n`); };
const info = (text) => process.stderr.write(`[NEXUS] ${text}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const need = (value, what) => { if (!value) throw new Error(`Il manque ${what}. Voir : node outils/nexus.mjs aide`); return value; };
const day = (iso) => (iso ? new Date(iso).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');
const agentName = (p) => (p ? `${p.agent === 'claude' ? 'Claude' : p.agent === 'agy' ? 'Gemini' : p.agent === 'local' ? 'IA locale' : p.agent}${p.effort ? ` (${p.effort})` : ''}` : '');
/** IA locale : outils permis (--outils web,fichiers), coupés par défaut. */
const localToolsOf = (v) => String(v || '').split(',').map((s) => s.trim()).filter((s) => s === 'web' || s === 'fichiers');

async function main() {
  const { words, opts } = parse(process.argv.slice(2));
  const [cmd, sub, arg] = words;
  if (!cmd || cmd === 'aide' || cmd === 'help' || opts.help) return out(AIDE);
  const base = `http://127.0.0.1:${Number(opts.port || process.env.NEXUS_PORT || 4242)}`;
  const call = async (route, init = {}) => {
    let res;
    try {
      res = await fetch(base + route, { ...init, headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Nexus-Client': 'claude-code', ...(init.headers || {}) } });
    } catch (err) {
      throw new Error(`NEXUS ne répond pas sur ${base} (${err.cause?.code || err.message}) : est-il lancé ?`);
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(`NEXUS a répondu ${res.status} : ${body.error || JSON.stringify(body)}`), { code: body.code || '', detail: body.error || '' });
    return body;
  };
  const post = (route, body) => call(route, { method: 'POST', body: JSON.stringify(body || {}) });
  const put = (route, body) => call(route, { method: 'PUT', body: JSON.stringify(body || {}) });
  const show = (data) => (opts.json ? out(JSON.stringify(data, null, 2)) : null);
  const scriptPath = fileURLToPath(import.meta.url);
  // Un terminal externe peut appeler le Node embarqué sans hériter de l’environnement du lanceur.
  const nodeBin = process.platform === 'darwin' ? JSON.stringify(process.execPath) : 'node';
  if (cmd === 'notes') {
    const identity = await call('/api/health');
    if(identity.notes!==1)throw Error('Les outils de notes ne sont pas disponibles sur cette installation.');
    if(!['lister','lire','chercher','proposer','retenir','completer','relier'].includes(sub))throw Error('Action notes inconnue.');
    const payload={ projectId: need(arg,'le projet NEXUS'), action: sub,author:opts.auteur||'IA' };
    if (sub==='chercher') payload.query=need(opts.mot,'--mot');
    if (['lire','completer','relier'].includes(sub)) payload.version=need(opts.version,'--version');
    if (sub==='relier'){payload.targetId=need(opts.cible,'--cible');payload.targetVersion=need(opts.vers,'--vers');}
    if (['proposer','retenir'].includes(sub)) payload.title=need(opts.titre,'--titre');
    if (['proposer','retenir','completer'].includes(sub)) payload.text=opts.fichier ? readText(opts.fichier) : opts.texte==='-' || opts.stdin ? readText('-') : need(opts.texte,'--texte');
    const { ticket } = await post('/api/notes/session', { projectId: payload.projectId, cwd: process.cwd() });
    return out(JSON.stringify(await post('/api/notes/outil', { ...payload, ticket }),null,2));
  }
  const portFlag = opts.port || process.env.NEXUS_PORT ? `--port ${Number(opts.port || process.env.NEXUS_PORT)} ` : '';

  /** Normalise un chemin pour comparer dossier courant et chemin projet (insensible à la casse sous Windows). */
  const normPath = (p) => {
    const resolved = path.resolve(String(p || '')).replace(/[\\/]+$/, '');
    if (process.platform === 'darwin' && resolved) {
      // /var et /private/var, accents composés et décomposés des volumes Mac.
      try { return fs.realpathSync.native(resolved); } catch { /* dossier indisponible */ }
    }
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  const isInsidePath = (root, target) => {
    const r = normPath(root);
    const t = normPath(target);
    return t === r || t.startsWith(`${r}${path.sep}`);
  };

  /** Dossier principal d'un dépôt Git quand on est dans une de ses copies de travail (T3 en crée ailleurs), sinon ''. */
  const mainCheckout = (dir) => {
    const r = spawnSync('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    const common = r.status === 0 ? r.stdout.trim() : '';
    return /[\\/]\.git$/.test(common) ? path.resolve(common, '..') : '';
  };

  /** Qui écrit au journal : --auteur, sinon Claude Code s'il se reconnaît, sinon « IA » (mieux qu'une fausse signature). */
  const author = () => opts.auteur || (process.env.CLAUDECODE ? 'Claude Code' : 'IA (sans nom : ajoute --auteur)');

  /** Écrit par NEXUS, qui contrôle la confidentialité lui-même. Refus : message clair, rien n'est écrit. */
  const writeChecked = async (send) => {
    try {
      return await send({ ...(opts.forcer ? { force: true } : {}) });
    } catch (err) {
      if (err.code === 'confidentialite') {
        throw new Error(`Alerte du contrôle de confidentialité. ${err.detail}\nMontre le texte à l’utilisateur, puis relance avec --forcer seulement après son accord.`);
      }
      throw err;
    }
  };

  /** Attend la fin du tour en cours d'une conversation, puis affiche la dernière réponse. */
  const waitThread = async (id) => {
    let limit = Date.now() + Number(opts.attente || 1800) * 1000;
    let told = false;
    for (;;) {
      const row = (await call('/api/threads')).find((t) => t.id === id);
      if (!row) throw new Error('Conversation introuvable.');
      if (row.status !== 'running') break;
      if (row.queued) {
        if (!told) info(`En file d'attente${row.queueAhead ? ` (${row.queueAhead} demande(s) devant)` : ''} : le tour partira seul, cette attente n'est pas comptée.`);
        told = true;
        limit += 3000;
      } else if (told) { info('Le tour est parti.'); told = false; }
      if (row.driveWaiting && !told) { info('Gemini Drive : à l’utilisateur de lancer Gemini dans Google Drive.'); told = true; }
      if (Date.now() > limit) throw new Error(`Pas de réponse après ${opts.attente || 1800} s : le tour continue dans NEXUS (« fil attendre ${id} » pour reprendre l'attente).`);
      await sleep(3000);
    }
    const thread = await call(`/api/threads/${encodeURIComponent(id)}`);
    const last = [...thread.messages].reverse().find((m) => m.author === 'a' || m.author === 'b');
    info(`Conversation ${id} : ${thread.status}${thread.lastNote ? ` — ${thread.lastNote}` : ''}`);
    if (last) out(last.text || '');
    return Boolean(last) && last.status !== 'error' && thread.status !== 'error';
  };

  if (cmd === 'ici') {
    const cwd = path.resolve(opts.dossier || process.cwd());
    const st = await call('/api/state');
    const locals = (st.projects || []).filter((p) => (!p.nodeId || p.nodeId === 'local') && p.path);
    // Choisit le projet local le plus spécifique (chemin le plus long) contenant le dossier courant.
    const projectOf = (dir) => locals
      .filter((p) => isInsidePath(p.path, dir))
      .sort((a, b) => b.path.length - a.path.length)[0] || null;
    let match = projectOf(cwd);
    if (!match) {
      const main = mainCheckout(cwd);
      if (main) match = projectOf(main);
    }
    if (!match) {
      if (show({ found: false, cwd }) === undefined) return;
      return out('Hors projet NEXUS.');
    }
    const [ctxData, projState] = await Promise.all([
      call(`/api/projects/${encodeURIComponent(match.id)}/context`),
      call(`/api/projects/${encodeURIComponent(match.id)}/state`),
    ]);
    const payload = {
      found: true,
      cwd,
      project: { id: match.id, name: match.name, path: match.path, tag: match.tag || '', privacyCheck: match.privacyCheck || null },
      context: ctxData,
      state: { etat: projState.etat, version: projState.version, etatVide: projState.etatVide, updatedAt: projState.updatedAt, journal: (projState.journal || []).slice(0, 5), journalTotal: projState.journalTotal || 0 },
    };
    if (show(payload) === undefined) return;
    out(`Projet NEXUS : ${match.name} (id : ${match.id})`);
    out(`Dossier : ${match.path}`);
    if (match.privacyCheck?.script) {
      out(`Contrôle de confidentialité actif : ${match.privacyCheck.label || match.privacyCheck.script} (vérifié automatiquement avant écriture)`);
    }
    out('');
    out('--- Contexte projet ---');
    out(ctxData.preview || '(pas encore d’état, de consignes ni de fichiers de contexte)');
    out('');
    if (ctxData.tools) {
      out(ctxData.tools);
    } else {
      const maxLines = projState.limits?.stateLines || 40;
      const maxChars = projState.limits?.stateChars || 4000;
      out('--- Mise à jour NEXUS (en fin de tâche significative) ---');
      out(`1. Relire l’état actuel et sa version : ${nodeBin} "${scriptPath}" ${portFlag}projet etat ${match.id}`);
      out(`2. Mettre à jour l’état (chirurgical, garder les autres chantiers ; ${maxLines} lignes et ${maxChars} caractères au plus) : ${nodeBin} "${scriptPath}" ${portFlag}projet etat ${match.id} --ecrire - --version <version lue>`);
      out(`3. Consigner au journal : ${nodeBin} "${scriptPath}" ${portFlag}projet consigner ${match.id} --auteur "<ton nom>" --texte "Fait : … | Reste : …"`);
      out(`4. Fouiller le journal : ${nodeBin} "${scriptPath}" ${portFlag}projet journal ${match.id} --n 20 --chercher "<mot>"`);
      out(`5. Réponses gardées : ${nodeBin} "${scriptPath}" ${portFlag}projet reponses ${match.id}`);
      out(`6. Second avis Gemini : ${nodeBin} "${scriptPath}" ${portFlag}fil creer --projet ${match.id} --agent agy --question "…" --attendre`);
      out(`7. Présenter un rapport dans Livrables (F10) avec ${nodeBin} "${scriptPath}" ${portFlag}presenter --projet ${match.id} --titre "…" --fichier <f>`);
      const guide = path.join(path.dirname(path.dirname(scriptPath)), 'REFERENCE-IA.md');
      if (fs.existsSync(guide)) out(`8. Avant de déléguer (Gemini, écriture de fichiers, quota, API) : lire le mode d’emploi ${guide}`);
    }
    return;
  }

  if (cmd === 'accueil') {
    const h = await call('/api/home');
    if (show(h) === undefined) return;
    out(`Ce qui attend l'utilisateur (${h.attend.length}) :`);
    for (const x of h.attend) out(`  - [${x.type}] ${x.title}${x.detail ? ` — ${x.detail}` : ''}${x.threadId ? ` (${x.threadId})` : ''}`);
    out(`En cours (${h.enCours.length}) :`);
    for (const x of h.enCours) out(`  - ${x.queued ? 'attend son tour' : 'en cours'} : ${x.title} — ${x.agent} ${x.effort || ''} (${x.threadId || x.runId})`);
    out('Projets :');
    for (const p of h.projets) out(`  - ${p.id} · ${p.name}${p.etat ? ` — ${p.etat}` : ' — (pas d\'état)'}${p.prochaine ? ` | suite : ${p.prochaine}` : ''}`);
    return;
  }
  if (cmd === 'quota') {
    const { agy, codex, claude } = await call('/api/quota');
    // Garder les champs Gemini à la racine pour les scripts utilisant --json.
    if (show({ ...agy, codex, claude }) === undefined) return;
    for (const [name, q] of [['Gemini', agy], ['Codex', codex], ['Claude', claude]]) {
      if (!q) continue;
      if (q.exhaustedUntil) out(`Quota ${name} épuisé jusqu'à ${day(q.exhaustedUntil)}.`);
      else if (!q.known) out(`Quota ${name} indisponible.`);
      else {
        if (q.measuredAt) out(`Relevé Claude Code du ${day(q.measuredAt)}${q.stale ? ' · à actualiser dans Claude Code' : ''}.`);
        const parts = [[q.fiveHour, '5 h'], [q.weekly, 'la semaine']].filter(([w]) => w);
        out(`Quota ${name} restant : ${parts.map(([w, label]) =>
          `${w.remainingPct} % sur ${label}${w.resetAt ? ` (remise à zéro le ${day(w.resetAt)})` : ''}`).join(', ')}.`);
      }
    }
    return;
  }
  if (cmd === 'file') {
    const v = await call('/api/queue');
    if (show(v) === undefined) return;
    out(`Limites : Gemini ${v.limits.agy} à la fois dont ${v.limits.agyLong} long(s) ; Claude ${v.limits.claude}.`);
    for (const [key, lane] of Object.entries(v.lanes)) {
      if (lane.pausedUntil) out(`${key} : EN PAUSE jusqu'à ${day(lane.pausedUntil)} (${lane.pauseReason || 'pause'}).`);
      for (const x of lane.running) out(`  en cours   ${key} ${x.effort || '-'}  ${x.title}  (${x.threadId || x.runId})`);
      for (const x of lane.waiting) out(`  attend n°${x.position} ${key} ${x.effort || '-'}  ${x.title}  (${x.threadId || x.runId})`);
    }
    if (!Object.values(v.lanes).some((l) => l.running.length || l.waiting.length)) out('Rien ne tourne et rien n’attend.');
    return;
  }
  if (cmd === 'projets') {
    const h = await call('/api/home');
    if (show(h.projets) === undefined) return;
    for (const p of h.projets) out(`${p.id}\t${p.name}\t${p.etat || '(pas d\'état)'}`);
    return;
  }

  if (cmd === 'projet') {
    const id = need(arg, 'l’identifiant du projet (voir « projets »)');
    // Actions du projet (version 1.8.0, B1) : commandes écrites à l'avance, lancées par NEXUS sur ce PC.
    if (sub === 'pistes') {
      // Version 1.10.0 (B2) : les pistes du projet, lues dans son leads.json (lecture seule).
      const r = await call(`/api/projects/${encodeURIComponent(id)}/pistes`);
      if (!r.available) { info(r.reason || 'Pas de pistes pour ce projet.'); return; }
      const order = { haute: 0, moyenne: 1, basse: 2 };
      const list = r.pistes
        .filter((x) => (opts.etat ? x.status === opts.etat : x.status !== 'resolue'))
        .filter((x) => !opts.priorite || x.priority === opts.priorite)
        .filter((x) => !opts.branche || x.saga === opts.branche)
        .sort((a, b) => (order[a.priority] ?? 9) - (order[b.priority] ?? 9) || a.title.localeCompare(b.title, 'fr'));
      if (show(opts.id ? list.find((x) => x.id === opts.id) || null : list) === undefined) return;
      if (opts.id) {
        const x = list.find((y) => y.id === opts.id) || r.pistes.find((y) => y.id === opts.id);
        if (!x) throw new Error(`Piste inconnue : ${opts.id}`);
        out(`${x.title}\n${x.id} · ${x.saga} · ${r.statuses[x.status] || x.status} · priorité ${x.priority}\n\n${x.text}${x.hint ? `\n\nIndice : ${x.hint}` : ''}${x.persons.length ? `\nPersonnes : ${x.persons.map((y) => y.name).join(', ')}` : ''}`);
        return;
      }
      info(`${list.length} piste(s) sur ${r.counts.total} — ${r.source}`);
      for (const x of list) out(`${x.id}\t${x.priority}\t${r.statuses[x.status] || x.status}\t${x.saga}\t${x.title}`);
      return;
    }
    if (sub === 'actions') {
      const data = await call(`/api/projects/${encodeURIComponent(id)}/actions`);
      if (show(data) === undefined) return;
      out(`Fichier : ${data.file}`);
      if (data.erreur) { out(data.erreur); process.exitCode = 1; return; }
      if (data.absent) return out('Pas encore de fichier d’actions pour ce projet.');
      for (const a of data.actions) {
        const d = a.dernier;
        out(`${a.id}\t${a.effet === 'modifie' ? 'MODIFIE' : 'lecture'}\t${a.label}\t${a.apercu}${d ? `\tdernier : ${d.ok ? 'bon' : 'échec'} le ${day(d.at)}` : ''}`);
      }
      if (data.enCours) info(`En cours : ${data.enCours.action} (depuis ${Math.round(data.enCours.depuisMs / 1000)} s).`);
      return;
    }
    if (sub === 'action') {
      const actionId = need(words[3], 'l’identifiant de l’action (voir « projet actions <id> »)');
      const route = `/api/projects/${encodeURIComponent(id)}/actions/${encodeURIComponent(actionId)}`;
      const started = await post(`${route}/lancer`, { confirme: Boolean(opts.confirme) });
      if (started.fond) {
        if (show(started) === undefined) return;
        out(started.fond);
        info(`« ${started.label} » lancée en travail de fond : ${started.fond}. Suivre : fond journal ${started.fond} --suivre`);
        return;
      }
      info(`Action « ${started.label} » lancée.`);
      const limit = Date.now() + Number(opts.attente || 1900) * 1000;
      for (;;) {
        await sleep(1000);
        const r = await call(`${route}/resultat`);
        if (!r.enCours && r.resultat && r.resultat.at >= started.startedAt) {
          if (show(r.resultat) === undefined) return;
          out(r.resultat.sortie || '(aucune sortie)');
          info(`${r.resultat.ok ? 'Bon' : 'Échec'} (code ${r.resultat.code ?? '—'}, ${Math.round(r.resultat.dureeMs / 100) / 10} s)${r.resultat.erreur ? ` : ${r.resultat.erreur}` : ''}.`);
          process.exitCode = r.resultat.ok ? 0 : 1;
          return;
        }
        if (Date.now() > limit) throw new Error(`Toujours en cours après ${opts.attente || 1900} s : elle continue dans NEXUS.`);
      }
    }
    if (sub === 'etat') {
      if (opts.ecrire) {
        const text = readText(opts.ecrire);
        const now = await call(`/api/projects/${encodeURIComponent(id)}/state`);
        // Un état existe déjà : il faut dire lequel on a lu, sinon on effacerait le travail d'une autre IA sans le savoir.
        if (!now.etatVide && !opts.version) {
          throw new Error(`Ce projet a déjà un état (version ${now.version}). Rien n’a été écrit. Voici l’état actuel : garde les chantiers des autres, puis relance avec --version ${now.version}\n\n${now.etat}`);
        }
        const s = await writeChecked((extra) => put(`/api/projects/${encodeURIComponent(id)}/state`, { etat: text, base: opts.version || now.version, ...extra }));
        const maxLines = s.limits?.stateLines || 40;
        const lines = (s.etat || '').trim() ? (s.etat || '').trim().split('\n').length : 0;
        if (lines > maxLines) info(`Attention : ${lines} lignes. Seules les ${maxLines} premières sont données aux IA : raccourcis l’état, le détail va au journal.`);
        return info(`État du projet ${id} enregistré (${(s.etat || '').length} caractères, ${lines} lignes, version ${s.version}).`);
      }
      const s = await call(`/api/projects/${encodeURIComponent(id)}/state`);
      if (show(s) === undefined) return;
      out(`(version ${s.version} : à redonner avec --version pour écrire)\n`);
      out(s.etat || '(pas encore d’état)');
      if ((s.journal || []).length) {
        out('\n--- Journal récent ---');
        for (const j of s.journal.slice(0, 8)) out(`## ${j.title}\n${String(j.text || '').trim()}\n`);
      }
      return;
    }
    if (sub === 'versions') {
      const { versions } = await call(`/api/projects/${encodeURIComponent(id)}/etats`);
      if (opts.lire) {
        const v = versions.find((x) => x.nom === opts.lire);
        if (!v) throw new Error(`Version inconnue : ${opts.lire}`);
        return out(v.texte);
      }
      if (show(versions) === undefined) return;
      if (!versions.length) return out('Aucune ancienne version gardée.');
      for (const v of versions) out(`${v.nom}\t${v.le}\t${v.texte.length} caractères`);
      return;
    }
    if (sub === 'consigner') {
      const text = opts.fichier ? readText(opts.fichier) : need(opts.texte, '--texte ou --fichier');
      await writeChecked((extra) => post(`/api/projects/${encodeURIComponent(id)}/journal`, { text, author: author(), ...(opts.fil ? { threadId: opts.fil } : {}), ...extra }));
      return info(`Entrée ajoutée au journal du projet ${id}.`);
    }
    if (sub === 'journal') {
      const params = new URLSearchParams();
      if (opts.n !== undefined) params.set('limit', String(opts.n));
      if (opts.chercher) params.set('q', String(opts.chercher));
      const qs = params.toString();
      const s = await call(`/api/projects/${encodeURIComponent(id)}/state${qs ? `?${qs}` : ''}`);
      if (show({ journal: s.journal, journalTotal: s.journalTotal, journalMatched: s.journalMatched ?? s.journal.length, journalQuery: s.journalQuery || '', dossier: s.dossier }) === undefined) return;
      const matched = s.journalMatched ?? s.journal.length;
      if (!s.journal.length) {
        return out(s.journalQuery ? `Aucune entrée du journal ne correspond à « ${s.journalQuery} » (sur ${s.journalTotal}).` : 'Journal vide.');
      }
      info(`${s.journal.length} entrée(s) affichée(s)${s.journalQuery ? ` sur ${matched} correspondante(s) pour « ${s.journalQuery} »` : ''} (${s.journalTotal} au total).`);
      for (const j of s.journal) out(`## ${j.title}\n${String(j.text || '').trim()}\n`);
      return;
    }
    if (sub === 'reponses') {
      if (opts.lire) {
        const r = await call(`/api/projects/${encodeURIComponent(id)}/reponses/${encodeURIComponent(opts.lire)}`);
        if (show(r) === undefined) return;
        return out(r.text || '');
      }
      const r = await call(`/api/projects/${encodeURIComponent(id)}/reponses`);
      if (show(r) === undefined) return;
      if (!r.answers?.length) return out('Aucune réponse gardée pour ce projet.');
      info(`${r.answers.length} réponse(s) gardée(s) — ${r.dir}`);
      for (const a of r.answers) out(`${a.name}\t${day(a.at)}\t${Math.max(1, Math.round((a.bytes || 0) / 1024))} Ko\t${a.title}`);
      return;
    }
  }

  if (cmd === 'fil') {
    if (sub === 'liste') {
      const list = (await call('/api/threads')).filter((t) => !opts.projet || t.projectId === opts.projet);
      if (show(list) === undefined) return;
      for (const t of list) out(`${t.id}\t${t.queued ? 'attend son tour' : t.status}${t.unread ? ' (à lire)' : ''}\t${agentName(t.participants.a)}${t.participants.b ? ` + ${agentName(t.participants.b)}` : ''}\t${t.title}`);
      return;
    }
    if (sub === 'creer') {
      const text = opts['question-fichier'] ? readText(opts['question-fichier']) : need(opts.question, '--question ou --question-fichier');
      const agent = ['claude', 'local'].includes(opts.agent) ? opts.agent : 'agy';
      const a = { agent, nodeId: opts.machine || 'local', model: opts.modele ?? (agent === 'agy' ? 'gemini-4-neon' : ''), effort: opts.effort || (agent === 'local' ? 'low' : 'medium'), ...(agent === 'local' ? { localTools: localToolsOf(opts.outils) } : {}) };
      const attachments = opts.joindre.map((f) => ({ name: path.basename(f), b64: fs.readFileSync(path.resolve(f)).toString('base64') }));
      // Des pièces jointes de même nom peuvent avoir changé entre deux demandes.
      const hash = crypto.createHash('sha256').update(JSON.stringify([opts.projet || '', a, text, Boolean(opts.accord)]));
      for (const { name, b64 } of attachments) hash.update(JSON.stringify([name, b64]));
      const dedupeKey = opts.cle || 'auto-' + hash.digest('hex').slice(0, 24);
      const res = await post('/api/threads', { title: opts.titre || '', text, projectId: opts.projet || '', participants: { a }, askPermissions: Boolean(opts.accord), dedupeKey, ...(attachments.length ? { attachments } : {}) });
      if (res.duplicate) info(`Déjà créée (même clé anti-doublon) : rien n'a été relancé. Pour en ouvrir une autre : --cle <autre texte>.`);
      else info(`Conversation créée avec ${agentName(a)}.`);
      out(res.thread.id);
      if (opts.attendre) process.exitCode = (await waitThread(res.thread.id)) ? 0 : 1;
      return;
    }
    const id = need(arg, 'l’identifiant de la conversation (voir « fil liste »)');
    if (sub === 'lire') {
      const t = await call(`/api/threads/${encodeURIComponent(id)}`);
      if (show(t) === undefined) return;
      const who = (m) => (m.author === 'user' ? 'Utilisateur' : m.author === 'a' || m.author === 'b' ? agentName(t.participants[m.author]) : m.author);
      const msgs = opts.dernier ? [[...t.messages].reverse().find((m) => m.author === 'a' || m.author === 'b')].filter(Boolean) : t.messages;
      for (const m of msgs) out(opts.dernier ? (m.text || '') : `--- ${who(m)} · ${day(m.at)}${m.status && m.status !== 'success' ? ` · ${m.status}` : ''} ---\n${m.text || ''}\n`);
      return;
    }
    if (sub === 'tour') {
      const text = opts.fichier ? readText(opts.fichier) : need(opts.texte, '--texte ou --fichier');
      await post(`/api/threads/${encodeURIComponent(id)}/turn`, { text, ...(opts.cible ? { target: opts.cible } : {}), ...(opts.effort ? { effort: opts.effort } : {}), ...(opts.modifier ? { mode: 'accept-edits', confirmEdit: true } : {}) });
      info(opts.modifier ? 'Tour lancé : l’IA peut modifier les fichiers du projet pendant ce tour.' : 'Tour lancé.');
      if (opts.attendre) process.exitCode = (await waitThread(id)) ? 0 : 1;
      return;
    }
    if (sub === 'avis') {
      const agent = ['agy', 'local'].includes(opts.agent) ? opts.agent : 'claude';
      await post(`/api/threads/${encodeURIComponent(id)}/participants`, { kind: opts.relire ? 'relire' : 'avis', text: opts.texte || '', participant: { agent, nodeId: 'local', model: agent === 'agy' ? 'gemini-4-neon' : '', effort: opts.effort || (agent === 'local' ? 'low' : 'medium'), ...(agent === 'local' ? { localTools: localToolsOf(opts.outils) } : {}) } });
      info(`${opts.relire ? 'Relecture' : 'Avis'} demandé à ${agentName({ agent })}.`);
      if (opts.attendre) process.exitCode = (await waitThread(id)) ? 0 : 1;
      return;
    }
    if (sub === 'reflexion') {
      // Version 1.10.0 (D7) : la réflexion de Gemini pour une réponse (par défaut la dernière).
      const t = await call(`/api/threads/${encodeURIComponent(id)}`);
      const m = opts.message ? t.messages.find((x) => x.id === opts.message) : [...t.messages].reverse().find((x) => x.author === 'a' || x.author === 'b');
      if (!m) throw new Error('Aucune réponse dans cette conversation.');
      const r = await call(`/api/threads/${encodeURIComponent(id)}/reflexion?msg=${encodeURIComponent(m.id)}`);
      if (show(r) === undefined) return;
      if (!r.available) { info(r.reason); return; }
      for (const s of r.steps) out(`--- ${day(s.at)}${s.tools.length ? ` · puis ${s.tools.join(', ')}` : ''} ---\n${s.text}\n`);
      return;
    }
    if (sub === 'attendre') {
      process.exitCode = (await waitThread(id)) ? 0 : 1;
      return;
    }
  }

  if (cmd === 'lot') {
    const line = (l) => `${l.id}\t${l.status}\t${l.kind === 'images' ? `${l.images} images${l.packets ? `, ${l.packets} paquets` : ""}${l.packetsSent?.length ? ` (envoyés : ${l.packetsSent.join(',')})` : ''}` : 'texte'}\t${l.title}${l.missing ? '\t(dossier introuvable)' : ''}`;
    if (sub === 'liste' || sub === 'scanner') {
      const data = sub === 'scanner' ? await post('/api/lots/scan') : await call('/api/lots');
      if (show(data) === undefined) return;
      if (sub === 'scanner') info(`${data.added} nouveau(x) lot(s) inscrit(s).`);
      if (!data.available) info(`Dossier des lots introuvable (${data.root}) : Google Drive pour ordinateur n'est pas lancé.`);
      for (const l of data.lots.filter((x) => !opts.etat || x.status === opts.etat)) out(line(l));
      return;
    }
    if (sub === 'inscrire') {
      const res = await post('/api/lots', { folder: need(arg, 'le nom du dossier du lot'), id: opts.id, projectId: opts.projet || '', title: opts.titre, leadId: opts.piste || '', status: opts.etat || 'prepare', notes: opts.notes || '' });
      info(`Lot ${res.lot.id} inscrit (${res.lot.status}).`);
      return out(line(res.lot));
    }
    if (sub === 'etat') {
      const id = need(arg, 'l’identifiant du lot (voir « lot liste »)');
      const patch = {};
      if (opts.etat) patch.status = opts.etat;
      if (opts.paquets !== undefined) patch.packetsSent = String(opts.paquets).split(',').map((n) => Number(n.trim())).filter(Boolean);
      if (opts.notes !== undefined) patch.notes = opts.notes;
      if (opts.projet !== undefined) patch.projectId = opts.projet;
      if (opts.titre !== undefined) patch.title = opts.titre;
      const lot = Object.keys(patch).length ? (await put(`/api/lots/${encodeURIComponent(id)}`, patch)).lot : (await call('/api/lots')).lots.find((l) => l.id === id);
      if (!lot) throw new Error('Lot introuvable.');
      if (show(lot) === undefined) return;
      out(line(lot));
      if (lot.notes) out(`Notes : ${lot.notes}`);
      if (lot.reportPath) out(`Dernière réponse déposée : ${lot.reportPath}`);
      out(`Dossier : ${lot.folder}`);
      return;
    }
  }

  // IA locale (version 1.9.0, fiche B4b) : de l'aide sans quota pour Claude Code (tri, première lecture, brouillon).
  if (cmd === 'local') {
    if (sub === 'demander') {
      const text = opts['question-fichier'] ? readText(opts['question-fichier']) : need(opts.question, '--question ou --question-fichier');
      const attachments = opts.joindre.map((f) => ({ name: path.basename(f), b64: fs.readFileSync(path.resolve(f)).toString('base64') }));
      const run = await post('/api/run/mission', {
        title: opts.titre || `IA locale : ${text.trim().slice(0, 50)}`, prompt: text, agent: 'local', nodeId: 'local', mode: 'plan',
        model: opts.modele || '', effort: opts.reflexion ? 'medium' : 'low', projectId: opts.projet || '', localTools: localToolsOf(opts.outils),
        ...(opts.contexte ? { context: readText(opts.contexte) } : {}), ...(attachments.length ? { attachments } : {}),
      });
      info(`IA locale lancée (${run.entries?.[0]?.label || 'modèle par défaut'}).`);
      const limit = Date.now() + Number(opts.attente || 900) * 1000;
      let final = run;
      let told = false;
      while (['running', 'queued'].includes(final.status)) {
        if (final.status === 'queued' && !told) { info('En file d’attente : une seule réponse de l’IA locale à la fois.'); told = true; }
        if (Date.now() > limit) throw new Error(`Pas de réponse après ${opts.attente || 900} s : elle continue dans NEXUS (${run.id}).`);
        await sleep(1500);
        final = await call(`/api/runs/${encodeURIComponent(run.id)}`);
      }
      const e = final.entries?.[0] || {};
      if (show(final) === undefined) return;
      out(e.stdout || '');
      if (final.status !== 'success') info(`Échec : ${String(e.stderr || final.status).trim().split('\n').slice(-2).join(' ')}`);
      process.exitCode = final.status === 'success' ? 0 : 1;
      return;
    }
  }

  if (cmd === 'fond') {
    const STATUS = { 'demarrage': 'démarrage', 'en-cours': 'en cours', fini: 'terminé', echec: 'échec', arrete: 'arrêté', interrompu: 'interrompu', 'delai-depasse': 'délai dépassé' };
    const dur = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`; };
    if (sub === 'liste') {
      const r = await call(`/api/fonds?limit=10${opts.projet ? `&projet=${encodeURIComponent(opts.projet)}` : ''}`);
      if (show(r) === undefined) return;
      if (!r.enCours.length && !r.derniers.length) return out('Aucun travail de fond.');
      for (const f of [...r.enCours, ...r.derniers]) out(`${f.id}\t${STATUS[f.status] || f.status}\t${f.projectId}/${f.actionId}\t${f.label}\t${dur(f.dureeMs)}${f.carte ? '\tcarte' : ''}${f.exitCode != null ? `\tcode ${f.exitCode}` : ''}`);
      return;
    }
    if (sub === 'journal') {
      const id = need(arg, 'l’identifiant du travail (voir « fond liste »)');
      const lignes = Number(opts.lignes || 40);
      let f = await call(`/api/fonds/${encodeURIComponent(id)}?lignes=${lignes}`);
      if (show(f) === undefined) return;
      out(f.journal || '(journal vide)');
      if (opts.suivre) {
        let last = f.journal;
        while (f.enCours) {
          await sleep(3000);
          f = await call(`/api/fonds/${encodeURIComponent(id)}?lignes=${lignes}`);
          if (f.journal !== last) {
            // N'affiche que ce qui est nouveau (les lignes après la dernière vue).
            const prev = last.split('\n');
            const now = f.journal.split('\n');
            let k = 0;
            for (let i = Math.min(prev.length, now.length); i > 0; i--) { if (now.slice(0, i).join('\n') === prev.slice(-i).join('\n')) { k = i; break; } }
            const fresh = now.slice(k).join('\n');
            if (fresh) out(fresh);
            last = f.journal;
          }
        }
      }
      info(`${f.label} : ${STATUS[f.status] || f.status}, ${dur(f.dureeMs)}${f.exitCode != null ? `, code ${f.exitCode}` : ''}${f.erreur ? ` — ${f.erreur}` : ''}.`);
      process.exitCode = f.status === 'fini' || f.enCours ? 0 : 1;
      return;
    }
    if (sub === 'arreter') {
      const id = need(arg, 'l’identifiant du travail (voir « fond liste »)');
      const r = await post(`/api/fonds/${encodeURIComponent(id)}/arreter`, {});
      if (show(r) === undefined) return;
      return info(`Travail ${id} : ${STATUS[r.status] || r.status}.`);
    }
  }

  if (cmd === 'lot' && sub === 'preparer') {
    const consigne = JSON.parse(readText(need(opts.consigne, '--consigne <fichier.json>')));
    const res = await post('/api/lots/preparer', {
      id: need(opts.id, '--id'), titre: need(opts.titre, '--titre'), projectId: opts.projet || '', sourceDir: opts.images ? path.resolve(opts.images) : '',
      consigne, parPaquet: opts.parpaquet ? Number(opts.parpaquet) : undefined, leadId: opts.piste || '', essai: Boolean(opts.essai),
    });
    if (show(res) === undefined) return;
    out(`${res.essai ? 'ESSAI (rien n’est écrit) : ' : ''}dossier ${res.dossier}`);
    out(res.images ? `${res.images} image(s) en ${res.paquets.length} paquet(s) :` : 'Lot « texte » (consigne seule).');
    for (const x of res.paquets) out(`  ${x.nom}\t${x.images.length} images\t${Math.round(x.octets / 1024)} Ko\t${x.images[0]} → ${x.images[x.images.length - 1]}`);
    for (const w of res.avertissements) info(`Attention : ${w}`);
    if (res.confidentialite) info(`${res.confidentialite.label} : ${res.confidentialite.output}`);
    out('\n--- consigne.md ---');
    out(res.consigne);
    if (!res.essai) info(`Lot ${res.lot.id} créé et inscrit « prepare » (à envoyer).`);
    return;
  }

  if (cmd === 'presenter' || (cmd === 'apercu' && sub === 'envoyer')) {
    const payload = {
      titre: opts.titre || '',
      format: opts.format || '',
      projectId: opts.projet || '',
      resume: opts.resume || '',
      auteur: author(),
      epingle: Boolean(opts.epingle),
      parentId: opts.parent || '',
    };
    if (opts.fil || opts.tour || opts.origine) {
      payload.origin = {
        kind: opts.origine || (opts.fil ? 'nexus' : 'run'),
        threadId: opts.fil || '', runId: opts.tour || '', messageId: opts.message || '',
        environmentId: opts.environnement || '', attachmentId: opts.piece || '',
        projetT3: opts['projet-t3'] || '', slot: opts.cote || '',
      };
    }
    if (opts.lot) {
      payload.lotId = opts.lot;
    } else if (opts.fichier) {
      payload.fichier = path.resolve(opts.fichier);
    } else if (opts.stdin) {
      payload.contenu = readText('-');
      if (!payload.format) payload.format = 'markdown';
    } else if (opts.texte !== undefined) {
      payload.contenu = opts.texte;
      if (!payload.format) payload.format = 'markdown';
    } else {
      throw new Error('Précise --lot <ID>, --fichier <chemin>, --texte "…" ou --stdin.');
    }
    const created = await post('/api/apercus', payload);
    if (show(created) === undefined) return;
    info(`Livrable ${created.existant ? 'déjà disponible' : 'enregistré'} · « ${created.titre} » · V${created.revision} (${created.format}, ${created.id}).`);
    return out(created.id);
  }

  if (cmd === 'apercu') {
    if (sub === 'liste') {
      const params = new URLSearchParams();
      for (const k of ['projet', 'fil', 'document', 'offset', 'limit', 'origine', 'environnement']) if (opts[k]) params.set(k, opts[k]);
      const data = await call('/api/apercus?' + params);
      if (show(data) === undefined) return;
      if (!data.apercus.length) return out('Aucun livrable enregistré.');
      for (const a of data.apercus) {
        const notesTag = a.notes?.length ? ` · ${a.notes.length} note(s)` : '';
        out(`${a.id}\t${a.format}\t${a.epingle ? 'épinglé' : a.lu ? 'lu' : 'nouveau'}\t${day(a.creeLe)}\t${a.titre} · V${a.revision || 1}${a.valide ? ' · validée' : ''}${notesTag}`);
      }
      return;
    }
    if (sub === 'notes') {
      const id = need(arg, 'l’identifiant de l’aperçu (voir « apercu liste »)');
      const a = await call(`/api/apercus/${encodeURIComponent(id)}`);
      if (show({ id: a.id, titre: a.titre, notes: a.notes || [] }) === undefined) return;
      out(`Livrable · ${a.titre} (${a.id})`);
      if (!a.notes?.length) return out('Aucune remarque sur cette version.');
      for (const n of a.notes) {
        out(`\n--- ${n.auteur} · ${day(n.le)} (${n.id}) ---`);
        out(n.statut === 'traitee' ? 'Traitée' : 'Ouverte');
        if (n.zone) out('Zone relative ' + JSON.stringify(n.zone));
        if (n.aReplacer) out('Ancre à vérifier sur cette version.');
        if (n.extrait) out(`> ${n.extrait.replace(/\n/g, '\n> ')}`);
        out(n.texte);
      }
      return;
    }
    if (sub === 'supprimer') {
      const id = need(arg, 'l’identifiant de l’aperçu (voir « apercu liste »)');
      const url = '/api/apercus/' + encodeURIComponent(id);
      const version = opts.version || (await call(url)).majLe;
      const r = await call(url + '?version=' + encodeURIComponent(version), { method: 'DELETE' });
      if (show(r) === undefined) return;
      return info(`Livrable ${id} supprimé.`);
    }
  }

  throw new Error(`Commande inconnue : ${words.join(' ')}. Voir : node outils/nexus.mjs aide`);
}

main().catch((err) => {
  process.stderr.write(`[NEXUS] ${err.message}\n`);
  process.exit(1);
});
