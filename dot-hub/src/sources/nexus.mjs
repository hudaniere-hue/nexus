import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { basename, join, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, clean, fail, getJSON, hash, iso, norm, timeOf, trim, words } from '../core.mjs';
import { cleanEnv } from '../providers/cli.mjs';

// Dossier voisin sur le poste de développement, dossier parent quand Dot est livré dans NEXUS.
const beside = fileURLToPath(new URL('../../../nexus-ia/', import.meta.url));
export const nexusHome =
  process.env.DOT_NEXUS_ROOT ||
  (existsSync(beside) ? beside : fileURLToPath(new URL('../../../', import.meta.url)));
export const base = 'http://127.0.0.1:4242';
const idOK = (id) => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$/.test(id);
const call = (route, signal) =>
  getJSON(base + '/api/' + route, {
    signal,
    max: 12_000_000,
    timeout: 8500,
    headers: { 'X-Nexus-Client': 'dot-v6' },
  });
export function isPrivateProfile(settings, now = new Date()) {
  if (
    settings.profile === 'private' ||
    settings.mode === 'private' ||
    (settings.overrideUntil > Number(now) && settings.overrideProfile === 'private')
  )
    return true;
  const local = now.toTimeString().slice(0, 5);
  for (const entry of settings.schedule || []) {
    if (entry.profile !== 'private') continue;
    const night = entry.start > entry.end;
    const day = (now.getDay() + (night && local < entry.end ? 6 : 0)) % 7;
    if (
      entry.days.includes(day) &&
      (night ? local >= entry.start || local < entry.end : local >= entry.start && local < entry.end)
    )
      return true;
  }
  return false;
}

// Filtre V5 lu localement. Le SELECT projette seulement les restrictions.
// Ne pas ouvrir /api/dot/state qui transmettrait l’historique personnel.
export function readPrivacy(root = nexusHome) {
  let db;
  try {
    db = new DatabaseSync(
      join(process.env.NEXUS_DATA_DIR || join(root, 'data'), '.local', 'dot', 'assistant.sqlite'),
      {
        readOnly: true,
        timeout: 220,
      },
    );
    db.exec('PRAGMA query_only=ON');
    const s = db
      .prepare(
        `SELECT
      json_extract(value,'$.settings.mode') mode,
      json_extract(value,'$.settings.agenda') agenda,
      json_extract(value,'$.settings.courrier') courrier,
      json_extract(value,'$.settings.enabled') enabled,
      json_extract(value,'$.settings.paused') paused,
      json_extract(value,'$.settings.profile') profile,
      json_extract(value,'$.settings.schedule') schedule,
      json_extract(value,'$.settings.overrideProfile') overrideProfile,
      json_extract(value,'$.settings.overrideUntil') overrideUntil
      FROM metadata WHERE id=1 AND json_type(value,'$.settings')='object'`,
      )
      .get();
    if (
      !s ||
      !['hybrid', 'eco', 'auto', 'local', 'cpu', 'cloud', 'power', 'private'].includes(s.mode) ||
      !['auto', 'home', 'work', 'gaming', 'night', 'focus', 'private'].includes(s.profile)
    )
      throw Error();
    s.schedule = JSON.parse(s.schedule || '[]');
    const rights = db
      .prepare(
        `SELECT j.key id, json_extract(j.value,'$.private') confidential,
      json_extract(j.value,'$.share') canShare FROM metadata AS m, json_each(m.value,'$.settings.projects') AS j WHERE m.id=1`,
      )
      .all();
    const privateIds = new Set(rights.filter((row) => row.confidential).map((row) => row.id));
    const shareIds = new Set(
      rights.filter((row) => row.canShare === 1 && !row.confidential).map((row) => row.id),
    );
    const inbox = {};
    if (s.enabled === 1 && s.paused === 0)
      for (const kind of ['agenda', 'courrier']) {
        if (['files', 'outlook'].includes(s[kind])) inbox[kind] = s[kind];
      }
    return {
      locked: isPrivateProfile(s),
      localOnly: ['local', 'cpu', 'private'].includes(s.mode),
      privateIds,
      shareIds,
      inbox,
      projectData: resolve(root, 'data', 'projets'),
    };
  } catch {
    throw fail(
      'Les restrictions de confidentialité de NEXUS ne peuvent pas être vérifiées. Lecture fermée.',
      403,
    );
  } finally {
    db?.close();
  }
}
export function localProjects(rows, guard) {
  check(!guard.locked, 'Le profil privé de NEXUS suspend les lectures.', 403);
  const local = rows.filter(
    (p) => idOK(p.id) && (!p.nodeId || p.nodeId === 'local') && p.path && isAbsolute(p.path),
  );
  const canonical = (p) => resolve(p.path).toLowerCase();
  return local
    .filter(
      (p) =>
        !p.privacyCheck &&
        !p.private &&
        !p.confidential &&
        !guard.privateIds.has(p.id) &&
        local.filter((x) => x.id === p.id || canonical(x) === canonical(p)).length === 1,
    )
    .map((p) => ({
      key: 'p:' + p.id,
      id: p.id,
      name: trim(p.name, 90),
      path: p.path,
      projectData: guard.projectData ? join(guard.projectData, p.id) : null,
      binding: hash([base, p.id, canonical(p), guard.projectData || '']),
      allowSend: !guard.localOnly && guard.shareIds?.has(p.id) === true,
      kind: 'project',
    }));
}
export function journalTime(title) {
  const m = String(title).match(/(\d{4}-\d\d-\d\d) (\d\d:\d\d)/);
  if (!m) return '';
  const stamp = Date.parse(m[1] + 'T' + m[2] + ':00');
  return Number.isFinite(stamp) ? iso(stamp) : '';
}
function journalItems(s) {
  const split = String(s.etat || '').split(/^##\s+Prochaines [ée]tapes.*$/im);
  const first = split.shift() || '';
  const current = first
    .split(/^##\s+O[uù] on en est.*$/im)
    .at(-1)
    .trim();
  const next = split.join(' ').trim();
  const items = [];
  if (current)
    items.push({
      id: 'etat',
      title: 'État du projet',
      kind: 'state',
      text: current,
      at: s.updatedAt,
      version: s.version,
    });
  if (next)
    items.push({
      id: 'suite',
      title: 'Prochaines étapes',
      kind: 'next',
      text: next,
      at: s.updatedAt,
      version: s.version,
    });
  for (const j of (s.journal || []).slice(0, 8)) {
    if (!j.text) continue;
    items.push({
      id: 'j-' + hash([j.title, j.text]),
      title: 'Journal · ' + clean(j.title),
      kind: 'journal',
      text: trim(j.text, 2400),
      at: journalTime(j.title),
      origin: trim(j.title, 130),
    });
  }
  return items;
}
export function boardItems(board, project) {
  const out = [];
  for (const r of (board?.report?.cards || []).slice(0, 40)) {
    if (!['T3', 'NEXUS', 'Mission'].includes(r.source) || !r.key) continue;
    if (
      project &&
      ((r.projectId && r.projectId !== project.id) ||
        (r.project && r.project !== project.id) ||
        (r.name && norm(r.name) !== norm(project.name)))
    )
      continue;
    const hasReply = r.origin === 'Dernière réponse' && !r.limited && r.note;
    out.push({
      id: 'f-' + hash([r.source, r.key]),
      title: trim(r.title || r.label, 160),
      agent: trim(r.agent || r.family || r.source, 50),
      family: trim(r.family, 30),
      trackable: r.source === 'T3' && !r.limited,
      kind: 'session',
      source: r.source,
      status: r.status,
      at: r.at,
      origin: hasReply ? 'Dernière réponse' : 'Statut uniquement',
      text: hasReply ? trim(r.note, 1300) : '',
      localOnly: true,
      locator: /^[a-f0-9]{32}$/i.test(r.key) ? r.key : undefined,
      question: !!r.question,
    });
  }
  return out;
}

// Le bilan V5 distingue les fils, mais ne livre pas l'identifiant du tour.
// Pour un suivi demandé seulement, comparer l'empreinte publiée par V5 à la
// liste des statuts du projet déjà autorisé. Aucun accès aux messages T3.
// j = [source, id du fil, projet] est le contrat de board.mjs en 1.24.0.
export function attachRunKeys(cards, p, threads) {
  if (!Array.isArray(threads)) return;
  const matches = new Map();
  for (const f of threads) {
    if (f?.projetId !== p.id || typeof f.id !== 'string' || !f.id || f.id.length > 200) continue;
    const locator = createHash('sha256')
      .update(JSON.stringify(['T3', f.id, p.id]))
      .digest('hex')
      .slice(0, 32);
    matches.set(locator, matches.has(locator) ? null : f);
  }
  for (const card of cards) {
    if (!card.trackable || !card.locator) continue;
    const f = matches.get(card.locator);
    if (
      !f ||
      !timeOf(f.maj) ||
      timeOf(f.maj) !== timeOf(card.at) ||
      typeof f.runId !== 'string' ||
      !f.runId.trim() ||
      f.runId.length > 200
    )
      continue;
    const status = f.attend
      ? f.accord
        ? 'approval'
        : f.question
          ? 'input'
          : 'waiting'
      : f.echec
        ? 'error'
        : f.enCours
          ? 'running'
          : ['completed', 'done', 'success', 'succeeded'].includes(f.statut)
            ? 'done'
            : ['canceled', 'cancelled', 'stopped', 'interrupted'].includes(f.statut)
              ? 'stopped'
              : 'idle';
    if (status === card.status) card.runKey = hash([p.id, card.locator, f.runId]);
  }
}

const fillers = new Set(
  'recherche cherche trouve source document note obsidian dans resume detail detaille selon guide raconte quelle preuve dit disent documentation doc parle parlant concernant propos sujet sais deja derniere derniere information question montre indique explique voir projet dossier quelles consulter donne citer conseille retrouver retrouve rappelles etat dernier journal version nouvelle dernieres peux reponse une quoi dirais'.split(
    ' ',
  ),
);
export function safeQuery(phrase) {
  const n = norm(phrase);
  const target = n.match(/(?:^| )(?:sur|concernant|au sujet de|a propos de) (.+)$/)?.[1];
  const relevant = words(target || n).filter((w) => !fillers.has(w));
  const fallback = words(n).filter((w) => !fillers.has(w));
  return (relevant.length ? relevant : fallback).slice(-5).join(' ').slice(0, 105);
}
export async function cliRead(project, mode, query, signal, root = nexusHome) {
  check(idOK(project.id) && ['notes', 'sources'].includes(mode), 'Projet ou source incorrecte.');
  const q = safeQuery(query);
  if (!q) return [];
  const args =
    mode === 'notes'
      ? ['notes', 'chercher', project.id, '--mot', q]
      : ['sources', 'chercher', '--projet', project.id, '--mot', q, '--budget', '1100', '--n', '3', '--json'];
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [join(root, 'outils', 'nexus.mjs'), '--port', '4242', ...args],
    {
      shell: false,
      windowsHide: true,
      cwd: project.path,
      env: cleanEnv(),
      encoding: 'utf8',
      timeout: 8500,
      signal,
      maxBuffer: 640 * 1024,
    },
  );
  const result = JSON.parse(stdout.replace(/^\uFEFF/, ''));
  if (mode === 'notes') {
    check(result.projectId === project.id, 'Fiche d’un autre projet.', 403);
    return result.matches
      .filter(
        (x) =>
          x.stale === false &&
          x.status !== 'absente' &&
          x.version &&
          x.extrait &&
          (!x.projectId || x.projectId === project.id),
      )
      .slice(0, 3)
      .map((x) => ({
        kind: 'note',
        id: 'n-' + hash(x.version),
        title: trim(x.title, 140),
        origin: 'Obsidian · version partagée ' + String(x.version).slice(0, 8),
        at: x.date,
        text: trim(x.extrait, 750),
        version: x.version,
        localOnly: true,
      }));
  }
  check(!result.projectId || result.projectId === project.id, 'Index d’un autre projet.', 403);
  const out = [];
  for (const x of result.results || []) {
    if (
      x.status !== 'ok' ||
      !x.id ||
      !x.excerpt ||
      x.stale === true ||
      (x.projectId && x.projectId !== project.id)
    )
      continue;
    out.push({
      id: 'd-' + hash(x.id),
      kind: 'document',
      title: trim(x.title, 140),
      at: result.generated,
      origin: trim(
        [x.source, x.kind, x.edition, x.proof, 'index ' + result.generation].filter(Boolean).join(' · '),
        240,
      ),
      version: result.generation,
      text: trim(x.excerpt, 1100),
      indexed: true,
      localOnly: true,
    });
  }
  return out.slice(0, 3);
}

export async function readCommits(p, signal) {
  // Refuser une remontée automatique au dépôt parent ou à un worktree tiers.
  const gitDir = join(p.path, '.git');
  const st = await lstat(gitDir);
  check(st.isDirectory() && !st.isSymbolicLink(), 'Dépôt Git indépendant requis.');
  const { stdout } = await promisify(execFile)(
    'git',
    [
      '--no-pager',
      '--no-optional-locks',
      '--no-replace-objects',
      '--git-dir=' + gitDir,
      '-c',
      'core.fsmonitor=false',
      '-c',
      'log.showSignature=false',
      '-c',
      'core.hooksPath=',
      'log',
      '--no-show-signature',
      '--no-decorate',
      '--format=%H%x09%cI%x09%s',
      '-3',
      'HEAD',
      '--',
    ],
    {
      cwd: p.path,
      env: { ...cleanEnv(), GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' },
      shell: false,
      windowsHide: true,
      timeout: 4500,
      signal,
      maxBuffer: 64000,
      encoding: 'utf8',
    },
  );
  return stdout.split(/\r?\n/).flatMap((line, index) => {
    const [sha, at, ...rest] = line.split('\t');
    if (!/^[a-f0-9]{40,64}$/.test(sha) || !timeOf(at)) return [];
    return [
      {
        id: 'git-' + sha,
        kind: 'commit',
        title: 'Git local · ' + sha.slice(0, 8),
        head: index === 0,
        origin: index === 0 ? 'HEAD local, déploiement non vérifié' : 'Historique local',
        at: iso(at),
        text: trim(rest.join(' '), 240),
        localOnly: true,
      },
    ];
  });
}
export function nexusAdapter({
  api = call,
  privacy = readPrivacy,
  search = cliRead,
  commits = readCommits,
} = {}) {
  async function list(signal) {
    const guard = privacy();
    if (guard.locked) throw fail('NEXUS est en profil privé.', 403);
    const all = await api('state', signal);
    return localProjects(all.projects || [], guard);
  }
  async function resolveGrant(grant, signal, send = false) {
    const p = (await list(signal)).find((x) => x.key === grant.key && x.binding === grant.binding);
    check(p, 'Accès NEXUS suspendu. Le projet est absent, déplacé ou protégé.', 403);
    if (send)
      check(grant.share && p.allowSend, 'Partage fermé dans Dot ou dans NEXUS. Utilise le bilan local.', 403);
    return p;
  }
  async function collect(
    grant,
    { signal, query = '', background = false, watchOnly = false, track = false, tracking = [] } = {},
  ) {
    const p = await resolveGrant(grant, signal);
    const warnings = [];
    let items = [];
    if (!watchOnly) {
      const state = await api('projects/' + p.id + '/state?n=8', signal);
      check(
        state &&
          typeof state.dossier === 'string' &&
          basename(state.dossier) === p.id &&
          (!p.projectData || resolve(p.projectData).toLowerCase() === resolve(state.dossier).toLowerCase()) &&
          (!state.projectId || state.projectId === p.id),
        'La fiche ne correspond pas au projet autorisé.',
        403,
      );
      items = journalItems(state);
    }
    if (!watchOnly && resolve(p.path).toLowerCase() === resolve(nexusHome).toLowerCase()) {
      try {
        const health = await api('health', signal);
        if (
          health.app !== 'NEXUS' ||
          health.ok !== true ||
          !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(health.version)
        )
          throw Error();
        items.push({
          id: 'service',
          kind: 'service',
          localOnly: true,
          title: 'NEXUS en service',
          origin: 'Réponse locale de /api/health',
          text: 'Le serveur actif déclare la version ' + health.version + '.',
          release: health.version,
          at: iso(Date.now()),
        });
      } catch {
        warnings.push('La version du serveur en service n’a pas pu être confirmée.');
      }
    }
    if (grant.git && !watchOnly) {
      try {
        items.push(...(await commits(p, signal)));
      } catch (e) {
        warnings.push(
          e.code === 'ENOENT'
            ? 'Pas de dépôt Git local lisible à la racine.'
            : 'Historique Git local non disponible. Aucun accès au dépôt distant.',
        );
      }
    }
    if (grant.sessions) {
      try {
        const s = await api('dot/status', signal);
        if (!s.configured || !s.allowed || !s.enabled || s.paused || s.remote)
          warnings.push('Sessions non lues, Dot V5 est en pause ou indisponible.');
        else {
          const board = await api('dot/board?project=' + encodeURIComponent(p.id), signal);
          const cards = boardItems(board, p);
          if ((track || tracking.includes(grant.key)) && cards.some((x) => x.trackable && x.locator)) {
            try {
              const threads = await api('t3/fils?projet=' + encodeURIComponent(p.id), signal);
              attachRunKeys(cards, p, threads);
            } catch {
              warnings.push('L’identité des tours T3 n’a pas pu être vérifiée.');
            }
          }
          const after = await api('dot/status', signal);
          if (!after.configured || !after.allowed || after.paused || !after.enabled || after.remote)
            throw Error();
          if (board.report?.partial || !board.report) warnings.push('Bilan T3 incomplet.');
          if (board.report?.cards?.some((x) => x.limited))
            warnings.push('Certaines réponses restent fermées dans NEXUS.');
          items.push(...cards);
        }
      } catch {
        warnings.push('Les sessions T3 et NEXUS n’ont pas pu être vérifiées.');
      }
    }
    const queryText = clean(query).replace(
      new RegExp('\\b' + norm(p.name.split(/\s+[—–-]\s+/)[0]).replace(/ /g, '\\s+') + '\\b', 'ig'),
      '',
    );
    if (!background && !watchOnly && grant.docs && safeQuery(queryText)) {
      const results = await Promise.allSettled(
        ['sources', 'notes'].map((mode) => search(p, mode, queryText, signal)),
      );
      for (const [i, res] of results.entries()) {
        if (res.status === 'fulfilled') items.push(...res.value);
        else
          warnings.push(i ? 'Carnet partagé indisponible ou non relié.' : 'Index documentaire indisponible.');
      }
    }
    signal?.throwIfAborted();
    // La fiche et les lectures optionnelles peuvent prendre plusieurs secondes.
    // Recontrôler le chemin et les droits après ces lectures, même pour le bilan local.
    const current = await resolveGrant(grant, signal);
    signal?.throwIfAborted();
    if (!items.length) warnings.push('Aucune preuve disponible dans ce projet.');
    return { items, warnings, allowSend: p.allowSend && current.allowSend };
  }
  async function locate(grant, item, signal) {
    check(item?.key === grant.key && grant.kind === 'project', 'Source inconnue.', 404);
    const p = await resolveGrant(grant, signal);
    const url = base + '/#/';
    if (item.kind === 'session') {
      check(
        grant.sessions && /^[a-f0-9]{32}$/i.test(item.locator || '') && ['NEXUS', 'T3'].includes(item.source),
        'Ce tour ne fournit pas de lien vérifiable.',
        403,
      );
      const active = async () => {
        const s = await api('dot/status', signal);
        check(
          s.configured && s.allowed && s.enabled && !s.paused && !s.remote,
          'Accès aux fils suspendu dans NEXUS.',
          403,
        );
      };
      await active();
      const loc = await api('dot/board-source?project=' + p.id + '&key=' + item.locator, signal);
      await active();
      await resolveGrant(grant, signal);
      if (item.source === 'NEXUS' && idOK(loc.threadId))
        return { url: url + 'fils/' + loc.threadId, label: 'Ouvrir le fil NEXUS' };
      if (
        item.source === 'T3' &&
        loc.projectId === p.id &&
        typeof loc.threadUrl === 'string' &&
        /^http:\/\/(?:127\.0\.0\.1|localhost):4771\/[\w-]{1,120}\/[\w-]{1,150}$/.test(loc.threadUrl)
      )
        return { url: loc.threadUrl, label: 'Ouvrir le fil T3' };
      throw fail('Ce lien local n’a pas pu être vérifié. Retrouve le fil dans NEXUS.', 403);
    }
    const note = ['document', 'note'].includes(item.kind);
    check(
      note ? grant.docs : ['state', 'next', 'journal', 'service', 'commit'].includes(item.kind),
      'Lecture non autorisée.',
      403,
    );
    return {
      url: url + (note ? 'connaissances/' : 'projets/') + p.id,
      label: note ? 'Ouvrir le carnet du projet' : 'Ouvrir le projet NEXUS',
    };
  }
  return { list, resolveGrant, collect, locate };
}
