// Dépendances facultatives de Dot. Aucun script npm tiers n'est exécuté.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const params = process.argv.slice(2);
const arg = params.indexOf('--data-dir');
if (params.includes('--installer') === params.includes('--verifier') || (arg !== -1 && !params[arg + 1]))
  throw Error('Indique --installer ou --verifier et éventuellement --data-dir DOSSIER.');
const root = path.resolve(
  arg !== -1 ? params[arg + 1] : process.env.NEXUS_DATA_DIR || path.join(import.meta.dirname, '../../data'),
  '.local',
);
const destination = path.join(root, 'dot-extensions');
const manifest = ['package.json', 'package-lock.json'];
const read = (dir, f) => fs.readFileSync(path.join(dir, f));
const validate = (dir) => {
  for (const f of manifest)
    if (!read(dir, f).equals(read(import.meta.dirname, f)))
      throw Error('Configuration différente dans ' + dir);
  const load = createRequire(path.join(dir, 'package.json'));
  for (const [name, version] of Object.entries(JSON.parse(read(dir, 'package.json')).dependencies)) {
    const pkg = JSON.parse(read(dir, 'node_modules/' + name + '/package.json'));
    if (pkg.version !== version || !load(name)) throw Error('Dépendance absente ou incorrecte · ' + name);
  }
};
if (params.includes('--installer') && !fs.existsSync(destination)) {
  fs.mkdirSync(root, { recursive: true });
  const build = fs.mkdtempSync(path.join(root, 'dot-install-'));
  for (const f of manifest)
    fs.copyFileSync(path.join(import.meta.dirname, f), path.join(build, f), fs.constants.COPYFILE_EXCL);
  const npm =
    process.platform === 'win32'
      ? path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')
      : '';
  const cmd = spawnSync(
    npm ? process.execPath : 'npm',
    [
      ...(npm ? [npm] : []),
      'ci',
      '--ignore-scripts',
      '--no-fund',
      '--no-audit',
      '--omit=dev',
      '--registry=https://registry.npmjs.org',
    ],
    { cwd: build, windowsHide: true, stdio: 'inherit', timeout: 240000 },
  );
  if (cmd.status !== 0) throw Error('Installation incomplète dans ' + build);
  validate(build);
  fs.renameSync(build, destination);
}
validate(destination);
if (params.includes('--installer'))
  for (const name of ['agenda', 'courrier'])
    fs.mkdirSync(path.join(root, 'dot-sources', name), { recursive: true });
console.log('Extensions chargées et versions vérifiées.');
