// Une seule écriture synchrone et transactionnelle par changement, jamais par fragment de texte.
// Import à la demande : le reste de NEXUS reste disponible même sans node:sqlite.
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fail } from './codex.mjs';
import { DEFAULTS } from './policy.mjs';
import { dayKey, digestIndex, learn } from './memory.mjs';
import { quotaSample } from './budget.mjs';

export const stamp = () => new Date().toISOString();
export { dayKey };
export function event(state, text, projectId = '', kind = 'info', sensitive = false) {
  state.events.unshift({ id: randomUUID(), at: stamp(), text, projectId, kind, private: sensitive });
  state.events.length = Math.min(150, state.events.length);
}
function bucketFor(state, date) {
  const day = dayKey(date);
  const bucket = (state.usage[day] ??= { auto: 0, autoCloud: 0, models: {} });
  for (const old of Object.keys(state.usage).sort().slice(0, -90)) delete state.usage[old];
  return bucket;
}
export function missionUsage(state, date) {
  const day = dayKey(date);
  const missions = (state.missions ??= {});
  missions[day] = (missions[day] || 0) + 1;
  for (const old of Object.keys(missions).sort().slice(0, -90)) delete missions[old];
}
export function dailyUsage(state, date) {
  return Object.values(state.usage[dayKey(date)]?.models || {}).reduce(
    (n, m) => n + (['cpu', 'local', 'nexus'].includes(m.provider) ? 0 : m.calls),
    0,
  );
}
export function usage(state, route, auto, count = null, date = new Date(), elapsed = null, failed = false) {
  const bucket = bucketFor(state, date);
  if (!Object.hasOwn(bucket.models, route.model))
    bucket.models[route.model] = { calls: 0, tokens: 0, timed: 0, provider: route.provider };
  const entry = bucket.models[route.model];
  if (elapsed === null && count === null) {
    if (
      !['cpu', 'local', 'nexus'].includes(route.provider) &&
      state.settings.dailyCloud > 0 &&
      dailyUsage(state, date) >= state.settings.dailyCloud
    )
      throw fail('Plafond quotidien des appels distants de Dot atteint.', 409);
    entry.calls++;
    if (auto) {
      bucket.auto++;
      if (!['local', 'cpu'].includes(route.provider)) bucket.autoCloud = (bucket.autoCloud || 0) + 1;
    }
  } else {
    if (Number.isFinite(count)) {
      entry.tokens += count;
      entry.timed++;
    }
    if (Number.isFinite(elapsed)) entry.ms = (entry.ms || 0) + Math.max(0, Math.round(elapsed));
    if (failed) entry.failures = (entry.failures || 0) + 1;
    else if (Number.isFinite(elapsed)) entry.completed = (entry.completed || 0) + 1;
  }
}

// Annule uniquement une réservation dont le connecteur a confirmé le refus avant envoi.
export function releaseCall(state, route, auto, date) {
  const bucket = state.usage[dayKey(date)];
  const entry = bucket?.models[route.model];
  if (!entry?.calls) return;
  entry.calls--;
  if (!entry.calls) delete bucket.models[route.model];
  if (auto) {
    bucket.auto--;
    if (!['local', 'cpu'].includes(route.provider)) bucket.autoCloud--;
  }
}

export async function openStore(dataDir, now = () => new Date()) {
  const { DatabaseSync } = await import('node:sqlite');
  const folder = path.join(dataDir, '.local', 'dot');
  await fs.mkdir(folder, { recursive: true });
  const db = new DatabaseSync(path.join(folder, 'assistant.sqlite'));
  db.exec(`PRAGMA busy_timeout=2000;
    PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS metadata (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS turns (id TEXT PRIMARY KEY, project TEXT NOT NULL, private INTEGER NOT NULL,
      status TEXT NOT NULL, body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS dot_project ON turns(project);`);
  const load = () => JSON.parse(db.prepare('SELECT value FROM metadata WHERE id=1').get()?.value || '{}');
  let state = { memory: [], habits: [], tasks: [], events: [], usage: {}, rev: 0, ...load() };
  state.settings = { ...structuredClone(DEFAULTS), ...state.settings };
  // Les anciens choix persistants d’Astra ne constituent jamais un accord.
  // Garder les préférences remplacées dans les données locales. Elles restent
  // hors des réglages actifs et ne sont jamais interprétées comme une demande.
  const retired = {};
  for (const key of ['cloud', 'power']) {
    if (!/astra/i.test(state.settings[key])) continue;
    retired[key] = state.settings[key];
    state.settings[key] = DEFAULTS[key];
  }
  if (state.settings.expert === true) retired.expert = true;
  if (Object.keys(retired).length) state.previousAstraChoices = { ...state.previousAstraChoices, ...retired };
  state.settings.expert = false;
  const digests = digestIndex(db);
  // Mesures de compte, sans identifiant ni texte. Une observation par heure et par fournisseur.
  // Hors révision de conversation, sinon un rafraîchissement SSE en déclencherait un autre.
  db.exec(
    'CREATE TABLE IF NOT EXISTS samples (hour INTEGER NOT NULL, provider TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(hour,provider))',
  );
  const sampleWrite = db.prepare('INSERT OR REPLACE INTO samples(hour,provider,body) VALUES(?,?,?)');
  function observe(resources, at = now()) {
    const hour = Math.floor(+at / 3600000);
    for (const [provider, value] of [
      ['codex', resources.quota],
      ['agy', resources.gemini],
    ]) {
      const sample = quotaSample(value, at);
      if (!sample) continue;
      const data = { ...sample, provider };
      const prior = db.prepare('SELECT body FROM samples WHERE hour=? AND provider=?').get(hour, provider);
      if (prior && JSON.stringify({ ...JSON.parse(prior.body), at: data.at }) === JSON.stringify(data))
        continue;
      sampleWrite.run(hour, provider, JSON.stringify(data));
      db.prepare('DELETE FROM samples WHERE hour < ?').run(hour - 24 * 90 + 1);
    }
  }
  const save = db.prepare('INSERT OR REPLACE INTO metadata(id,value) VALUES(1,?)');
  const writeTurn = db.prepare(`INSERT INTO turns VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
    private=excluded.private, status=excluded.status, body=excluded.body`);
  const get = (id) => JSON.parse(db.prepare('SELECT body FROM turns WHERE id=?').get(id)?.body || 'null');
  const all = (sql, ...args) =>
    db
      .prepare(sql)
      .all(...args)
      .map((row) => JSON.parse(row.body));
  const history = (projectId, { publicOnly = false, before = '', limit = 30 } = {}) => {
    const cutoff = before
      ? db.prepare('SELECT rowid AS num FROM turns WHERE id=? AND project=?').get(before, projectId)?.num
      : null;
    return all(
      `SELECT body FROM turns WHERE project=? ${publicOnly ? 'AND private=0' : ''}
      AND rowid < ? ORDER BY rowid DESC LIMIT ?`,
      projectId,
      cutoff ?? Number.MAX_SAFE_INTEGER,
      limit,
    ).reverse();
  };
  function commit(mutator, turn) {
    const next = structuredClone(state);
    db.exec('BEGIN IMMEDIATE');
    try {
      if (mutator) mutator(next);
      next.rev++;
      if (turn) {
        const fresh = turn.status === 'done' && get(turn.id)?.status !== 'done';
        writeTurn.run(turn.id, turn.projectId, +turn.private, turn.status, JSON.stringify(turn));
        if (fresh && next.settings.memory) {
          if (next.settings.summaries) digests.add(turn);
          learn(next, turn, now());
        }
      }
      save.run(JSON.stringify(next));
      db.exec('COMMIT');
      state = next;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  if (!state.digestsInitialized)
    commit((s) => {
      if (s.settings.memory && s.settings.summaries) {
        for (const row of db.prepare("SELECT body FROM turns WHERE status='done' ORDER BY rowid").iterate())
          digests.add(JSON.parse(row.body));
      }
      s.digestsInitialized = true;
    });
  // Aucun redémarrage ne doit rejouer une action dont le résultat est incertain.
  for (const t of all("SELECT body FROM turns WHERE status='running'")) {
    t.status = 'interrupted';
    t.error = 'NEXUS a redémarré pendant cette demande. Vérifie le résultat avant de réessayer.';
    commit((s) => event(s, 'Réponse interrompue au redémarrage.', t.projectId, 'attention', t.private), t);
  }
  const uncertain = (t) => t.status === 'running' || (t.modify && t.status === 'pending');
  if (state.tasks.some(uncertain))
    commit((s) => {
      for (const t of s.tasks.filter(uncertain)) {
        t.status = 'interrupted';
        t.note = 'Exécution interrompue. Vérifie son résultat avant toute reprise.';
        event(s, t.note, t.projectId, 'attention', t.private);
      }
    });
  return {
    get state() {
      return state;
    },
    get,
    digests,
    observe,
    samples: (days = 7) =>
      all(
        'SELECT body FROM samples WHERE hour>=? ORDER BY hour,provider',
        Math.floor(+now() / 3600000) - days * 24 + 1,
      ),
    history,
    commit,
    erase(projectId) {
      commit((s) => {
        db.prepare('DELETE FROM turns WHERE project=?').run(projectId);
        digests.remove(projectId);
        s.prepared = (s.prepared || []).filter((h) => h.projectId !== projectId);
        s.habits = s.habits.filter((h) => h.projectId !== projectId);
        s.events = s.events.filter((e) => e.projectId !== projectId);
      });
    },
    close: () => db.close(),
  };
}
