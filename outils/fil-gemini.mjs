#!/usr/bin/env node
/**
 * fil-gemini.mjs — pour Claude Code (terminal) : piloter un fil NEXUS avec « Gemini dans Google Drive ».
 * Pas de navigateur : tout passe par l'API locale de NEXUS (port 4242 par défaut).
 *
 *   node outils/fil-gemini.mjs nouveau  --dossier mon-projet --titre "…" (--message "…" | --message-fichier f)
 *                                       [--contexte-fichier f] [--joindre f1 f2 …]
 *   node outils/fil-gemini.mjs envoyer  --fil <id> (--message "…" | --message-fichier f)
 *   node outils/fil-gemini.mjs attendre --fil <id> [--max 3600] [--sortie f]   (attend la réponse de Gemini)
 *   node outils/fil-gemini.mjs lire     --fil <id> [--tout] [--sortie f]
 *   node outils/fil-gemini.mjs liste
 * Options communes : --port 4242
 *
 * Après « nouveau » ou « envoyer » : l'utilisateur tape « Fais la tâche de boite.md » dans le panneau
 * Gemini de drive.google.com › NEXUS › <dossier>. « attendre » rend la main dès que la réponse est là
 * (code 0), à l'arrêt du fil (code 2) ou au bout de --max secondes (code 3).
 */
import fs from 'node:fs';
import path from 'node:path';

const PHRASE = 'Fais la tâche de boite.md';

function parseArgs(argv) {
  const opts = { _: [], joindre: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { opts._.push(a); continue; }
    const key = a.slice(2);
    if (key === 'tout') { opts.tout = true; continue; }
    if (key === 'joindre') {
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) opts.joindre.push(argv[++i]);
      continue;
    }
    if (i + 1 >= argv.length) throw new Error(`Valeur manquante pour ${a}`);
    opts[key] = argv[++i];
  }
  return opts;
}

function message(opts) {
  if (opts['message-fichier']) return fs.readFileSync(opts['message-fichier'], 'utf8');
  if (opts.message) return opts.message;
  throw new Error('Donne --message "…" ou --message-fichier <fichier>.');
}

function out(text, opts) {
  if (opts.sortie) {
    fs.writeFileSync(opts.sortie, text, 'utf8');
    console.log(`Réponse écrite dans ${path.resolve(opts.sortie)} (${text.length} caractères).`);
  } else {
    process.stdout.write(`${text}\n`);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const cmd = opts._[0];
  const base = `http://127.0.0.1:${Number(opts.port) || 4242}`;
  const api = async (route, init = {}) => {
    let res;
    try {
      res = await fetch(base + route, { ...init, headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Nexus-Client': 'claude-code', ...(init.headers || {}) } });
    } catch {
      throw new Error(`NEXUS ne répond pas sur ${base} (lancé ?).`);
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || body.message || `Erreur HTTP ${res.status}`);
    return body;
  };
  const driveSlot = (t) => (t.participants.a.agent === 'gdrive' ? 'a' : 'b');
  const waitingHelp = (t) => `En attente de Gemini : l’utilisateur tape « ${PHRASE} » dans drive.google.com › NEXUS › ${t.driveFolder} (panneau Gemini). Tâche ${t.drive?.tag || ''}.`;

  if (cmd === 'liste') {
    const list = await api('/api/threads');
    for (const t of list.filter((x) => [x.participants.a.agent, x.participants.b.agent].includes('gdrive'))) {
      console.log(`${t.id}  [${t.status}]  ${t.title}  (${t.messagesCount} messages)`);
    }
    return;
  }

  if (cmd === 'nouveau') {
    if (!opts.dossier) throw new Error('Donne --dossier <nom du dossier du projet dans Mon Drive/NEXUS>.');
    const attachments = opts.joindre.map((f) => ({ name: path.basename(f), b64: fs.readFileSync(f).toString('base64') }));
    const res = await api('/api/threads', {
      method: 'POST',
      body: JSON.stringify({
        title: opts.titre || '',
        text: message(opts),
        context: opts['contexte-fichier'] ? fs.readFileSync(opts['contexte-fichier'], 'utf8') : '',
        attachments,
        driveFolder: opts.dossier,
        participants: { a: { agent: 'gdrive' }, b: { agent: 'pilot' } },
      }),
    });
    console.log(`Fil créé : ${res.thread.id}`);
    console.log(waitingHelp(res.thread));
    return;
  }

  if (!opts.fil) throw new Error('Donne --fil <id du fil> (voir « liste »).');
  const id = encodeURIComponent(opts.fil);

  if (cmd === 'envoyer') {
    const t = await api(`/api/threads/${id}`);
    const res = await api(`/api/threads/${id}/turn`, {
      method: 'POST',
      body: JSON.stringify({ target: driveSlot(t), text: message(opts), asPilot: true }),
    });
    console.log(waitingHelp(res.thread));
    return;
  }

  if (cmd === 'attendre') {
    const max = (Number(opts.max) || 3600) * 1000;
    const start = Date.now();
    let t = await api(`/api/threads/${id}`);
    const before = t.messages.length;
    while (Date.now() - start < max) {
      t = await api(`/api/threads/${id}`);
      if (t.messages.length > before && !t.drive) {
        const m = t.messages.at(-1);
        out(m.text, opts);
        return;
      }
      if (t.status !== 'running') {
        console.error(`Le fil n’attend plus Gemini (état : ${t.status}). ${t.lastNote || ''}`);
        process.exitCode = 2;
        return;
      }
      await new Promise((r) => setTimeout(r, 5000));
    }
    console.error(`Pas de réponse de Gemini après ${Math.round(max / 1000)} s. ${waitingHelp(t)}`);
    process.exitCode = 3;
    return;
  }

  if (cmd === 'lire') {
    const t = await api(`/api/threads/${id}`);
    const label = (m) => (m.author === 'user' ? 'Utilisateur' : t.participants[m.author]?.agent === 'gdrive' ? 'Gemini (Drive)' : 'Claude Code (pilote)');
    const msgs = opts.tout ? t.messages : t.messages.filter((m) => t.participants[m.author]?.agent === 'gdrive').slice(-1);
    out(msgs.map((m) => (opts.tout ? `=== ${label(m)} · ${m.at}\n${m.text}` : m.text)).join('\n\n'), opts);
    if (t.drive) console.error(waitingHelp(t));
    return;
  }

  throw new Error('Commande inconnue : nouveau | envoyer | attendre | lire | liste.');
}

main().catch((err) => {
  console.error(`Erreur : ${err.message}`);
  process.exitCode = 1;
});
