/**
 * Parité de Dot : les mêmes questions, posées par le vrai code de Dot, dans plusieurs versions de NEXUS face au même T3.
 *
 *   node outils/banc-t3/parite-dot.mjs --labo DOSSIER --version-t3 0.1.18 --depots "1.26=DOSSIER;1.30=DOSSIER"
 *
 * La première version citée sert de référence. États comparés : T3 au repos, accord et question en attente, T3 éteint.
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { attendre, commande, demarrerT3, ecrireReglages, envEtanche } from './commun.mjs';

const arg = (n, d = '') => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : process.argv[i + 1]; };

if (arg('enfant')) {
  // Un processus par version de NEXUS, gardé ouvert : Dot voit aussi ce que NEXUS garde en mémoire.
  const charger = (f) => import(pathToFileURL(path.join(arg('enfant'), f)).href);
  const store = await charger('server/store.mjs');
  await store.ensureStoreInitialized();
  await store.saveProjects([{ id: 'banc', name: 'Banc', path: arg('projet'), nodeId: 'local', editPolicy: 'full' }]);
  const { activity } = await charger('server/dot/context.mjs');
  const { t3Bridge } = await charger('server/dot/t3-bridge.mjs');
  const t3 = await charger('server/t3.mjs');
  const { threads } = await charger('dot-hub/integration/nexus/threads.mjs');
  const projet = (await store.getProjects())[0];
  const dire = async (f) => { try { return await f(); } catch (e) { return 'refus : ' + e.message; } };
  const fil = (f) => `${f.titre} · ${f.statut} · attend=${!!f.attend} accord=${!!f.accord} question=${!!f.question} enCours=${!!f.enCours} echec=${!!f.echec}`;
  for await (const _ of createInterface({ input: process.stdin })) {
    const r = {
      // Ce que Dot annonce à l'accueil, dans son bilan et dans ses alertes.
      activite: await dire(async () => {
        const a = await activity('', { force: true });
        return { disponible: a.available, attentes: a.waiting, natures: a.waits.map((w) => w.kind).sort(), actifs: a.runs, fils: a.fils.map(fil).sort() };
      }),
      // Ce que voit le compagnon par l'adresse /api/t3/fils?force=1.
      compagnon: await dire(async () => {
        const hub = threads(async () => t3.tousLesFils([projet], { force: true }), (s) => s, { reply: true, question: () => null });
        const l = await (hub.list || hub.point || hub.rows || (async () => Object.keys(hub)))();
        return JSON.parse(JSON.stringify(l, (k, v) => (k === 'ref' || k === 'maj' ? undefined : v)));
      }),
      parProjet: await dire(async () => (await t3.fils(projet)).map(fil).sort()),
      choix: await dire(async () => { const c = t3Bridge({ verify: async () => {} }).choices(projet); return { mode: c.mode, fils: c.threads.map((x) => `${x.title}|${x.agent}|${x.model}|${x.mode}`).sort() }; }),
    };
    process.stdout.write('@@' + JSON.stringify(r) + '\n');
  }
  process.exit(0);
}

const labo = path.resolve(arg('labo')), v = arg('version-t3', '0.1.18'), port = Number(arg('port', '5880'));
const depots = arg('depots').split(';').map((x) => x.split('=')).map(([n, d]) => [n, path.resolve(d)]);
const essai = path.join(labo, arg('nom', 'parite-' + v)), home = path.join(essai, 'home'), projet = path.join(essai, 'projet');
if (fs.existsSync(essai)) throw Error('Ce dossier d’essai existe déjà : choisir un autre --nom.');
for (const d of [projet, path.join(home, 'runtime', 'versions')]) fs.mkdirSync(d, { recursive: true });
fs.symlinkSync(path.join(labo, 't3-' + v, 'home', 'runtime', 'versions', v), path.join(home, 'runtime', 'versions', v), 'junction');
const exe = path.join(home, 'runtime', 'versions', v, process.platform === 'win32' ? 't3.exe' : 't3');
const env = { ...envEtanche(essai, home, path.join(labo, 'profil')), NEXUS_PORT: '5852', NEXUS_T3_PORT: String(port), NEXUS_T3_RELAIS_PORT: String(port + 1) };
// Avec --mode full-access : Dot doit annoncer le mode que T3 appliquera vraiment.
ecrireReglages(home, { mode: arg('mode', 'approval-required') });

const enfants = [];
function ouvrir([nom, dossier]) {
  // Le programme T3 est désigné à part : la 1.26 et la 1.30 n'attendent pas la même version, Dot n'a pas à le savoir.
  const p = spawn(process.execPath, [import.meta.filename, '--enfant', dossier, '--projet', projet], { env: { ...env, NEXUS_DATA_DIR: path.join(essai, 'donnees-' + nom) }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  const file = [];
  createInterface({ input: p.stdout }).on('line', (l) => { if (l.startsWith('@@')) file.shift()?.(JSON.parse(l.slice(2))); });
  return { nom, demander: () => new Promise((ok) => { file.push(ok); p.stdin.write('\n'); }), fermer: () => p.stdin.end() };
}
let ecarts = 0;
async function comparer(etat) {
  // Les versions sont interrogées l'une après l'autre : ne comparer que si la référence n'a pas bougé entre-temps.
  let r;
  for (let essais = 0; essais < 15; essais++) {
    r = [];
    for (const e of enfants) r.push(await e.demander());
    if (JSON.stringify(await enfants[0].demander()) === JSON.stringify(r[0])) break;
    await attendre(1500);
  }
  fs.writeFileSync(path.join(essai, etat.replace(/\W+/g, '-') + '.json'), JSON.stringify(Object.fromEntries(enfants.map((e, i) => [e.nom, r[i]])), null, 2));
  for (let i = 1; i < r.length; i++) for (const k of Object.keys(r[0])) {
    const pareil = JSON.stringify(r[0][k]) === JSON.stringify(r[i][k]);
    if (!pareil) ecarts++;
    console.log(`${pareil ? '  OK  ' : 'ÉCART '} ${etat} · ${k} · ${enfants[0].nom} et ${enfants[i].nom}`);
    if (!pareil) console.log(`        ${enfants[0].nom} : ${JSON.stringify(r[0][k]).slice(0, 420)}\n        ${enfants[i].nom} : ${JSON.stringify(r[i][k]).slice(0, 420)}`);
  }
}
const t3 = async (args, input) => { const r = await commande(exe, args, { env, input, delai: 60000, cwd: home }); if (r.code) throw Error(r.err.slice(0, 300)); return r.out; };
const lancer = async (texte) => JSON.parse(await t3(['thread', 'start', projet, '-', '--title', texte, '--provider', 'claudeAgent', '--model', 'claude-sonnet-5-5', '--json'], texte)).threadId;

const s = await demarrerT3({ exe, home, port, env, journal: path.join(essai, 't3.log') });
try {
  if (!s.pret) throw Error('T3 n’a pas démarré.');
  await t3(['project', 'add', projet, '--title', 'Banc']);
  await lancer('Fil simple'); await lancer('Fil en échec [echec]');
  await attendre(4000);
  for (const d of depots) enfants.push(ouvrir(d));
  await comparer('T3 au repos');
  // Le fil est lancé comme Dot le fait, sans mode explicite : lire celui que T3 a retenu.
  const db = new DatabaseSync(path.join(home, 'userdata', 'statev2.sqlite'), { readOnly: true });
  const reel = db.prepare("SELECT DISTINCT json_extract(payload_json,'$.runtimeMode') m FROM orchestration_v2_projection_threads").all().map((x) => x.m).join(', '); db.close();
  for (const e of enfants) {
    const annonce = (await e.demander()).choix?.mode;
    if (annonce !== reel) ecarts++;
    console.log(`${annonce === reel ? '  OK  ' : 'ÉCART '} Mode annoncé à Dot · NEXUS ${e.nom} dit « ${annonce} », T3 lance en « ${reel} »`);
  }
  await lancer('Fil avec accord [accord]'); await lancer('Fil avec question [question]');
  await attendre(5000);
  await comparer('Accord et question en attente');
  await s.arreter();
  await attendre(1500);
  await comparer('T3 éteint pendant l’attente');
} finally { for (const e of enfants) e.fermer(); await s.arreter(); }
console.log(ecarts ? `\n${ecarts} écart(s) de comportement pour Dot.` : '\nAucun écart pour Dot.');
process.exitCode = ecarts ? 1 : 0;
