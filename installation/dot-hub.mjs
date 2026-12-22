// Configuration locale volontaire. Le bouton de mise à jour ne lance jamais ce script.
import { join, resolve, dirname, isAbsolute, relative, sep } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { existsSync, realpathSync, statSync, copyFileSync, chmodSync, readFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { createRequire } from 'node:module';
import { readOwn, replaceOwn, exactDir, notebook } from '../dot-hub/integration/nexus/notebook.mjs';
import { inAgyProfile, checkConfig } from '../dot-hub/src/providers/helium.mjs';
import { binary, inspect } from '../dot-hub/src/providers/cli.mjs';
import { hubVersion } from '../dot-hub/integration/nexus/hub.mjs';
import { cutMail, mailbox, saveMail } from '../dot-hub/integration/nexus/mail.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const app = process.platform === 'darwin' && root.includes('.app/Contents/Resources/');
const data = resolve(
  process.env.NEXUS_DATA_DIR ||
    (app ? join(homedir(), 'Library/Application Support/NEXUS Mac/data') : join(root, 'data')),
);
const profile = join(data, '.local', 'dot-hub', 'hub');
const options = join(profile, 'dot-options.json');
const win = process.platform === 'win32';
const bin = win ? 'DotVoiceKeys.exe' : 'DotVoiceKeys';
const base = join(root, 'dot-hub');
const native = join(base, 'node_modules/node-pty/prebuilds', process.platform + '-' + process.arch);
const check = (ok, message) => {
  if (!ok) throw Error(message);
};
function dependencies() {
  const require = createRequire(join(base, 'package.json'));
  for (const name of ['@xterm/headless', 'ical.js', 'postal-mime', 'node-pty']) require.resolve(name);
  if (process.platform === 'darwin' && !app) chmodSync(join(native, 'spawn-helper'), 0o755);
  require('node-pty');
  require('@xterm/headless');
}
function helper(dir) {
  const target = join(dir, bin);
  const source = join(base, 'integration/nexus/VoiceKeys');
  const opts = { windowsHide: true, stdio: 'pipe', timeout: 45000 };
  if (win)
    execFileSync(
      join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
      ['/nologo', '/target:exe', '/optimize+', '/out:' + target, source + '.cs'],
      opts,
    );
  else if (app) {
    copyFileSync(join(dirname(process.execPath), bin), target);
    chmodSync(target, 0o755);
  } else
    execFileSync(
      '/usr/bin/xcrun',
      [
        'clang', '-framework', 'Carbon', '-framework', 'ApplicationServices',
        '-Wno-deprecated-declarations', source + '.c', '-o', target,
      ],
      opts,
    );
}
function inside(parent, child) {
  const r = relative(parent, child);
  return r !== '..' && !r.startsWith('..' + sep) && !isAbsolute(r);
}
export function install({ vault, t3, keys, reply, dir = profile }) {
  const config = join(dir, 'dot-options.json');
  const previous = readOwn(config, 2048);
  const existing = JSON.parse(previous || '{}');
  check(
    isAbsolute(vault) && statSync(vault).isDirectory(),
    'Choisir un coffre local existant, avec son chemin absolu.',
  );
  const location = realpathSync.native(vault);
  check(!inside(location, resolve(root)), 'Le coffre ne doit pas contenir le code de NEXUS.');
  check(
    !inside(root, location) && !inside(data, location) && !inside(location, data),
    'Séparer le coffre du code et des données NEXUS.',
  );
  const book = join(location, 'Dot personnel');
  check(
    !existsSync(book) || existing.vault === location,
    'Dot personnel existe déjà. Choisir un coffre distinct pour éviter tout mélange.',
  );
  const text = readOwn(join(base, 'GUIDE-DOT.md'), 20000);
  check(text?.startsWith('# Guide de Dot'), 'Guide absent.');
  exactDir(dir);
  if (keys) helper(dir);
  const notes = notebook(book);
  notes.style();
  const guide = join(book, 'Guide de Dot.md');
  if (!existsSync(guide)) replaceOwn(guide, null, text);
  const next = {
    enabled: true,
    projects: 'all-state-journal',
    vault: location,
    keys: !!keys,
    nativePermissionsVersion: 2,
    t3: t3 ? { enabled: true, home: t3, version: '0.1.16', reply: !!reply } : null,
  };
  replaceOwn(config, previous, JSON.stringify(next, null, 2) + '\n');
}
/** Relier Gmail par le script Google de la personne. Essaie d'abord, garde ensuite. N'affiche aucun mail. */
export async function linkMail(line, dir = profile, options = {}) {
  await mailbox(dir, { ...options, line }).ask('chercher', { nombre: 1 });
  await saveMail(dir, line, options.seal);
}
async function askMail() {
  check(process.stdin.isTTY && process.stdout.isTTY, 'Ouvre un terminal interactif : la clé ne doit passer ni par un fichier, ni par une discussion.');
  const io = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const url = (await io.question('Adresse de l’application Web (finit par /exec) : ')).trim();
    const key = (await io.question('Clé affichée par « cle » : ')).trim();
    // Ne pas laisser la clé à l'écran.
    process.stdout.write('\x1b[1A\x1b[2KClé reçue. Vérification…\n');
    await linkMail(url + '#' + key);
  } finally {
    io.close();
  }
}
async function main() {
  const flags = [
    'connexion',
    'oui',
    'partager-projets',
    't3',
    'reponses',
    'raccourcis',
    'desactiver',
    'verifier',
    'modules',
    'mails',
    'couper-mails',
  ];
  const { values: a } = parseArgs({
    options: {
      coffre: { type: 'string' },
      ...Object.fromEntries(flags.map((k) => [k, { type: 'boolean' }])),
    },
  });
  if (a.desactiver) {
    const old = readOwn(options, 2048);
    if (old) replaceOwn(options, old, JSON.stringify({ ...JSON.parse(old), enabled: false }, null, 2) + '\n');
    return console.log('Hub désactivé au prochain démarrage. Notes et profil conservés.');
  }
  if (a['couper-mails'])
    return console.log(
      (await cutMail(profile)) ? 'Courrier retiré de ce poste. Supprime aussi le script dans ton compte Google.' : 'Aucun courrier relié.',
    );
  if (a.mails) {
    check(JSON.parse(readOwn(options, 2048) || '{}').enabled, 'Active d’abord le Hub de Dot.');
    await askMail();
    return console.log('Courrier relié. Ferme puis rouvre Dot.');
  }
  if (a.modules) {
    dependencies();
    return console.log('Modules Dot chargés.');
  }
  const saved = JSON.parse(readOwn(options, 2048) || '{}');
  if (!a.verifier && !a.connexion)
    check(
      a.oui && a.coffre && a['partager-projets'],
      'Lis SETUP-DOT.md. Activation volontaire avec --coffre CHEMIN --partager-projets --oui. Tous les projets, même privés, seront consultables via Google.',
    );
  check(
    Number(process.versions.node.split('.')[0]) > 24 ||
      (Number(process.versions.node.split('.')[0]) === 24 &&
        Number(process.versions.node.split('.')[1]) >= 11),
    'Node 24.11 ou plus récent requis.',
  );
  try {
    dependencies();
  } catch {
    throw Error('Modules absents ou incompatibles. Consulte SETUP-DOT.md.');
  }
  const version = await inspect('agy', '--version', AbortSignal.timeout(8000)).catch(() => '');
  check(
    hubVersion(version),
    'Antigravity agy 1.6.x requis. Vérifier la commande et le PATH.',
  );
  await checkConfig();
  await checkConfig(join(profile, 'user', '.gemini', 'antigravity-cli', 'settings.json'));
  if (a.connexion) {
    check(
      saved.enabled && process.stdin.isTTY && process.stdout.isTTY,
      'Ouvre un terminal interactif après activation et ferme Dot.',
    );
    return inAgyProfile(profile, ({ cwd, env }) => {
      const result = spawnSync(binary('agy'), [], { cwd, env, stdio: 'inherit' });
      check(result.status === 0, 'Session Antigravity interrompue. Vérifie la connexion dans Dot.');
    });
  }
  if (a.verifier) {
    check(saved.enabled && saved.projects === 'all-state-journal', 'Hub désactivé ou non configuré.');
    check(existsSync(join(saved.vault, 'Dot personnel', 'Guide de Dot.md')), 'Guide Obsidian absent.');
    if (saved.t3)
      check(
        existsSync(join(saved.t3.home, 'runtime', 'versions', saved.t3.version, win ? 't3.exe' : 't3')),
        'T3 absent.',
      );
    if (saved.keys) check(existsSync(join(profile, bin)), 'Programme des touches absent.');
    console.log(
      'Profil et modules présents. Raccourcis ' +
        (saved.keys ? 'demandés' : 'désactivés') +
        '. T3 ' +
        (saved.t3?.reply ? 'avec confirmation' : saved.t3 ? 'lecture' : 'désactivé') +
        '. Courrier ' +
        (existsSync(join(profile, 'courrier.json')) ? 'relié' : 'non relié') +
        '.',
    );
    return console.log(
      'Vérifier dans le navigateur les comptes, le micro, les touches et les autorisations.',
    );
  }
  check(!a.reponses || a.t3, 'Ajouter --t3 pour autoriser les réponses.');
  let home;
  if (a.t3) {
    const file = join(data, 'settings.json');
    const configured = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).t3 : null;
    home = process.env.T3CODE_HOME || configured?.home;
    check(home && isAbsolute(home) && configured?.actif !== false, 'Activer d’abord l’Atelier T3 de NEXUS.');
  }
  install({ vault: a.coffre, t3: home, keys: a.raccourcis, reply: a.reponses });
  console.log(
    'Profil créé. Redémarrer NEXUS sur le port 4242 hors appel puis suivre les contrôles de SETUP-DOT.md.',
  );
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
