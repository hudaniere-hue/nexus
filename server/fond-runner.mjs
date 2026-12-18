#!/usr/bin/env node
/**
 * Programme intermédiaire d'un travail de fond (version 1.11.0, fiche B5 de l'audit).
 *
 * NEXUS le lance détaché (il survit à un redémarrage de NEXUS) avec le chemin d'un fichier de lancement :
 *   node fond-runner.mjs <data/fonds/<id>.lancement.json>
 * Il lance la vraie commande (déjà contrôlée par NEXUS : liste fermée de types, pas d'interpréteur de commandes),
 * envoie sa sortie dans data/fonds/<id>.log, et tient data/fonds/<id>.json à jour :
 *   en-cours → fini (code 0) | echec | arrete (demande d'arrêt) | delai-depasse.
 * NEXUS n'écrit dans ce fichier d'état que lorsque ce programme n'existe plus (travail « interrompu »).
 * Arrêt demandé par NEXUS : fichier <id>.stop, puis fin de l'arbre de la commande ; ce programme écrit « arrete ».
 */
import fs from 'node:fs';
import { spawn, execFile } from 'node:child_process';

const specFile = process.argv[2];
let spec;
try {
  spec = JSON.parse(fs.readFileSync(specFile, 'utf8'));
} catch (err) {
  process.stderr.write(`Fichier de lancement illisible : ${err.message}\n`);
  process.exit(2);
}
const { stateFile, logFile, stopFile } = spec;

function readState() {
  try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return {}; }
}
function writeState(patch) {
  const next = { ...readState(), ...patch };
  const tmp = `${stateFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, stateFile); return; } catch (err) {
      // Windows : le fichier peut être ouvert en lecture un instant par NEXUS ; on réessaie.
      if (i >= 20) { try { fs.rmSync(tmp, { force: true }); } catch { /* rien */ } throw err; }
      const until = Date.now() + 50; while (Date.now() < until) { /* attente courte */ }
    }
  }
}
const stamp = () => new Date().toISOString();
const logFd = fs.openSync(logFile, 'a');
// Heure du PC dans le journal (lisible) ; heure universelle dans le fichier d'état.
const localStamp = () => new Date().toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const note = (text) => {
  try {
    const first = fs.fstatSync(logFd).size === 0;
    fs.writeSync(logFd, `${first ? '' : '\n'}[NEXUS ${localStamp()}] ${text}\n`);
  } catch { /* journal plein ou fermé */ }
};

writeState({ status: 'en-cours', pid: process.pid, runnerStartedAt: stamp() });
note(`Lancement : ${spec.apercu}`);

const env = { ...process.env, ...(spec.env || {}) };
import { spawnJob, killTree } from './proc.mjs';
let child;
try {
  child = spawnJob(spawn, spec.exe, spec.argv, { cwd: spec.cwd, env, windowsHide: true, shell: false, stdio: ['ignore', logFd, logFd] });
} catch (err) {
  note(`Lancement impossible : ${err.message}`);
  writeState({ status: 'echec', finishedAt: stamp(), exitCode: null, erreur: `Lancement impossible : ${err.message}` });
  process.exit(1);
}

let reason = '';
let finished = false;
function killChildTree() {
  if (!child?.pid) return;
  if (process.platform === 'win32') execFile('taskkill', ['/F', '/T', '/PID', String(child.pid)], { windowsHide: true, timeout: 15000 }, () => {});
  else killTree(child);
}

child.on('spawn', () => writeState({ childPid: child.pid, childStartedAt: stamp() }));
child.on('error', (err) => {
  if (finished) return;
  finished = true;
  note(`Erreur : ${err.message}`);
  writeState({ status: 'echec', finishedAt: stamp(), exitCode: null, erreur: err.message });
  process.exit(1);
});

// Délai (facultatif) : au-delà, la commande et ce qu'elle a lancé sont arrêtés.
let delayTimer = null;
if (Number(spec.delaiSec) > 0) {
  delayTimer = setTimeout(() => { reason = 'delai'; note(`Délai dépassé (${spec.delaiSec} s) : arrêt.`); killChildTree(); }, Number(spec.delaiSec) * 1000);
}
// Demande d'arrêt de NEXUS : un fichier <id>.stop (vu même si NEXUS a redémarré entre-temps).
const stopWatch = setInterval(() => {
  if (!reason && fs.existsSync(stopFile)) { reason = 'arret'; note('Arrêt demandé dans NEXUS.'); killChildTree(); }
}, 1000);

child.on('close', (code, signal) => {
  if (finished) return;
  finished = true;
  clearTimeout(delayTimer);
  clearInterval(stopWatch);
  if (!reason && fs.existsSync(stopFile)) reason = 'arret';
  const status = reason === 'arret' ? 'arrete' : reason === 'delai' ? 'delai-depasse' : code === 0 ? 'fini' : 'echec';
  note(`Fin : ${status}${Number.isInteger(code) ? ` (code ${code})` : signal ? ` (${signal})` : ''}.`);
  writeState({ status, finishedAt: stamp(), exitCode: Number.isInteger(code) ? code : null, erreur: status === 'delai-depasse' ? `Délai dépassé (${spec.delaiSec} s) : arrêté.` : '' });
  try { fs.closeSync(logFd); } catch { /* déjà fermé */ }
  process.exit(0);
});
