import { Worker } from 'node:worker_threads';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { ROOT_DIR } from '../config.mjs';
import { fail, subscriptionEnv } from './codex.mjs';
import { validate } from './policy.mjs';

async function outlook({ kind, signal }) {
  if (process.platform !== 'win32') throw fail('Outlook classique demande Windows.', 409);
  const exe = path.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  try {
    const { stdout } = await promisify(execFile)(
      exe,
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-File',
        path.join(ROOT_DIR, 'outils', 'dot-outlook.ps1'),
        '-Source',
        kind,
      ],
      {
        env: subscriptionEnv(),
        windowsHide: true,
        timeout: 14000,
        signal,
        maxBuffer: 360000,
        encoding: 'utf8',
      },
    );
    return { items: JSON.parse(stdout), ignored: 0 };
  } catch {
    throw fail('Ouvre Outlook classique et vérifie les permissions de lecture sur le PC.', 409);
  }
}
export function files({ signal, ...params }) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const w = new Worker(new URL('./source-reader.mjs', import.meta.url), {
      execArgv: [],
      env: subscriptionEnv(),
      workerData: { ...params, dotSources: true },
      resourceLimits: { maxOldGenerationSizeMb: 128 },
    });
    const stop = () => w.terminate();
    signal.addEventListener('abort', stop, { once: true });
    let finished = false;
    const done = (value) => {
      if (finished) return;
      finished = true;
      signal.removeEventListener('abort', stop);
      stop();
      if (!value)
        reject(
          fail('Dossiers ou extensions indisponibles. Vérifie la préparation des sources sur le PC.', 409),
        );
      else resolve(value);
    };
    w.once('message', done);
    w.once('error', () => done());
    w.once('exit', () => done());
  });
}
const clean = (x, size = 220) =>
  String(x || '')
    .replace(/[\p{C}\s]+/gu, ' ')
    .trim()
    .slice(0, size);
export function sources({ store, dataDir, now, providers = {} }) {
  let ctrl;
  function allowed(kind) {
    const s = store.state.settings;
    if (!s.enabled || s.paused || !['files', 'outlook'].includes(s[kind]))
      throw fail('Source désactivée sur ce PC.', 403);
    return s[kind];
  }
  async function read(kind) {
    validate(['agenda', 'courrier'].includes(kind), 'Choisis un calendrier ou une boîte de réception.');
    const mode = allowed(kind);
    if (ctrl) throw fail('Une lecture est déjà en cours.', 409);
    ctrl = new AbortController();
    try {
      const signal = AbortSignal.any([ctrl.signal, AbortSignal.timeout(18000)]);
      const reader = providers[mode] || (mode === 'outlook' ? outlook : files);
      const result = await reader({ dataDir, kind, now: +now(), signal });
      if (signal.aborted || allowed(kind) !== mode) throw fail('Lecture interrompue.', 409);
      const ids = new Set();
      const rows = result.items
        .filter((r) => Number.isFinite(Date.parse(r.at)))
        .map((r) => ({
          title: clean(r.title) || 'Sans objet',
          at: new Date(r.at).toISOString(),
          ...(kind === 'agenda' ? { allDay: !!r.allDay } : { from: clean(r.from, 140), unread: !!r.unread }),
        }))
        .filter((r) => {
          const key = JSON.stringify(r);
          if (ids.has(key)) return false;
          ids.add(key);
          return true;
        })
        .sort((a, b) => (kind === 'agenda' ? 1 : -1) * a.at.localeCompare(b.at))
        .slice(0, 50);
      return { kind, items: rows, ignored: result.ignored || 0 };
    } finally {
      ctrl = null;
    }
  }
  return { read, cancel: () => ctrl?.abort() };
}
