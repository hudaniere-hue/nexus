/**
 * Mise à jour de NEXUS depuis son dépôt Git (bouton « Mettre à jour » de la page).
 *
 * Principe (version partagée, installée par `git clone`) :
 *  - vérifier : `git fetch`, puis comparer la branche locale à celle du dépôt (en retard, en avance, divergée) ;
 *    la version et les notes viennent du package.json et du CHANGEMENTS.md du dépôt ;
 *  - mettre à jour : seulement si rien ne tourne et si aucun fichier suivi n'a été modifié à la main,
 *    puis `git merge --ff-only` (avance seulement : rien n'est fusionné ni écrasé), puis redémarrage ;
 *  - redémarrer : un petit programme détaché (`server/relance-maj.mjs`) attend la fin de ce serveur,
 *    laisse le gardien le relancer ou ouvre une nouvelle fenêtre, et, si la nouvelle version ne démarre pas
 *    en 2 min, revient à la version d'avant (`git reset --keep`) et relance celle-ci.
 * Les données (`data/`) et l'Atelier (`t3/`) sont hors de Git : jamais touchés.
 * Sans Git, ou dans un dossier qui n'est pas un clone, tout est simplement indisponible (rien ne s'affiche).
 */
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { T3_VERSION } from './t3-version.mjs';

const VERIF_MS = 6 * 60 * 60 * 1000; // vérification automatique toutes les 6 h
const FETCH_TIMEOUT_MS = 60 * 1000;

let cfg = null; // { root, dataDir, port, relancer }
let cache = null; // dernier résultat de vérification
let enCours = null; // promesse de vérification en cours
let miseAJourLancee = false;
let minuteur = null;

export function configurerMiseAJour({ root, dataDir, port = 4242, relancer = null, canalMac = false } = {}) {
  cfg = { root, dataDir, port, relancer, canalMac };
  cache = null;
  enCours = null;
  miseAJourLancee = false;
}

const fichierEtat = () => path.join(cfg.dataDir, 'mise-a-jour.json');
const fichierJournal = () => path.join(cfg.dataDir, 'logs', 'mise-a-jour.log');

function git(args, { timeout = 30000 } = {}) {
  return new Promise((resolve) => {
    execFile('git', args, {
      cwd: cfg.root,
      timeout,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', LC_ALL: 'C' },
    }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? (err.code ?? 1) : 0, out: String(stdout || '').replace(/\s+$/, ''), err: String(stderr || err?.message || '').trim() });
    });
  });
}

async function lireEtat() {
  try {
    return JSON.parse(await fs.readFile(fichierEtat(), 'utf8'));
  } catch {
    return null;
  }
}

async function ecrireEtat(etat) {
  await fs.mkdir(path.dirname(fichierEtat()), { recursive: true });
  const tmp = `${fichierEtat()}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(etat, null, 2), 'utf8');
  await fs.rename(tmp, fichierEtat());
}

function versionDe(texteJson) {
  try {
    return String(JSON.parse(texteJson).version || '');
  } catch {
    return '';
  }
}

/** Comparer les épingles sans exécuter le code distant. Une correction de l’installateur ne suffit pas. */
export function versionT3Annoncee(source) {
  return String(source).match(/^\s*(?:export\s+)?const\s+(?:T3_)?VERSION\s*=\s*['"](\d+\.\d+\.\d+(?:[-+][\w.-]+)?)['"]/m)?.[1] || '';
}

async function changementT3(fichiers) {
  // Les deux derniers chemins servent pour les anciennes versions de NEXUS.
  const sources = ['server/t3-version.mjs', 'installation/outils-communs.mjs', 'installation/installer-t3.mjs'];
  if (!sources.some((f) => fichiers.includes(f))) return false;
  for (const nom of sources) {
    const r = await git(['show', `@{u}:${nom}`]);
    const cible = r.ok && versionT3Annoncee(r.out);
    if (cible) return cible !== T3_VERSION;
  }
  return false;
}

/** « 1.21.0 » → [1, 21, 0] ; comparaison de la base puis de la préversion Mac. */
function compareVersions(a, b) {
  const pa = String(a).split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b).split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  // Les canaux alpha, bêta et RC Mac peuvent partager la même base Windows.
  const pre = text => {
    const m = /-mac\.(alpha|beta|rc)\.(\d+)$/.exec(text);
    return m ? [1 + ['alpha', 'beta', 'rc'].indexOf(m[1]), Number(m[2])] : [4, 0];
  };
  const [canalA, nA] = pre(a);
  const [canalB, nB] = pre(b);
  return canalA - canalB || nA - nB;
}

/** Sections de CHANGEMENTS.md plus récentes que la version locale (« ## 1.21.0 … »), 6 000 caractères au plus. */
export function notesDepuis(changements, versionLocale) {
  const sections = String(changements || '').split(/^(?=## )/m).filter((s) => s.startsWith('## '));
  const nouvelles = sections.filter((s) => {
    const v = (s.match(/^##\s+v?(\d+\.\d+\.\d+(?:-mac\.(?:alpha|beta|rc)\.\d+)?)/) || [])[1];
    if (versionLocale?.includes('-mac.') && !v?.includes('-mac.')) return false;
    return v && (!versionLocale || compareVersions(v, versionLocale) > 0);
  });
  // Sans version locale lisible : la plus récente seulement. Aucune section plus récente : pas de notes.
  const texte = (versionLocale ? nouvelles : sections.slice(0, 1)).join('\n').trim();
  return texte.length > 6000 ? `${texte.slice(0, 6000)}\n\n… (suite dans CHANGEMENTS.md)` : texte;
}

/** Dépôt utilisable ? Rend { ok, raison, branche, amont }. */
async function depot() {
  if (!cfg?.root || !fsSync.existsSync(path.join(cfg.root, '.git'))) return { ok: false, raison: 'pas-git' };
  const v = await git(['--version']);
  if (!v.ok) return { ok: false, raison: 'git-absent' };
  const branche = await git(['rev-parse', '--abbrev-ref', 'HEAD']);
  if (!branche.ok || branche.out === 'HEAD') return { ok: false, raison: 'pas-de-branche' };
  const amont = await git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  if (!amont.ok) return { ok: false, raison: 'pas-de-depot-distant' };
  if (cfg.canalMac && (branche.out !== 'macos' || amont.out !== 'origin/macos')) return { ok: false, raison: 'canal-mac' };
  return { ok: true, branche: branche.out, amont: amont.out };
}

async function versionLocale() {
  try {
    return versionDe(await fs.readFile(path.join(cfg.root, 'package.json'), 'utf8'));
  } catch {
    return '';
  }
}

const RAISONS = {
  'canal-mac': 'Par précaution, cette édition ne se met à jour que depuis la branche macos suivie sur origin/macos.',
  'pas-git': 'NEXUS n’a pas été installé avec Git : la mise à jour se fait à la main.',
  'git-absent': 'Git n’est pas installé ou pas trouvé : la mise à jour se fait à la main.',
  'pas-de-branche': 'Le dossier de NEXUS n’est sur aucune branche (version figée) : mise à jour à la main.',
  'pas-de-depot-distant': 'Ce dossier ne suit aucun dépôt en ligne : mise à jour à la main.',
};

/**
 * Vérifie s'il y a une mise à jour. `reseau: false` : sans `git fetch` (compare à ce qui a déjà été téléchargé).
 * Le résultat est gardé : `etatMiseAJour()` le rend sans relancer Git.
 */
export async function verifierMiseAJour({ reseau = true } = {}) {
  if (!cfg) throw new Error('Mise à jour : non configurée.');
  if (enCours) return enCours;
  enCours = (async () => {
    const maintenant = new Date().toISOString();
    const d = await depot();
    if (!d.ok) {
      cache = { possible: false, raison: d.raison, message: RAISONS[d.raison] || '', verifieLe: maintenant };
      return cache;
    }
    let erreurReseau = '';
    if (reseau) {
      const f = await git(['fetch', '--quiet', '--no-tags', 'origin'], { timeout: FETCH_TIMEOUT_MS });
      if (!f.ok) erreurReseau = f.err.split('\n').slice(-2).join(' ').slice(0, 300) || 'git fetch a échoué.';
    }
    const [local, distant, compte] = await Promise.all([
      git(['rev-parse', 'HEAD']),
      git(['rev-parse', '@{u}']),
      git(['rev-list', '--left-right', '--count', 'HEAD...@{u}']),
    ]);
    const [avance, retard] = (compte.out.split(/\s+/).map((x) => parseInt(x, 10) || 0));
    const vLocale = await versionLocale();
    const out = {
      possible: true,
      verifieLe: maintenant,
      erreurReseau,
      branche: d.branche,
      amont: d.amont,
      versionLocale: vLocale,
      commitLocal: local.out.slice(0, 12),
      commitDistant: distant.out.slice(0, 12),
      enRetard: retard,
      enAvance: avance,
      disponible: retard > 0 && avance === 0,
    };
    if (retard > 0) {
      const [pkg, chg, noms] = await Promise.all([
        git(['show', '@{u}:package.json']),
        git(['show', '@{u}:CHANGEMENTS.md']),
        git(['diff', '--name-only', 'HEAD', '@{u}']),
      ]);
      out.versionDistante = versionDe(pkg.out) || '';
      out.notes = notesDepuis(chg.out, vLocale);
      const fichiers = noms.out ? noms.out.split('\n') : [];
      out.fichiersChanges = fichiers.length;
      out.t3Change = await changementT3(fichiers);
      if (avance > 0) out.message = 'Ce dossier a des changements à lui (commits) que le dépôt n’a pas : la mise à jour automatique n’est pas possible. Demande à ton IA de regarder `git status` et `git log`.';
    }
    cache = out;
    return out;
  })().finally(() => { enCours = null; });
  return enCours;
}

/** État pour la page : dernière vérification + suivi de la dernière mise à jour (data/mise-a-jour.json). */
export async function etatMiseAJour() {
  if (!cfg) return { possible: false, raison: 'non-configure' };
  const base = cache || await verifierMiseAJour({ reseau: false }).catch(() => ({ possible: false }));
  const suivi = await lireEtat();
  // La version proposée est celle qui vient d'échouer sur ce PC (retour automatique) : la page le dit.
  const dejaEchouee = Boolean(base.disponible && suivi?.etat === 'retour' && suivi.apres && base.commitDistant && suivi.apres.startsWith(base.commitDistant));
  return { ...base, ...(base.possible ? { versionLocale: await versionLocale() } : {}), dejaEchouee, enCours: miseAJourLancee, suivi: suivi && !suivi.vu ? suivi : null };
}

/** Fichiers suivis modifiés à la main (ils empêchent la mise à jour : rien n'est écrasé). */
async function modificationsLocales() {
  const st = await git(['status', '--porcelain', '--untracked-files=no']);
  if (!st.ok) return [`(git status a échoué : ${st.err.slice(0, 200)})`];
  return st.out ? st.out.split('\n').map((l) => l.slice(3).trim()).filter(Boolean) : [];
}

function erreur(status, code, message, extra = {}) {
  return Object.assign(new Error(message), { statusCode: status, code, ...extra });
}

/**
 * Met NEXUS à jour puis le redémarre. `occupe()` rend la liste des raisons de ne pas redémarrer maintenant
 * (IA qui répond, création d'images…). `cible` : un commit précis (retour à la version d'avant) au lieu du dépôt.
 * Rend { avant, apres, versionAvant, versionApres } ; le redémarrage suit (process.exit) via `cfg.relancer`.
 */
export async function lancerMiseAJour({ occupe = async () => [], retour = false } = {}) {
  if (!cfg) throw erreur(500, 'maj-config', 'Mise à jour : non configurée.');
  if (miseAJourLancee) throw erreur(409, 'maj-en-cours', 'Une mise à jour est déjà en cours : NEXUS redémarre.');
  const d = await depot();
  if (!d.ok) throw erreur(409, d.raison, RAISONS[d.raison] || 'Mise à jour impossible.');
  const suivi = await lireEtat();
  let cible = '';
  if (retour) {
    if (!suivi?.avant || suivi.etat !== 'ok' || suivi.sens !== 'mise-a-jour') throw erreur(409, 'pas-de-retour', 'Aucune version d’avant à reprendre.');
    cible = suivi.avant;
  } else {
    const v = await verifierMiseAJour({ reseau: true });
    if (v.erreurReseau && !v.enRetard) throw erreur(502, 'reseau', `Le dépôt n’a pas pu être lu : ${v.erreurReseau}`);
    if (v.enAvance > 0) throw erreur(409, 'diverge', v.message || 'Mise à jour automatique impossible.');
    if (!v.enRetard) throw erreur(409, 'a-jour', 'NEXUS est déjà à jour.');
  }
  const modifs = await modificationsLocales();
  if (modifs.length) {
    throw erreur(409, 'modifs-locales', `Des fichiers de NEXUS ont été modifiés sur ce PC : rien n’est écrasé. Demande à ton IA quoi en faire (« mets NEXUS à jour »), ou annule ces changements. Fichiers : ${modifs.slice(0, 12).join(', ')}${modifs.length > 12 ? '…' : ''}`, { fichiers: modifs });
  }
  const raisons = await occupe();
  if (raisons.length) throw erreur(409, 'occupe', `Pas maintenant : ${raisons.join(' ')} Réessaie quand c’est fini.`, { reasons: raisons });

  const avant = (await git(['rev-parse', 'HEAD'])).out;
  const versionAvant = await versionLocale();
  if (retour) await garderLivrables(versionAvant);
  const r = retour ? await git(['reset', '--keep', cible]) : await git(['merge', '--ff-only', '@{u}']);
  if (!r.ok) throw erreur(500, 'git', `Git a refusé : ${r.err.split('\n').slice(0, 4).join(' ').slice(0, 400)} (rien n’a changé)`);
  const apres = (await git(['rev-parse', 'HEAD'])).out;
  const versionApres = await versionLocale();
  const etat = {
    etat: 'en-cours',
    sens: retour ? 'retour-manuel' : 'mise-a-jour',
    avant,
    apres,
    versionAvant,
    versionApres,
    lanceLe: new Date().toISOString(),
    notes: retour ? '' : (cache?.notes || ''),
    // Après un retour manuel, plus de « version d'avant » à reprendre : on garde la paire pour l'information.
  };
  await ecrireEtat(etat);
  miseAJourLancee = true;
  journal(`${retour ? 'Retour' : 'Mise à jour'} ${versionAvant || avant.slice(0, 8)} → ${versionApres || apres.slice(0, 8)} : redémarrage.`);
  const relancer = cfg.relancer || relancerNexus;
  relancer({ avant, apres });
  return { avant, apres, versionAvant, versionApres };
}

/**
 * Avant la 1.29, le nettoyage ne connaît que l'épingle : il effacerait plus tard des versions annotées ou validées.
 * Un retour garde donc une copie de data/apercus dans data/sauvegardes-maj. Sans copie, pas de retour.
 */
async function garderLivrables(version) {
  const source = path.join(cfg.dataDir, 'apercus');
  if (!fsSync.existsSync(source)) return;
  const cible = path.join(cfg.dataDir, 'sauvegardes-maj', `apercus-${version || 'avant-retour'}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`);
  try { await fs.cp(source, cible, { recursive: true }); }
  catch (e) { throw erreur(500, 'sauvegarde', `Les livrables n’ont pas pu être copiés avant le retour (${e.code || 'erreur'}) : rien n’a changé.`); }
  journal(`Livrables copiés avant le retour : ${path.basename(cible)}.`);
}

function journal(texte) {
  try {
    fsSync.mkdirSync(path.dirname(fichierJournal()), { recursive: true });
    fsSync.appendFileSync(fichierJournal(), `${new Date().toISOString()}  ${texte}\n`, 'utf8');
  } catch { /* rien */ }
}

/** Lance le programme de relance (détaché) puis arrête ce serveur peu après (la réponse HTTP part d'abord). */
function relancerNexus({ avant }) {
  const script = path.join(cfg.root, 'server', 'relance-maj.mjs');
  const log = fsSync.openSync(fichierJournal(), 'a');
  const child = spawn(process.execPath, [script,
    '--racine', cfg.root, '--donnees', cfg.dataDir, '--port', String(cfg.port),
    '--ancien-pid', String(process.pid), '--avant', avant,
  ], { detached: true, stdio: ['ignore', log, log], windowsHide: true, env: process.env });
  child.unref();
  setTimeout(() => process.exit(0), 1500);
}

/** Au démarrage : une mise à jour « en cours » dont le commit est bien celui-ci a réussi (ce serveur démarre). */
export async function finirMiseAJourAuDemarrage() {
  if (!cfg) return;
  const etat = await lireEtat();
  if (!etat || etat.etat !== 'en-cours') return;
  const head = (await git(['rev-parse', 'HEAD'])).out;
  if (head && head === etat.apres) {
    await ecrireEtat({ ...etat, etat: 'ok', finiLe: new Date().toISOString() });
    journal(`Démarrage de ${etat.versionApres || head.slice(0, 8)} : réussi.`);
  }
}

/** La personne a lu le message de fin de mise à jour : il ne s'affiche plus. */
export async function marquerVu() {
  const etat = await lireEtat();
  if (etat && etat.etat !== 'en-cours') await ecrireEtat({ ...etat, vu: true });
  return { ok: true };
}

/** Vérification automatique : 1 min après le démarrage, puis toutes les 6 h (jamais sans dépôt Git). */
export function demarrerVerificationAuto() {
  if (minuteur || process.env.NEXUS_NO_MAJ_CHECK) return;
  const tour = () => { verifierMiseAJour({ reseau: true }).catch(() => {}); };
  const premier = setTimeout(async () => {
    const d = await depot().catch(() => ({ ok: false }));
    if (!d.ok) return;
    tour();
    minuteur = setInterval(tour, VERIF_MS);
    minuteur.unref?.();
  }, 60 * 1000);
  premier.unref?.();
  minuteur = premier;
}
