import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { check, dayKey, hash, iso, norm, score, trim, uid, words } from './core.mjs';

export const runtimeRoot = () =>
  process.env.DOT_PROFILE_ROOT ||
  join(process.env.LOCALAPPDATA || join(homedir(), '.local', 'share'), 'Dot', 'v6');
export function defaults() {
  return {
    paused: false,
    observe: 'off',
    silence: false,
    desktop: false,
    web: false,
    keep: false,
    qwen: false,
    online: false,
    memory: true,
    vocabulary: [],
    budget: 3,
    grants: [],
    repo: '',
    backgroundSource: '',
    backgroundConsent: '',
    backgroundProfile: '',
  };
}
const blank = () => ({
  config: defaults(),
  chats: [],
  memories: [],
  imports: {},
  tasks: [],
  signals: [],
  attention: [],
  seen: {},
  lastRead: {},
  departure: null,
});
export const grantsKey = (grants) =>
  hash(grants.map((g) => [g.key, g.binding, g.sessions, g.docs, g.git, g.share]).sort());
export const memoryScope = (item) => item.scope ?? (item.key ? [item.key] : []);
export const visibleMemory = (item, scope) => memoryScope(item).every((k) => scope.includes(k));
export function newChat(now, scope = [], model = 'local', effort = 'low') {
  return {
    id: uid(),
    title: 'Nouvelle discussion',
    at: iso(now),
    scope,
    model,
    effort,
    messages: [],
    focus: '',
    lastQuestion: '',
    mode: 'chat',
    cursor: 0,
  };
}

// La base ne contient aucun jeton de connexion. Les preuves relues en direct
// restent en RAM. La conservation des conversations est un choix distinct.
export class Store {
  constructor({ folder = runtimeRoot(), volatile = false, clock = Date.now } = {}) {
    this.clock = clock;
    if (!volatile) mkdirSync(folder, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(volatile ? ':memory:' : join(folder, 'dot.sqlite'), { timeout: 1000 });
    this.db.exec(`PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; PRAGMA journal_mode=DELETE;
      CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS calls (id TEXT PRIMARY KEY, at TEXT NOT NULL, day TEXT NOT NULL, model TEXT NOT NULL,
        effort TEXT NOT NULL, auto INTEGER NOT NULL, status TEXT NOT NULL, usage TEXT, chars INTEGER NOT NULL,
        ms INTEGER, percent REAL, web INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS calls_by_day ON calls(day,auto);`);
    this.db.prepare('INSERT OR IGNORE INTO state VALUES(1,0,?)').run(JSON.stringify(blank()));
    const record = this.db.prepare('SELECT * FROM state WHERE id=1').get();
    this.rev = record.version;
    this.data = JSON.parse(record.body);
    this.data.config = { ...defaults(), ...this.data.config };
    this.data.attention ??= [];
    if (!this.data.config.keep) this.data.chats = [];
    if (!this.data.chats.length) this.data.chats.push(newChat(clock()));
    this.db.prepare('DELETE FROM calls WHERE at < ?').run(iso(clock() - 90 * 86400000));
  }
  change(fn) {
    const d = structuredClone(this.data);
    const out = fn(d);
    check(!(out instanceof Promise), 'Mutation asynchrone interdite.', 500);
    d.chats = d.chats.slice(0, 40);
    for (const c of d.chats) c.messages = c.messages.slice(-40);
    d.signals = d.signals.slice(0, 75);
    d.attention = d.attention.slice(0, 100);
    const persisted = { ...d, chats: d.config.keep ? d.chats : [] };
    const r = this.db
      .prepare('UPDATE state SET body=?,version=version+1 WHERE id=1 AND version=?')
      .run(JSON.stringify(persisted), this.rev);
    check(r.changes === 1, 'La base a été modifiée ailleurs. Rouvre Dot avant de continuer.', 409);
    this.rev++;
    this.data = d;
    return out;
  }
  saveMemory(text, scope, share = false, id = null, quote = false) {
    const value = trim(text, 550);
    check(value.length > 1, 'Précise le souvenir à garder.');
    check(quote || scope.length <= 1, 'Choisis un seul projet pour ce souvenir.');
    check(!quote || !share, 'Un extrait mémorisé depuis une réponse reste sur ce PC.', 403);
    return this.change((d) => {
      const prior = d.memories.find((m) => m.id === id);
      check(!id || prior, 'Souvenir absent.', 404);
      if (prior)
        check(
          hash(memoryScope(prior)) === hash(scope) && !!prior.quote === quote,
          'Impossible de déplacer ce souvenir.',
          403,
        );
      const dup = d.memories.find(
        (m) => hash(memoryScope(m)) === hash(scope) && norm(m.text) === norm(value),
      );
      check(!dup || dup === prior, 'Souvenir déjà enregistré.', 409);
      check(prior || d.memories.length < 500, 'Limite de 500 souvenirs. Supprime les entrées inutiles.');
      const item = {
        id: prior?.id || uid(),
        key: scope.length === 1 ? scope[0] : '',
        scope: [...scope],
        quote,
        text: value,
        at: iso(this.clock()),
        share: !!share,
      };
      d.memories = [item, ...d.memories.filter((m) => m !== prior)];
      return item;
    });
  }
  memories(query, scope, { cloud = false, limit = 3 } = {}) {
    if (!this.data.config.memory) return [];
    const keys = words(query);
    if (!keys.length) return [];
    return this.data.memories
      .filter((m) => visibleMemory(m, scope) && (!cloud || (m.share && !m.quote)))
      .map((m) => ({ ...m, relevance: score(keys, m.text) }))
      .filter((m) => m.relevance > 0)
      .sort((a, b) => b.relevance - a.relevance || b.at.localeCompare(a.at))
      .slice(0, limit);
  }
  startCall({ model, effort, auto = false, chars = 0, percent = null, web = false }) {
    const now = this.clock(),
      day = dayKey(now),
      id = uid();
    // Une tentative est débitée avant l’envoi, même en cas d’arrêt brutal.
    const cap = Math.min(3, this.data.config.budget);
    const insert = this.db.prepare(`INSERT INTO calls(id,at,day,model,effort,auto,status,chars,percent,web)
      SELECT ?,?,?,?,?,?,'started',?,?,?
      WHERE ?=0 OR (SELECT COUNT(*) FROM calls WHERE day=? AND auto=1)< ?`);
    const r = insert.run(id, iso(now), day, model, effort, +auto, chars, percent, +web, +auto, day, cap);
    check(r.changes === 1, 'Plafond quotidien des analyses automatiques atteint.', 429);
    return id;
  }
  endCall(id, status, usage = null) {
    if (!id) return;
    const row = this.db.prepare('SELECT at FROM calls WHERE id=?').get(id);
    if (!row) return;
    this.db
      .prepare('UPDATE calls SET status=?,usage=?,ms=? WHERE id=? AND status=?')
      .run(
        status,
        usage ? JSON.stringify(usage) : null,
        Math.max(0, this.clock() - Date.parse(row.at)),
        id,
        'started',
      );
  }
  usage() {
    const today = dayKey(this.clock());
    const daily = this.db
      .prepare(
        `SELECT model,count(*) AS calls,SUM(auto) AS automatic,
        COALESCE(SUM(json_extract(usage,'$.total')),0) AS tokens,
        COUNT(json_extract(usage,'$.total')) AS measured,SUM(chars) AS context
        FROM calls WHERE day=? GROUP BY model`,
      )
      .all(today);
    const recent = this.db
      .prepare(
        'SELECT at,model,effort,auto,status,usage,chars,ms,percent,web FROM calls ORDER BY rowid DESC LIMIT 25',
      )
      .all()
      .map((r) => ({ ...r, usage: r.usage ? JSON.parse(r.usage) : null }));
    return { daily, recent, automatic: daily.reduce((n, r) => n + Number(r.automatic), 0), today };
  }
  close() {
    this.db.close();
  }
}

export function forgetScope(d, key, clock) {
  const relevant = (x) => x.scope?.includes(key) || x.key === key;
  d.chats = d.chats.filter((c) => !relevant(c));
  d.memories = d.memories.filter((m) => !relevant(m));
  d.tasks = d.tasks.filter((t) => !relevant(t));
  d.signals = d.signals.filter((s) => !relevant(s));
  d.attention = d.attention.filter((s) => !relevant(s));
  delete d.imports[key];
  delete d.seen[key];
  delete d.lastRead[key];
  if (d.config.backgroundSource === key) {
    d.config.backgroundSource = '';
    d.config.backgroundConsent = '';
    d.config.backgroundProfile = '';
    if (d.config.observe !== 'off') d.config.observe = 'local';
  }
  if (!d.chats.length) d.chats = [newChat(clock())];
}
