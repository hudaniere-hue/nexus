/**
 * Relance de NEXUS après une mise à jour (lancé détaché par server/mise-a-jour.mjs, journal : data/logs/mise-a-jour.log).
 *
 *   node server/relance-maj.mjs --racine <dossier NEXUS> --donnees <data> --port 4242 --ancien-pid <pid> --avant <commit>
 *
 * 1. Attend que l'ancien serveur soit arrêté.
 * 2. Si le gardien d'arrière-plan vit (data/logs/gardien.vivant récent), le laisse relancer NEXUS ;
 *    sinon (ou s'il ne l'a pas fait en 50 s) ouvre une nouvelle fenêtre « NEXUS » (Lancer-NEXUS.ps1 -NoBrowser).
 * 3. Attend que le nouveau serveur réponde (2 min). Sinon : revient à la version d'avant (`git reset --keep`),
 *    note « retour » dans data/mise-a-jour.json et relance l'ancienne version de la même façon.
 * Variable d'essai : NEXUS_MAJ_LANCEUR=node lance `node server/index.mjs` sans fenêtre au lieu de Lancer-NEXUS.ps1.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = {};
for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
const racine = args.racine;
const donnees = args.donnees;
const port = Number(args.port) || 4242;
const ancienPid = Number(args['ancien-pid']) || 0;
const avant = String(args.avant || '');
const fichierEtat = path.join(donnees, 'mise-a-jour.json');

const log = (t) => process.stdout.write(`${new Date().toISOString()}  [relance] ${t}\n`);
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

function vivant(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

async function sante() {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

/** Attend un serveur NEXUS qui n'est pas l'ancien. */
async function attendreNouveau(ms) {
  const fin = Date.now() + ms;
  while (Date.now() < fin) {
    const s = await sante();
    if (s?.ok && Number(s.pid) !== ancienPid) return s;
    await dormir(2000);
  }
  return null;
}

function gardienVivant() {
  try {
    return Date.now() - fs.statSync(path.join(donnees, 'logs', 'gardien.vivant')).mtimeMs < 90 * 1000;
  } catch {
    return false;
  }
}

function ouvrirNexus() {
  if (process.env.NEXUS_MAJ_LANCEUR === 'node' || process.platform !== 'win32') {
    const out = fs.openSync(path.join(donnees, 'logs', 'mise-a-jour.log'), 'a');
    spawn(process.execPath, [path.join(racine, 'server', 'index.mjs')], {
      cwd: racine, detached: true, stdio: ['ignore', out, out], windowsHide: true, env: { ...process.env, NEXUS_PORT: String(port) },
    }).unref();
    log('NEXUS relancé sans fenêtre.');
    return;
  }
  const ps1 = path.join(racine, 'Lancer-NEXUS.ps1');
  // Nouvelle fenêtre comme Lancer-NEXUS.bat, sans rouvrir le navigateur (la page déjà ouverte se recharge seule).
  const ligne = `"start "NEXUS - Cockpit Multi-IA" powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${ps1}" -NoBrowser -Port ${port}"`;
  spawn('cmd.exe', ['/d', '/s', '/c', ligne], { cwd: racine, detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
  log('Nouvelle fenêtre NEXUS ouverte.');
}

/** Relance (gardien ou fenêtre) et attend un serveur neuf. */
async function relancerEtAttendre(attenteMs) {
  if (gardienVivant()) {
    log('Gardien actif : il relance NEXUS.');
    const s = await attendreNouveau(50 * 1000);
    if (s) return s;
    log('Le gardien n’a pas relancé NEXUS en 50 s.');
  }
  if (await sante()) {
    // Quelqu'un l'a relancé entre-temps (gardien, ou la personne) : on attend juste qu'il réponde.
    return attendreNouveau(attenteMs);
  }
  ouvrirNexus();
  return attendreNouveau(attenteMs);
}

function lireEtat() {
  try {
    return JSON.parse(fs.readFileSync(fichierEtat, 'utf8'));
  } catch {
    return {};
  }
}

function ecrireEtat(etat) {
  const tmp = `${fichierEtat}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(etat, null, 2), 'utf8');
  fs.renameSync(tmp, fichierEtat);
}

async function main() {
  log(`Démarrage (ancien serveur PID ${ancienPid}, port ${port}).`);
  const finAttente = Date.now() + 30 * 1000;
  while (vivant(ancienPid) && Date.now() < finAttente) await dormir(500);
  if (vivant(ancienPid)) log('L’ancien serveur tourne encore après 30 s : on continue.');

  const s = await relancerEtAttendre(120 * 1000);
  if (s) {
    log(`NEXUS répond (version ${s.version || '?'}, PID ${s.pid}).`);
    const etat = lireEtat();
    if (etat.etat === 'en-cours') ecrireEtat({ ...etat, etat: 'ok', finiLe: new Date().toISOString() });
    return;
  }

  // La nouvelle version ne démarre pas : retour à la version d'avant.
  log('La nouvelle version ne répond pas après 2 min : retour à la version d’avant.');
  const etat = lireEtat();
  let message = 'La nouvelle version n’a pas démarré : NEXUS est revenu à la version d’avant.';
  if (/^[0-9a-f]{7,40}$/i.test(avant)) {
    try {
      execFileSync('git', ['reset', '--keep', avant], { cwd: racine, windowsHide: true, stdio: 'pipe', timeout: 30000 });
      log(`git reset --keep ${avant.slice(0, 12)} : fait.`);
    } catch (err) {
      message = `La nouvelle version n’a pas démarré, et le retour à la version d’avant a échoué (${String(err.stderr || err.message).trim().slice(0, 200)}). Demande à ton IA de regarder data\\logs\\mise-a-jour.log.`;
      log(message);
    }
  }
  ecrireEtat({ ...etat, etat: 'retour', message, finiLe: new Date().toISOString() });
  // Un serveur de la nouvelle version a pu se lancer à moitié et bloquer le port : on ne tue rien qu'on n'a pas lancé.
  const s2 = await relancerEtAttendre(90 * 1000);
  log(s2 ? `Version d’avant relancée (PID ${s2.pid}).` : 'NEXUS ne répond toujours pas : relance Lancer-NEXUS.bat et lis les erreurs de la fenêtre.');
}

main().catch((err) => {
  log(`Erreur : ${err?.stack || err}`);
  process.exitCode = 1;
});
