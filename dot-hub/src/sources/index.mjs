import { check, hash, iso, trim, unique, userError, timeOf, score } from '../core.mjs';
import { nexusAdapter } from './nexus.mjs';
import { extras, gitHub, imported, repository } from './connectors.mjs';

export const publicGrant = ({ key, kind, name, binding, allowSend, sessions, git, docs, share, detail }) => ({
  key,
  kind,
  name,
  binding,
  allowSend,
  sessions,
  git,
  docs,
  share,
  detail,
});
export function bindSource(row, opts = {}) {
  const project = row.kind === 'project';
  const binding = row.binding || hash(row.key);
  const grant = { key: row.key, name: row.name, kind: row.kind, binding };
  if (project)
    Object.assign(grant, {
      sessions: opts.sessions === true,
      git: opts.git === true,
      docs: opts.docs === true,
    });
  if (row.kind === 'github') {
    grant.repo = repository(opts.repo);
    grant.binding = hash([grant.key, grant.repo]);
    grant.name = 'GitHub · ' + grant.repo;
  }
  grant.share = opts.share === true && (row.kind === 'github' || (project && row.allowSend === true));
  return grant;
}
export function normalizeEvidence(x, g, now) {
  const text = String(x.text || '')
    .trim()
    .slice(0, 4400);
  const version = hash([
    x.kind,
    x.status,
    x.title,
    text,
    x.origin,
    x.kind === 'service' ? '' : x.at,
    x.end,
    x.version,
  ]);
  return {
    ...x,
    id: g.key + '|' + x.id,
    key: g.key,
    project: g.name,
    kind: x.kind,
    title: trim(x.title || g.name, 170),
    text,
    at: timeOf(x.at) ? iso(x.at) : '',
    version,
    observedAt: iso(now),
    localOnly: !!x.localOnly || !g.share,
  };
}
export function resolveScope(data, scope) {
  check(
    Array.isArray(scope) &&
      scope.length <= 12 &&
      scope.every((k) => typeof k === 'string') &&
      unique(scope).length === scope.length,
    'Sources invalides.',
  );
  return scope.map((k) =>
    check(
      data.config.grants.find((g) => g.key === k),
      'Une source n’est plus autorisée.',
      403,
    ),
  );
}
export function sourceHub({
  clock = Date.now,
  nexus = nexusAdapter(),
  github = gitHub({ clock }),
  demo = null,
} = {}) {
  async function catalog(signal) {
    if (demo) return { list: demo.projects.map(publicGrant), warning: '' };
    let list = [],
      warning = '';
    try {
      list = (await nexus.list(signal)).map(publicGrant);
    } catch (e) {
      warning = userError(e);
    }
    return { list: [...list, ...extras], warning };
  }
  async function verify(grants, { signal, send = false } = {}) {
    for (const grant of grants) {
      if (send) check(grant.share, 'Un accès local ne permet pas de transmettre le contenu.', 403);
      if (demo) {
        check(
          demo.projects.some((p) => p.key === grant.key && p.binding === grant.binding),
          'Source de démonstration inconnue.',
          403,
        );
        if (send) check(false, 'La démonstration ne communique pas avec les modèles.', 403);
      } else if (grant.kind === 'project') await nexus.resolveGrant(grant, signal, send);
      else if (grant.kind === 'github')
        check(hash([grant.key, repository(grant.repo)]) === grant.binding, 'Dépôt modifié.', 403);
      else check(['agenda', 'courrier'].includes(grant.kind) && !send, 'Lecture locale uniquement.', 403);
    }
  }
  async function read(data, scope, opts = {}) {
    const warnings = [],
      items = [],
      ok = [],
      unavailable = [];
    const grants = resolveScope(data, scope);
    const readAt = {};
    for (const g of grants) {
      opts.signal?.throwIfAborted();
      try {
        let r;
        if (demo) r = demo.read(g, opts);
        else if (g.kind === 'project') r = await nexus.collect(g, opts);
        else if (g.kind === 'github') r = await github.read(g.repo, opts);
        else r = imported(g.kind, data.imports[g.key], clock);
        readAt[g.key] = r.readAt ?? clock();
        const results = r.items.map((x) =>
          normalizeEvidence(x, { ...g, share: g.share && r.allowSend !== false }, readAt[g.key]),
        );
        items.push(...results);
        ok.push(g.key);
        warnings.push(...(r.warnings || []).map((t) => g.name + ' · ' + t));
      } catch (e) {
        opts.signal?.throwIfAborted();
        unavailable.push(g.key);
        warnings.push(g.name + ' · ' + userError(e));
      }
    }
    return { items, warnings: unique(warnings), ok, unavailable, readAt, at: iso(clock()) };
  }
  async function locate(data, item, signal) {
    check(!demo && item.key.startsWith('p:'), 'Source locale indisponible.', 403);
    const [g] = resolveScope(data, [item.key]);
    return nexus.locate(g, item, signal);
  }
  return { catalog, verify, read, locate, clear: () => github.clear() };
}
export function ranked(items, query) {
  return items
    .map((x) => ({ x, n: score(query, x.title + ' ' + x.text) + score(query, x.title) }))
    .sort((a, b) => b.n - a.n || timeOf(b.x.at) - timeOf(a.x.at))
    .map(({ x }) => x);
}
