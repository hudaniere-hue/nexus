/**
 * Regarde ce qu'il y a sur ce PC, sans rien changer.
 *   node installation/diagnostic.mjs [--json]
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { codexCommand } from '../server/codex-quota.mjs';
import { NODE_MIN, RACINE, drapeau, lireJson, nodeSuffisant, portPris, versionDe } from './outils-communs.mjs';

function cartes() {
  if (process.platform !== 'win32') return [];
  const r = spawnSync('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}', '/s'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  const out = [];
  for (const bloc of String(r.stdout || '').split(/\r?\n(?=HKEY_)/)) {
    const nom = bloc.match(/^\s+DriverDesc\s+REG_SZ\s+(.+?)\s*$/m)?.[1];
    if (!nom || /basic display|remote display|virtual/i.test(nom)) continue;
    const taille = bloc.match(/HardwareInformation\.qwMemorySize\s+REG_QWORD\s+(0x[0-9a-f]+)/i)?.[1];
    if (!out.some((c) => c.nom === nom)) out.push({ nom, memoireGo: taille ? Math.round(Number(taille) / 1024 ** 3) : null });
  }
  return out;
}

// Installé par npm : un fichier .cmd, que NEXUS ne peut pas lancer directement.
const parNpm = (nom) => process.platform === 'win32' && spawnSync('where', [`${nom}.cmd`], { windowsHide: true }).status === 0;
const disque = (() => { try { const s = fs.statfsSync(RACINE); return Math.round((s.bavail * s.bsize) / 1024 ** 3); } catch { return null; } })();
const ollama = await lireJson('http://127.0.0.1:11434/api/tags');
const [codex, ...args] = codexCommand();
const r = {
  systeme: `${os.version()} (${os.release()})`,
  windows: process.platform === 'win32',
  mac: process.platform === 'darwin',
  architecture: os.arch(),
  memoireGo: Math.round(os.totalmem() / 1024 ** 3),
  disqueLibreGo: disque,
  cartes: cartes(),
  node: { version: process.versions.node, ok: nodeSuffisant(), minimum: NODE_MIN.join('.') },
  git: versionDe('git'),
  claude: versionDe('claude'),
  agy: versionDe('agy'),
  codex: versionDe(codex, [...args, '--version']),
  ollama: { installe: Boolean(versionDe('ollama')), ouvert: Boolean(ollama), modeles: (ollama?.models || []).map((m) => m.name) },
  comfyui: { port8188: Boolean(await lireJson('http://127.0.0.1:8188/system_stats')), port8000: Boolean(await lireJson('http://127.0.0.1:8000/system_stats')) },
  ports: { 4242: await portPris(4242), 4770: await portPris(4770), 4771: await portPris(4771) },
};
const assistant = Boolean(r.claude || r.agy || (r.codex && !process.env.NEXUS_NO_DOT));
r.pret = (r.windows || r.mac) && r.node.ok && (r.mac || assistant);
r.assistant = assistant;

r.dotHub = { guide: 'SETUP-DOT.md', configurationSeparee: true, verifie: false, message: 'La mise à jour installe le code. Dot Hub nécessite un setup séparé. Lis SETUP-DOT.md et contrôle les fonctions avec la personne.' };
if (drapeau('json')) console.log(JSON.stringify(r, null, 2));
else {
  const l = (ok, t) => console.log(`${ok === null ? '  --  ' : ok ? '  OK  ' : 'MANQUE'}  ${t}`);
  console.log('Diagnostic de NEXUS (rien n’est modifié)\n');
  if (r.mac) l(true, 'macOS · ' + r.architecture + (r.architecture === 'arm64' ? ' · Apple Silicon' : ' · Atelier T3 autonome indisponible sur Intel ou sous Rosetta'));
  else l(r.windows, r.windows ? `Windows : ${r.systeme}` : 'Système non pris en charge');
  l(r.node.ok, `Node.js ${r.node.version} (il faut ${r.node.minimum} ou plus récent)`);
  l(r.git ? true : null, `Git : ${r.git || 'absent (nécessaire pour les mises à jour)'}`);
  l(r.claude ? true : null, `Claude Code : ${r.claude || (parNpm('claude') ? 'installé par npm (claude.cmd) : il faut la version native' : 'absent')}`);
  l(r.agy ? true : null, `Antigravity (agy) : ${r.agy || 'absent'}`);
  l(r.codex ? true : null, `Codex pour Dot · ${r.codex || 'absent'}${process.env.NEXUS_NO_DOT ? ' (Dot désactivé)' : ''}`);
  if (!assistant) l(r.mac ? null : false, r.mac ? 'Projets et mémoire disponibles. Connecte un assistant pour les demandes IA.' : 'Claude Code, Antigravity ou Codex avec Dot');
  console.log('\nFacultatif :');
  l(r.ollama.installe || r.ollama.ouvert ? true : null, `Ollama : ${r.ollama.ouvert ? `${r.ollama.modeles.length} modèle(s)` : r.ollama.installe ? 'installé, pas ouvert' : 'absent'}`);
  l(r.comfyui.port8188 || r.comfyui.port8000 ? true : null, `ComfyUI : ${r.comfyui.port8188 ? 'ouvert sur le port 8188' : r.comfyui.port8000 ? 'ouvert sur le port 8000' : 'pas ouvert'}`);
  if (r.mac && r.architecture === 'arm64') l(null, 'Mémoire unifiée du Mac, partagée entre les applications et le GPU.');
  else l(null, `Carte graphique : ${r.cartes.map((c) => `${c.nom}${c.memoireGo ? ` (${c.memoireGo} Go)` : ''}`).join(', ') || 'non reconnue'}`);
  l(null, `Mémoire du PC : ${r.memoireGo} Go · place libre : ${disque ?? '?'} Go`);
  for (const [p, pris] of Object.entries(r.ports)) if (pris) l(null, `Le port ${p} est déjà occupé (NEXUS tourne peut-être déjà)`);
  l(null, r.dotHub.message);
  console.log(r.pret ? '\nL’essentiel est là : NEXUS peut être lancé.' : '\nIl manque l’essentiel : voir les lignes MANQUE.');
}
process.exitCode = r.pret ? 0 : 1;
