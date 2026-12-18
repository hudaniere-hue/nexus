import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { ROOT_DIR } from '../config.mjs';
import { fail, subscriptionEnv } from './codex.mjs';
import { forProject, visibleMemory } from './context.mjs';
import { line } from './policy.mjs';

export function miniLm(dataDir, voiceDir = dataDir) {
  const root = path.resolve(dataDir, '.local', 'dot-sens');
  const script = path.join(ROOT_DIR, 'outils', 'dot-sens.py');
  const exe = path.resolve(
    voiceDir,
    '.local',
    'dot-voice',
    'venv',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
  );
  const ready = () =>
    [exe, script, path.join(root, 'model.onnx'), path.join(root, 'tokenizer.json')].every((f) =>
      existsSync(f),
    );
  const rank = (query, items, signal) =>
    new Promise((resolve, reject) => {
      const child = spawn(exe, ['-I', '-B', '-X', 'utf8', script, root], {
        cwd: root,
        env: subscriptionEnv(),
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
        signal,
      });
      let output = '';
      child.stdin.on('error', () => {});
      child.once('error', () => reject(fail('Recherche locale indisponible.', 503)));
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        output += chunk;
        if (output.length > 64000) child.kill();
      });
      child.on('close', (code) => {
        if (!code)
          try {
            const values = JSON.parse(output);
            if (
              Array.isArray(values) &&
              values.length === items.length &&
              values.every((x) => Number.isFinite(x) && Math.abs(x) <= 1.00001)
            )
              return resolve(values);
          } catch {}
        reject(fail('Modèle de recherche absent ou incorrect.', 503));
      });
      child.stdin.end(JSON.stringify({ query, items }));
    });
  return { ready, rank };
}
const normalize = (x) =>
  String(x)
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\d]+/gu, ' ')
    .trim();
export function memorySearch({ store, now, model }) {
  let active = null;
  const allowed = () =>
    store.state.settings.enabled && !store.state.settings.paused && store.state.settings.memory;
  function sources(projectId, include) {
    const entries = visibleMemory(store.state, projectId, true, +now()).map((m) => ({
      id: m.id,
      at: m.at,
      text: m.text,
      private: m.private,
      kind: m.category,
      type: 'memory',
    }));
    if (include && store.state.settings.summaries)
      entries.push(
        ...store.digests.candidates(projectId).map((r) => ({ ...r, private: !!r.private, type: 'digest' })),
      );
    return entries;
  }
  function cancel() {
    active?.abort();
  }
  async function search({ query, projectId = '', include = true }) {
    const q = line(query, 240),
      clean = normalize(q);
    if (!clean) throw fail('Indique le sujet à retrouver.');
    await forProject(projectId);
    if (!allowed()) throw fail('Recherche désactivée avec la mémoire ou la pause.', 403);
    if (active) throw fail('Une recherche est déjà en cours.', 409);
    const ctrl = (active = new AbortController());
    try {
      const rows = sources(projectId, include === true);
      let semantic = model.ready(),
        scores = [];
      if (rows.length && semantic) {
        try {
          scores = await model.rank(
            q,
            rows.map((r) => r.text),
            AbortSignal.any([ctrl.signal, AbortSignal.timeout(90000)]),
          );
        } catch {
          semantic = false;
        }
      }
      if (ctrl.signal.aborted || !allowed()) throw fail('Recherche interrompue.', 409);
      const valid = new Map(sources(projectId, include === true).map((r) => [r.type + r.id, r]));
      const hits = [],
        seen = new Set();
      const keys = [...new Set(clean.split(' ').filter((k) => k.length > 2))];
      for (const [i, r] of rows.entries()) {
        const latest = valid.get(r.type + r.id);
        if (!latest || latest.text !== r.text) continue;
        const plain = normalize(r.text),
          exact = plain.includes(clean);
        const common = keys.filter((k) => plain.split(' ').includes(k)).length / Math.max(1, keys.length);
        const score = exact ? 2 : Math.max((scores[i] ?? -1) + 0.1 * common, 0.65 * common);
        if (!exact && score < (semantic ? 0.31 : 0.45)) continue;
        hits.push({ ...latest, score, exact });
      }
      const results = hits
        .sort((a, b) => b.score - a.score)
        .filter((r) => {
          const key = normalize(r.text);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .slice(0, 12)
        .map(({ score, ...r }) => r);
      return { results, semantic, checked: rows.length };
    } finally {
      if (active === ctrl) active = null;
    }
  }
  return { search, cancel, ready: model.ready };
}
