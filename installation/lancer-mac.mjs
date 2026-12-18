import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { nodeSuffisant, portPris, RACINE } from './outils-communs.mjs';
import { validateSafePort } from '../server/security.mjs';

export function macPath(env, home, node = process.execPath) {
  const paths = [path.posix.dirname(node), ...(env.PATH || '').split(':'),
    '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin',
    ...['.local/bin', '.volta/bin', '.npm-global/bin', '.bun/bin'].map(p => path.posix.join(home, p))];
  return [...new Set(paths.filter(p => path.posix.isAbsolute(p)))].join(':');
}

export function parseLaunch(args, env = process.env) {
  let port = env.NEXUS_PORT || 4242, browser = true;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--port') port = args[++i];
    else if (args[i] === '--sans-navigateur') browser = false;
    else throw Error('Option inconnue. Utilise --port 4250 ou --sans-navigateur.');
  }
  if (!/^\d+$/.test(String(port))) throw Error('Port invalide.');
  return { port: validateSafePort(Number(port)), browser };
}

export async function inspectPort(port) {
  if (!await portPris(port)) return 'free';
  try {
    const res = await fetch('http://127.0.0.1:' + port + '/api/health',
      { redirect: 'error', signal: AbortSignal.timeout(2000) });
    const data = await res.json();
    if (res.ok && data?.ok && data.app === 'NEXUS' && String(data.version || '').includes('-mac.')) return 'nexus';
  } catch { /* un autre service ou une réponse invalide */ }
  return 'busy';
}

async function main() {
  if (process.platform !== 'darwin') throw Error('Ce lanceur est réservé à macOS.');
  if (!nodeSuffisant()) throw Error('Installe Node.js 22.16 ou plus récent.');
  const { port, browser } = parseLaunch(process.argv.slice(2));
  process.chdir(RACINE);
  process.umask(0o077);
  process.env.PATH = macPath(process.env, os.homedir());
  process.env.NEXUS_PORT = String(port);
  const state = await inspectPort(port);
  if (state === 'busy') throw Error('Le port ' + port + ' est occupé. Choisis un autre port avec --port 4250.');
  const url = 'http://127.0.0.1:' + port + '/';
  if (state === 'free') {
    const { startNexus } = await import('../server/index.mjs');
    await startNexus();
  } else console.log('NEXUS Mac est déjà ouvert sur ' + url);
  if (browser) execFile('/usr/bin/open', [url], { timeout: 10000 }, err => {
    if (err) console.log('Ouvre cette adresse dans ton navigateur : ' + url);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(err => { console.error('[NEXUS] ' + err.message); process.exitCode = 1; });
}
