import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const clipboard = fileURLToPath(new URL('../installation/presse-papiers.js', import.meta.url));
const problem = (message, statusCode = 500) => Object.assign(new Error(message), { statusCode });

/** Les routes décident si l'appel est local. Aucune commande ne passe par un shell. */
export async function openFolder(folder, { platform = process.platform, execute = run } = {}) {
  if (platform === 'win32') {
    // L'Explorateur rend parfois un code non nul même quand la fenêtre s'ouvre.
    void execute('explorer.exe', [folder], { windowsHide: false }).catch(() => {});
    return;
  }
  if (platform !== 'darwin') throw problem('Ouverture du dossier indisponible sur ce système.', 501);
  if (!path.posix.isAbsolute(folder)) throw problem('Un chemin absolu est requis.', 400);
  try {
    await execute('/usr/bin/open', ['-a', 'Finder', folder], { timeout: 10000 });
  } catch {
    throw problem('Le Finder n’a pas pu ouvrir ce dossier. Vérifie les droits d’accès du Mac.');
  }
}

export async function copyMacFiles(files, execute = run) {
  if (!files.length || !files.every(f => path.posix.isAbsolute(f) && !f.includes('\0'))) {
    throw problem('Fichiers du paquet invalides.', 400);
  }
  try {
    await execute('/usr/bin/osascript', ['-l', 'JavaScript', clipboard, ...files], { timeout: 15000 });
  } catch (cause) {
    if (process.env.GITHUB_ACTIONS === 'true') console.error(cause.stderr || cause.message);
    throw problem('Copie impossible. Ouvre le paquet dans le Finder et fais glisser ses images dans la conversation.');
  }
}

export function macOllama(custom, env = process.env, usable = isExecutable) {
  const candidates = [
    custom, '/Applications/Ollama.app/Contents/Resources/ollama',
    '/opt/homebrew/bin/ollama', '/usr/local/bin/ollama',
    ...(env.PATH || '').split(':').filter(d => d.startsWith('/')).map(d => path.posix.join(d, 'ollama')),
  ];
  return candidates.find(p => typeof p === 'string' && p.startsWith('/') &&
    path.posix.basename(p) === 'ollama' && usable(p)) || '';
}

function isExecutable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch { return false; }
}

let choosing = false;
// Aucune donnée fournie par le navigateur n’entre dans le script AppleScript.
const chooser = [
  'try',
  '  return POSIX path of (choose folder with prompt "Choisis le dossier de ton projet NEXUS")',
  'on error number -128',
  '  return ""',
  'end try',
].join('\n');

export async function chooseMacFolder({ local, platform = process.platform, execute = run }) {
  if (!local) throw problem('Le choix du dossier est réservé à la page locale.', 403);
  if (platform !== 'darwin') throw problem('Ce sélecteur demande macOS.', 501);
  if (choosing) throw problem('Une fenêtre de choix est déjà ouverte.', 409);
  choosing = true;
  try {
    const { stdout } = await execute('/usr/bin/osascript', ['-e', chooser], { timeout: 120000 });
    const file = String(stdout).replace(/\r?\n$/, '');
    if (!file) return { path: '' };
    if (!path.posix.isAbsolute(file) || /[\0\n\r]/.test(file)) throw Error('chemin inattendu');
    return { path: file === '/' ? file : file.replace(/\/$/, '') };
  } catch {
    throw problem('Choix du dossier indisponible. Dans le Finder, copie le chemin avec ⌥⌘C et colle-le ici.');
  } finally { choosing = false; }
}
