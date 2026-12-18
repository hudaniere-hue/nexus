/**
 * Installe T3 Code (l'Atelier de NEXUS) dans le dossier t3\ de NEXUS, puis l'inscrit dans les réglages.
 *   node installation/installer-t3.mjs --oui        (environ 500 Mo)
 * La version est figée. Rien n'est installé dans Windows : effacer le dossier t3\ suffit à tout retirer.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { RACINE, T3_VERSION, arreter, drapeau, nodeSuffisant } from './outils-communs.mjs';

if (process.platform === 'darwin') {
  const { installMacT3 } = await import('./t3-mac.mjs');
  try { await installMacT3(); } catch (e) { arreter(e.message); }
} else {
const EMPREINTE = 'sha512-OYz0RAdFQosoufYy9wHMN/d2rR3T9KXPDolC/UJd5RwRe5HXElBNgWwXE9B+KSP0keJ6q+eDFi1gDRDxxZ1gSw==';
if (!nodeSuffisant()) arreter('Node.js est trop ancien : lance d’abord installation/diagnostic.mjs.');
if (!drapeau('oui')) arreter(`T3 Code ${T3_VERSION} va être téléchargé depuis npm et GitHub (environ 500 Mo, licence MIT). Si la personne est d’accord, relance avec --oui.`);

const base = path.join(RACINE, 't3');
const lanceur = path.join(base, 'lanceur');
const home = path.join(base, 'home');
const cli = path.join(lanceur, 'node_modules', 't3', 'bin', 't3.mjs');
fs.mkdirSync(lanceur, { recursive: true });
fs.mkdirSync(home, { recursive: true });

console.log(`1/3  Lanceur de T3 Code ${T3_VERSION}…`);
fs.writeFileSync(path.join(lanceur, 'package.json'), `${JSON.stringify({ name: 'nexus-t3-lanceur', private: true, dependencies: { t3: T3_VERSION } }, null, 2)}\n`);
// npm est un fichier .cmd sous Windows : il faut l'interpréteur ; la commande est fixe, sans texte venu d'ailleurs.
const npm = spawnSync('npm install --ignore-scripts --no-audit --no-fund', { cwd: lanceur, shell: true, stdio: 'inherit' });
if (npm.status !== 0 || !fs.existsSync(cli)) arreter('npm n’a pas pu installer le lanceur de T3 (voir le message au-dessus).');
const verrou = JSON.parse(fs.readFileSync(path.join(lanceur, 'package-lock.json'), 'utf8')).packages?.['node_modules/t3'];
if (verrou?.version !== T3_VERSION || verrou?.integrity !== EMPREINTE) arreter('Le lanceur reçu n’est pas celui attendu (empreinte différente) : installation arrêtée, T3 n’est pas lancé.');

console.log('2/3  Programme de T3 Code (le plus gros morceau)…');
const env = { ...process.env, T3CODE_HOME: home, T3CODE_TELEMETRY_ENABLED: 'false', DO_NOT_TRACK: '1' };
const run = spawnSync(process.execPath, [cli, '--version'], { env, stdio: 'inherit', windowsHide: true });
const exe = path.join(home, 'runtime', 'versions', T3_VERSION, process.platform === 'win32' ? 't3.exe' : 't3');
if (run.status !== 0 || !fs.existsSync(exe)) arreter('T3 Code n’a pas pu être téléchargé ou lancé (voir le message au-dessus). Relance la même commande pour réessayer.');

console.log('3/3  Réglage de NEXUS…');
const { saveSettings, getSettings } = await import('../server/store.mjs');
const avant = (await getSettings()).t3 || {};
await saveSettings({ t3: { ...avant, home, cli, actif: true } });
console.log(`\nT3 Code ${T3_VERSION} est installé. Redémarre NEXUS pour qu’il le lance.`);
}
