import { Worker } from 'node:worker_threads';
import { check, fail, getJSON, hash, safeLink, timeOf, trim } from '../core.mjs';

export const extras = [
  {
    key: 'github',
    kind: 'github',
    name: 'GitHub public',
    detail: 'Versions et tickets d’un seul dépôt public. Accès direct sans jeton.',
  },
  {
    key: 'agenda',
    kind: 'agenda',
    name: 'Agenda',
    detail: 'Événements importés depuis des fichiers .ics, sur cet appareil.',
  },
  {
    key: 'courrier',
    kind: 'courrier',
    name: 'Courrier',
    detail: 'En-têtes de fichiers .eml. Le corps et les pièces jointes restent exclus.',
  },
];
export function repository(value) {
  const match = String(value ?? '')
    .trim()
    .match(/^([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9_][a-z0-9_.-]{0,99})$/i);
  check(
    match && !match[2].endsWith('.') && !match[2].includes('..'),
    'Dépôt attendu sous la forme organisation/projet.',
  );
  return match[0];
}
function release(repo, r) {
  if (!r || r.draft || typeof r.tag_name !== 'string' || !r.tag_name || !timeOf(r.published_at)) return null;
  const title = trim(r.name || r.tag_name, 150);
  return {
    kind: 'release',
    title,
    id: 'gh-r-' + hash([r.id, r.tag_name]),
    at: r.published_at,
    origin: repo,
    text: trim(
      (r.prerelease ? 'Préversion ' : 'Version publiée ') +
        r.tag_name +
        ' · ' +
        (r.body || 'Sans notes de version'),
      1400,
    ),
    url: safeLink('https://github.com/' + repo + '/releases/tag/' + encodeURIComponent(r.tag_name)),
    pre: !!r.prerelease,
  };
}
function issue(repo, i) {
  if (i?.pull_request || !Number.isSafeInteger(i?.number) || i.number < 1 || !i.title || i.state !== 'open')
    return null;
  return {
    kind: 'issue',
    id: 'gh-i-' + i.number,
    title: '#' + i.number + ' · ' + trim(i.title, 150),
    at: i.updated_at,
    origin: repo,
    text: trim(i.body || i.title, 850),
    url: 'https://github.com/' + repo + '/issues/' + i.number,
  };
}
export function gitHub({ clock = Date.now, fetcher = fetch } = {}) {
  const cache = new Map();
  return {
    clear() {
      cache.clear();
    },
    async read(value, { signal, force = false } = {}) {
      const repo = repository(value);
      const saved = cache.get(repo);
      if (saved && clock() - saved.when < (force ? 30000 : 900000))
        return { ...structuredClone(saved.data), cached: true };
      const urls = ['releases?per_page=3', 'issues?state=open&sort=updated&per_page=10'];
      const results = await Promise.allSettled(
        urls.map((url) =>
          getJSON('https://api.github.com/repos/' + repo + '/' + url, {
            signal,
            headers: { 'User-Agent': 'Dot-personnel/6', Accept: 'application/vnd.github+json' },
            fetcher,
            timeout: 8500,
            max: 1_800_000,
          }),
        ),
      );
      signal?.throwIfAborted();
      const warnings = [],
        items = [];
      for (const [i, res] of results.entries()) {
        if (res.status !== 'fulfilled' || !Array.isArray(res.value)) {
          warnings.push(
            (i ? 'Tickets' : 'Versions') +
              ' GitHub indisponibles. Vérifie le dépôt public et la limite de requêtes.',
          );
          continue;
        }
        const map = i ? issue : release;
        items.push(
          ...res.value
            .map((x) => map(repo, x))
            .filter(Boolean)
            .slice(0, 5),
        );
      }
      check(
        warnings.length < 2,
        'GitHub inaccessible ou dépôt public introuvable. Aucun résultat actuel.',
        502,
      );
      if (!items.length) warnings.push('Aucune version ni ticket exploitable dans cet échantillon.');
      const data = { items, warnings, readAt: clock() };
      cache.clear();
      cache.set(repo, { when: clock(), data: structuredClone(data) });
      return data;
    },
  };
}

export async function decodeImport(kind, files, clock = Date.now) {
  check(['agenda', 'courrier'].includes(kind), 'Type d’import incorrect.');
  check(
    Array.isArray(files) &&
      files.length > 0 &&
      files.length <= 24 &&
      files.every((t) => typeof t === 'string' && t.length <= 800000) &&
      files.reduce((s, f) => s + f.length, 0) <= 1500000,
    'Maximum de 24 fichiers et de 1,5 million de caractères.',
  );
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./import-worker.mjs', import.meta.url), {
      workerData: { kind, files, now: clock() },
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 48, maxYoungGenerationSizeMb: 8 },
    });
    let done = false;
    const finish = (data) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      worker.terminate().catch(() => {});
      if (!data?.items?.length)
        reject(
          fail(
            'Aucun élément lisible. Vérifie le format et les dates. Les données existantes sont conservées.',
          ),
        );
      else resolve(data);
    };
    const timer = setTimeout(() => finish(null), 4800);
    worker.once('message', finish);
    worker.once('error', () => finish(null));
    worker.once('exit', () => finish(null));
  });
}
export function imported(kind, data, clock = Date.now) {
  const rows = data?.items || [];
  const items =
    kind === 'agenda'
      ? rows.filter((x) => timeOf(x.end || x.at) > clock()).sort((a, b) => a.at.localeCompare(b.at))
      : rows.slice().sort((a, b) => b.at.localeCompare(a.at));
  const warnings = [];
  if (items.length > 50) warnings.push('Seuls les 50 premiers éléments de cet import sont présentés.');
  if (!items.length)
    warnings.push(kind === 'agenda' ? 'Pas de rendez-vous à venir dans l’import.' : 'Aucun en-tête importé.');
  if (data?.at && clock() - timeOf(data.at) > 7 * 86400000)
    warnings.push('L’import a plus de sept jours. Actualise-le avant de conclure.');
  if (data?.ignored)
    warnings.push(
      data.ignored +
        (data.ignored > 1
          ? ' éléments écartés ou tronqués à l’import.'
          : ' élément écarté ou tronqué à l’import.'),
    );
  return { items: items.slice(0, 50), warnings, readAt: timeOf(data?.at) };
}
