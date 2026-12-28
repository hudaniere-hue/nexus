/**
 * Banc d'essai T3 : prouve un passage de version avec de vrais programmes T3 et un agent factice.
 *
 *   node outils/banc-t3/banc.mjs --labo DOSSIER --ancien 0.1.16 --nouveau 0.1.18 --nexus-ancien DOSSIER --nexus-nouveau DOSSIER
 *
 * DOSSIER du labo : t3-<version>/home/runtime/versions/<version>/t3.exe (téléchargé à part, avec l'accord de la personne).
 * Jamais d'installation en service, de compte IA, de port 4242, 4770 ou 4771.
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { attendre, commande, demarrerT3, ecrireReglages, envEtanche } from './commun.mjs';

const arg = (n, d = '') => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : process.argv[i + 1]; };
const labo = path.resolve(arg('labo')), ancien = arg('ancien', '0.1.16'), nouveau = arg('nouveau', '0.1.18');
const depots = { [ancien]: path.resolve(arg('nexus-ancien')), [nouveau]: path.resolve(arg('nexus-nouveau')) };
const port = Number(arg('port', '5870'));
if ([4242, 4770, 4771].includes(port)) throw Error('Port réservé à l’installation en service.');
const essai = path.join(labo, arg('nom', 'passage')), home = path.join(essai, 'home'), projet = path.join(essai, 'projet');
const base = path.join(home, 'userdata', 'statev2.sqlite');
if (fs.existsSync(essai)) throw Error('Ce dossier d’essai existe déjà : choisir un autre --nom.');
for (const d of [home, projet, path.join(home, 'runtime', 'versions')]) fs.mkdirSync(d, { recursive: true });
const source = (v) => path.join(labo, 't3-' + v, 'home', 'runtime', 'versions', v);
const poser = (v) => { const d = path.join(home, 'runtime', 'versions', v); if (!fs.existsSync(d)) fs.symlinkSync(source(v), d, 'junction'); };
const exe = (v) => path.join(home, 'runtime', 'versions', v, process.platform === 'win32' ? 't3.exe' : 't3');
const env = { ...envEtanche(essai, home, path.join(labo, 'profil')), NEXUS_DATA_DIR: path.join(essai, 'donnees'), NEXUS_PORT: '5842', NEXUS_T3_PORT: String(port), NEXUS_T3_RELAIS_PORT: String(port + 1) };

const resultats = [];
const noter = (ok, titre, detail = '') => {
  resultats.push({ ok, titre, detail });
  console.log(`${ok === null ? ' INFO ' : ok ? '  OK  ' : 'ÉCHEC '} ${titre}${detail ? ' · ' + detail : ''}`);
};
async function sonde(v, action, options = {}) {
  const args = [path.join(import.meta.dirname, 'sonde.mjs'), '--nexus', depots[v], '--projet', projet, '--action', action];
  for (const [k, x] of Object.entries(options)) args.push('--' + k, String(x));
  const r = await commande(process.execPath, args, { env, delai: 90000, cwd: essai });
  const l = r.out.split('\n').findLast((x) => x.startsWith('@@'));
  return l ? JSON.parse(l.slice(2)) : { refus: 'Sonde muette : ' + (r.err || r.out).slice(-400) };
}
const t3 = (v, args, input) => commande(exe(v), args, { env, input, delai: 60000, cwd: home });
function lireBase(sql, ...p) {
  const db = new DatabaseSync(base, { readOnly: true, timeout: 5000 });
  try { return db.prepare(sql).all(...p); } finally { db.close(); }
}
const tete = () => lireBase('SELECT MAX(migration_id) n FROM effect_sql_migrations')[0].n;
const compter = () => Object.fromEntries(['orchestration_v2_projection_threads', 'orchestration_v2_projection_runs', 'orchestration_v2_projection_messages', 'orchestration_v2_projection_turn_items', 'projection_projects']
  .map((t) => [t.replace(/.*projection_/, ''), lireBase(`SELECT COUNT(*) n FROM ${t}`)[0].n]));
async function fini(id, statuts = ['completed', 'failed', 'interrupted', 'cancelled'], delai = 40000) {
  for (const fin = Date.now() + delai; Date.now() < fin; await attendre(400)) {
    const r = lireBase('SELECT status FROM orchestration_v2_projection_runs WHERE thread_id=? ORDER BY ordinal DESC LIMIT 1', id)[0];
    if (r && statuts.includes(r.status)) return r.status;
  }
  return 'delai';
}
const demarrer = async (v) => {
  const s = await demarrerT3({ exe: exe(v), home, port, env, journal: path.join(essai, `t3-${v}.log`) });
  noter(s.pret, `T3 ${v} démarre`, `${(s.ms / 1000).toFixed(1)} s, migration ${s.pret ? tete() : 'non lue'}`);
  return s;
};
const copier = (vers) => { fs.mkdirSync(vers, { recursive: true }); for (const f of fs.readdirSync(path.dirname(base))) if (/^(statev2\.sqlite.*|settings\.json|environment-id)$/.test(f)) fs.copyFileSync(path.join(path.dirname(base), f), path.join(vers, f)); };
const restaurer = (de) => { for (const f of ['statev2.sqlite', 'statev2.sqlite-wal', 'statev2.sqlite-shm']) fs.rmSync(path.join(path.dirname(base), f), { force: true }); for (const f of fs.readdirSync(de)) fs.copyFileSync(path.join(de, f), path.join(path.dirname(base), f)); };
const stable = (r) => JSON.stringify({ parFil: r.parFil, complet: r.complet, enAttente: r.enAttente, enCours: r.enCours, inventaire: r.inventaire, dotChoix: r.dotChoix });

/** Le même parcours dans chaque version : NEXUS puis Dot, avec réponses, accord, question, échec et arrêt. */
async function parcours(v, p) {
  const ids = {};
  const d = await sonde(v, 'discuter', { texte: `${p} simple`, contexte: 'oui' });
  noter(Boolean(d.id && d.runId), `${v} · NEXUS lance un fil par MCP`, d.refus || d.runtimeMode); ids.simple = d.id;
  if (d.id) noter(await fini(d.id) === 'completed', `${v} · le tour se termine`);
  const a = await sonde(v, 'discuter', { texte: `${p} accord [accord]` }); ids.accord = a.id;
  const q = await sonde(v, 'discuter', { texte: `${p} question [question]` }); ids.question = q.id;
  const e = await sonde(v, 'discuter', { texte: `${p} echec [echec]` });
  if (e.id) noter(await fini(e.id) === 'failed', `${v} · un échec est bien un échec`);
  for (let i = 0; i < 40 && lireBase("SELECT COUNT(*) n FROM orchestration_v2_projection_runtime_requests WHERE status='pending'")[0].n < 2; i++) await attendre(400);
  const r = await sonde(v, 'releve');
  const fil = (x) => r.parFil?.[Object.keys(r.parFil).find((k) => k.startsWith(`${p} ${x}`))];
  noter(r.version?.compatible === true && r.identite === true, `${v} · version et serveur reconnus`, r.version?.diagnostic || r.refus || '');
  noter(r.complet && r.source === 'sqlite', `${v} · inventaire complet par lecture directe`, r.refus || r.source);
  noter(fil('accord')?.fil.accord === true, `${v} · l’accord en attente est vu`);
  noter(fil('question')?.fil.question === true, `${v} · la question en attente est vue`);
  noter(fil('question')?.dotQuestion?.[0]?.options?.length === 2, `${v} · Dot lit la question et ses choix`, JSON.stringify(fil('question')?.dotQuestion));
  noter(fil('simple')?.reponse?.debut?.startsWith('Réponse factice'), `${v} · NEXUS lit la réponse finale`, fil('simple')?.reponse?.refus || '');
  noter(fil('simple')?.dotReponse?.includes('Réponse factice'), `${v} · Dot lit la réponse pour son bilan`);
  noter(r.inventaire?.occupe === true, `${v} · T3 occupé est vu comme occupé`);
  const m = `DOT-${v}-${p}`;
  const n = await sonde(v, 'dot', { texte: `${m}\nNouveau fil pour Dot` }); ids.dot = n.id;
  noter(Boolean(n.id), `${v} · Dot ouvre un fil (thread start)`, n.refus || '');
  if (n.id) {
    await fini(n.id);
    const s = await sonde(v, 'sonder', { fil: n.id, marque: m });
    noter(s.state === 'done' && s.text.includes('Réponse factice'), `${v} · Dot retrouve la réponse de sa consigne`, s.refus || s.state);
    const h = await sonde(v, 'hub', { fil: n.id, texte: 'Suite envoyée par le compagnon Dot' });
    noter(h.envoye === true, `${v} · le compagnon Dot vérifie puis répond (thread show, send)`, h.refus || `programme ${h.programme}`);
    await attendre(1500); await fini(n.id);
    const l = await sonde(v, 'lire', { fil: n.id });
    noter(l.messages?.filter((x) => x.role === 'assistant').length === 2, `${v} · les deux réponses sont dans le fil`, l.refus || '');
  }
  const c = await sonde(v, 'connexion'); noter(c.ok === true, `${v} · jeton de connexion de la page`, c.refus || '');
  const o = await sonde(v, 'ouvrir'); noter(Boolean(o.projetT3 && o.nouveau), `${v} · ouverture du projet dans l’Atelier`, o.refus || o.accord?.mode);
  const mode = lireBase("SELECT DISTINCT json_extract(payload_json,'$.runtimeMode') m FROM orchestration_v2_projection_threads").map((x) => x.m);
  noter(mode.length === 1 && mode[0] === 'approval-required', `${v} · tous les fils demandent un accord`, mode.join(', '));
  return ids;
}

let serveur;
try {
  // 1. Référence sous l'ancienne version.
  poser(ancien); ecrireReglages(home);
  serveur = await demarrer(ancien);
  await parcours(ancien, 'A');
  await serveur.arreter();
  // Un arrêt laisse des demandes ouvertes : l'ancienne version les referme à sa reprise. La référence se prend ensuite.
  serveur = await demarrer(ancien); await attendre(3000);
  const avant = await sonde(ancien, 'releve'), lignes = compter(), migration = tete();

  // 2. Une commande de la nouvelle version, serveur ancien allumé (Dot choisit le programme le plus récent installé).
  poser(nouveau);
  const fil = Object.values(avant.parFil).find((x) => x.fil.statut === 'completed').fil;
  const croise = await sonde(ancien, 'hub', { fil: fil.id, texte: 'Envoi croisé' });
  const brut = await t3(nouveau, ['thread', 'show', fil.id, '--messages', '1', '--json']);
  noter(null, `Décalage · Dot prend ${nouveau} dès qu’il est installé, serveur encore en ${ancien}`, croise.envoye ? 'il répond' : 'il ne répond plus · ' + (brut.err || brut.out).replace(/\s+/g, ' ').slice(0, 200));
  await attendre(1500); await fini(fil.id);
  noter(tete() === migration, 'Décalage · la base n’a pas été migrée, serveur allumé', `migration ${tete()}`);
  const jeton = await t3(nouveau, ['auth', 'pairing', 'create', '--ttl', '2m', '--label', 'BANC', '--json']);
  noter(null, `Décalage · auth ${nouveau} sur serveur ${ancien}`, jeton.code === 0 ? 'accepté' : (jeton.err || jeton.out).replace(/\s+/g, ' ').slice(0, 220));
  await serveur.arreter();
  copier(path.join(essai, 'sauvegarde'));

  // 3. La même commande, serveur éteint.
  const eteint = await t3(nouveau, ['thread', 'list', '--project', projet, '--json']);
  noter(null, `Serveur éteint · « thread list » ${nouveau}`, `code ${eteint.code}, migration ${migration} → ${tete()}`);
  const eteint2 = await t3(nouveau, ['auth', 'pairing', 'create', '--ttl', '2m', '--label', 'BANC', '--json']);
  noter(null, `Serveur éteint · « auth pairing » ${nouveau}`, `code ${eteint2.code}, migration ${migration} → ${tete()}`);
  if (tete() !== migration) {
    noter(null, 'DANGER · une simple commande de la nouvelle version migre la base');
    restaurer(path.join(essai, 'sauvegarde'));
  }

  // 4. Migration par le serveur, puis mêmes lectures.
  const reference = await (async () => { serveur = await demarrer(ancien); await attendre(3000); const r = await sonde(ancien, 'releve'); const l = compter(); await serveur.arreter(); return { r, l }; })();
  fs.rmSync(path.join(essai, 'sauvegarde'), { recursive: true, force: true }); copier(path.join(essai, 'sauvegarde'));
  serveur = await demarrer(nouveau); await attendre(3000);
  const apres = await sonde(nouveau, 'releve');
  noter(stable(apres) === stable(reference.r), 'Migration · NEXUS et Dot lisent exactement la même chose qu’avant');
  if (stable(apres) !== stable(reference.r)) fs.writeFileSync(path.join(essai, 'ecart.json'), JSON.stringify({ avant: reference.r, apres }, null, 2));
  noter(JSON.stringify(compter()) === JSON.stringify(reference.l), 'Migration · mêmes nombres de lignes', JSON.stringify(compter()));
  const suite = await sonde(nouveau, 'hub', { fil: fil.id, texte: 'Reprise après migration' });
  await attendre(1500);
  noter(suite.envoye === true && await fini(fil.id) === 'completed', 'Migration · un ancien fil reprend', suite.refus || '');
  await parcours(nouveau, 'B');
  // Ancienne commande face au nouveau serveur.
  const inverse = await t3(ancien, ['thread', 'list', '--project', projet, '--json']);
  noter(null, `Décalage · « thread list » ${ancien} sur serveur ${nouveau}`, inverse.code === 0 ? 'accepté' : (inverse.err || inverse.out).replace(/\s+/g, ' ').slice(0, 200));
  await serveur.arreter();

  // 5. Retour arrière.
  serveur = await demarrerT3({ exe: exe(ancien), home, port, env, journal: path.join(essai, 'retour-sans-restauration.log'), delai: 60000 });
  const journal = fs.readFileSync(path.join(essai, 'retour-sans-restauration.log'), 'utf8');
  noter(null, `Retour sans restaurer la base · T3 ${ancien}`, serveur.pret ? `démarre (HTTP 200), migration ${tete()}` : `refuse, code ${serveur.code} · ${journal.match(/[^\n]*(migration|BadState)[^\n]*/i)?.[0]?.slice(0, 260) || ''}`);
  await serveur.arreter();
  restaurer(path.join(essai, 'sauvegarde'));
  fs.rmSync(path.join(home, 'runtime', 'versions', nouveau)); // jonction seulement
  serveur = await demarrer(ancien); await attendre(3000);
  noter(stable(await sonde(ancien, 'releve')) === stable(reference.r), 'Retour avec restauration · état d’origine retrouvé à l’identique');
} catch (e) { noter(false, 'Banc interrompu', e.stack?.slice(0, 600)); }
finally { await serveur?.arreter?.(); }
fs.writeFileSync(path.join(essai, 'resultats.json'), JSON.stringify(resultats, null, 2));
const ko = resultats.filter((r) => r.ok === false).length;
console.log(`\n${resultats.filter((r) => r.ok).length} réussites, ${ko} échec(s), ${resultats.filter((r) => r.ok === null).length} constat(s).`);
process.exitCode = ko ? 1 : 0;
