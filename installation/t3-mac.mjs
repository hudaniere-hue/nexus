import fs from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { T3_VERSION, RACINE, drapeau, nodeSuffisant } from './outils-communs.mjs';

const exec = promisify(execFile);
const digest = 'a9cb55a39c98e7d135e966edccc222a08c7ddba23c950e6730a3e045efd714b1';
export const archive = 'https://github.com/pingdotgg/t3code/releases/download/v0.1.16/t3-0.1.16-darwin-arm64.tar.gz';

export function matchesMacT3Version(message) {
  const plain = String(message).replace(/\x1b\[[0-9;]*m/g, '');
  return /(?:^|\s)v?0\.1\.16(?=$|[\s,)])/m.test(plain);
}

export async function verifyArchive(file) {
  const hash = createHash('sha256');
  for await (const block of createReadStream(file)) hash.update(block);
  if (hash.digest('hex') !== digest) throw Error('Empreinte T3 inattendue. Installation annulée avant extraction.');
}

export async function installMacT3() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    throw Error('L’Atelier intégré demande un Mac Apple Silicon avec Node arm64. NEXUS peut fonctionner sans T3.');
  }
  if (!nodeSuffisant() || T3_VERSION !== '0.1.16') throw Error('Version de Node ou de T3 inattendue.');
  if (!drapeau('oui')) throw Error('T3 Code 0.1.16 est facultatif. Environ 168 Mo à télécharger, 500 Mo à prévoir. Après accord, ajoute --oui.');
  const base = process.env.NEXUS_DATA_DIR ? path.join(path.resolve(process.env.NEXUS_DATA_DIR), '.local') : RACINE;
  const home = path.join(base, 't3', 'home');
  const dir = path.join(home, 'runtime', 'versions', T3_VERSION);
  const target = path.join(dir, 't3');
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = await fs.mkdtemp(path.join(dir, '.installation-'));
  try {
    const tar = path.join(tmp, 'archive.tar.gz');
    console.log('Téléchargement de T3 Code ' + T3_VERSION + ' pour Apple Silicon…');
    const res = await fetch(archive, { signal: AbortSignal.timeout(240000) });
    if (!res.ok) throw Error('GitHub a répondu ' + res.status);
    await pipeline(res.body, createWriteStream(tar, { flags: 'wx' }));
    await verifyArchive(tar);
    await exec('/usr/bin/tar', ['-xzf', tar, '-C', tmp], { timeout: 60000 });
    const files = await fs.readdir(tmp, { recursive: true, withFileTypes: true });
    const bins = files.filter(e => e.isFile() && e.name === 't3');
    if (bins.length !== 1) throw Error('Structure de l’archive T3 inattendue.');
    const bin = path.join(bins[0].parentPath, bins[0].name);
    await fs.chmod(bin, 0o755);
    const { stdout, stderr } = await exec(bin, ['--version'], {
      env: { ...process.env, T3CODE_HOME: home, T3CODE_TELEMETRY_ENABLED: 'false', DO_NOT_TRACK: '1' },
      timeout: 30000,
    });
    const version = (stdout + '\n' + stderr).trim();
    if (!matchesMacT3Version(version)) {
      if (process.env.GITHUB_ACTIONS === 'true') console.error('Réponse à --version :', JSON.stringify(version.slice(0, 120)));
      throw Error('Version T3 inattendue.');
    }
    await fs.rename(bin, target);
    const { getSettings, saveSettings } = await import('../server/store.mjs');
    const before = (await getSettings()).t3 || {};
    await saveSettings({ t3: { ...before, home, cli: '', actif: true } });
    console.log('T3 Code est prêt. Rouvre NEXUS pour activer l’Atelier.');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  installMacT3().catch(err => { console.error(err.message); process.exitCode = 1; });
}
