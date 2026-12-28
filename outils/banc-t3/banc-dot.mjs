/**
 * Ce que Dot fait avec T3, mesuré dans chaque version : durée des commandes face à ses délais (14 s), et réponse à une
 * question à choix fermé. Le code de Dot est utilisé tel quel, sans modification.
 *
 *   node outils/banc-t3/banc-dot.mjs --labo DOSSIER --version-t3 0.1.18 [--mesures 8]
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { attendre, commande, demarrerT3, ecrireReglages, envEtanche } from './commun.mjs';

const arg = (n, d = '') => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : process.argv[i + 1]; };
const labo = path.resolve(arg('labo')), v = arg('version-t3', '0.1.18'), port = Number(arg('port', '5930'));
const essai = path.join(labo, arg('nom', 'dot-' + v)), home = path.join(essai, 'home'), projet = path.join(essai, 'projet'), racine = path.join(import.meta.dirname, '..', '..');
if (fs.existsSync(essai)) throw Error('Ce dossier d’essai existe déjà : choisir un autre --nom.');
for (const d of [projet, path.join(home, 'runtime', 'versions')]) fs.mkdirSync(d, { recursive: true });
fs.symlinkSync(path.join(labo, 't3-' + v, 'home', 'runtime', 'versions', v), path.join(home, 'runtime', 'versions', v), 'junction');
if (arg('base')) fs.cpSync(path.resolve(arg('base')), path.join(home, 'userdata'), { recursive: true });
ecrireReglages(home);
const exe = path.join(home, 'runtime', 'versions', v, process.platform === 'win32' ? 't3.exe' : 't3');
const env = { ...envEtanche(essai, home, path.join(labo, 'profil')), NEXUS_DATA_DIR: path.join(essai, 'donnees'), NEXUS_PORT: '5932', NEXUS_T3_PORT: String(port), NEXUS_T3_RELAIS_PORT: String(port + 1) };
const t3 = (args, input) => commande(exe, args, { env, input, delai: 60000, cwd: home });
const base = (sql, ...p) => { const db = new DatabaseSync(path.join(home, 'userdata', 'statev2.sqlite'), { readOnly: true, timeout: 3000 }); try { return db.prepare(sql).all(...p); } finally { db.close(); } };
const sonde = async (action, o) => {
  const args = [path.join(import.meta.dirname, 'sonde.mjs'), '--nexus', racine, '--projet', projet, '--action', action];
  for (const [k, x] of Object.entries(o)) args.push('--' + k, x);
  const r = await commande(process.execPath, args, { env, delai: 60000, cwd: essai });
  return JSON.parse(r.out.split('\n').findLast((l) => l.startsWith('@@'))?.slice(2) || '{"refus":"sonde muette"}');
};
const s = await demarrerT3({ exe, home, port, env, journal: path.join(essai, 't3.log') });
try {
  if (!s.pret) throw Error('T3 n’a pas démarré.');
  await t3(['project', 'add', projet, '--title', 'Banc']);
  const lancer = async (texte) => JSON.parse((await t3(['thread', 'start', projet, '-', '--title', texte, '--provider', 'claudeAgent', '--model', 'claude-sonnet-5-5', '--json'], texte)).out).threadId;
  const simple = await lancer('Fil simple');
  await attendre(3000);
  const durees = [];
  for (let i = 0; i < Number(arg('mesures', '8')); i++) { const t = performance.now(); const r = await t3(['thread', 'show', simple, '--messages', '1', '--base-dir', home, '--json']); if (r.code) throw Error(r.err.slice(0, 200)); durees.push(Math.round(performance.now() - t)); }
  const tri = [...durees].sort((a, b) => a - b);
  console.log(` MESURE  T3 ${v} · « thread show » de Dot : médiane ${tri[Math.floor(tri.length / 2)]} ms, pire ${tri.at(-1)} ms (délai de Dot : 14000 ms)`);
  for (const [nom, reponse] of [['libellé exact', 'Option A'], ['réponse libre', 'Plutôt la première, merci']]) {
    const q = await lancer('Question [question] ' + nom);
    for (let i = 0; i < 40 && !base("SELECT 1 FROM orchestration_v2_projection_runtime_requests WHERE thread_id=? AND status='pending'", q).length; i++) await attendre(300);
    const r = await sonde('hub', { fil: q, texte: reponse });
    await attendre(2500);
    const etat = base('SELECT status FROM orchestration_v2_projection_runs WHERE thread_id=? ORDER BY ordinal DESC LIMIT 1', q)[0]?.status;
    const attente = base("SELECT COUNT(*) n FROM orchestration_v2_projection_runtime_requests WHERE thread_id=? AND status='pending'", q)[0].n;
    const brut = r.refus ? (await t3(['thread', 'send', q, '-', '--json'], reponse)) : null;
    console.log(` CONSTAT T3 ${v} · question à choix, ${nom} : Dot ${r.envoye ? 'a envoyé' : 'dit « ' + r.refus + ' »'} ; tour ${etat}, ${attente} question en attente${brut ? ` ; T3 : code ${brut.code} ${(brut.err || brut.out).replace(/\s+/g, ' ').slice(0, 260)}` : ''}`);
  }
} finally { await s.arreter(); }
