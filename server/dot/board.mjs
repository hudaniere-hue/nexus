// Suivi en lecture seule. Pas de contenu de session dans les tours, les consignes ou les notifications.
import { projectQuestion, reportWords } from '../../public/js/dot/bilan.mjs';
import { createHash } from 'node:crypto';
import { getProjects } from '../store.mjs';
import { readReply } from './session.mjs';
import { lien } from '../t3.mjs';
import { readProjectState } from '../project-context.mjs';
import { activity, detailRequest } from './context.mjs';
import { scope } from './policy.mjs';
import { journalDate } from './briefing.mjs';
import { normal } from './lifestyle.mjs';
import { fail } from './codex.mjs';

const fingerprint = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 32);
const clean = (s, n = 180) =>
  String(s || '')
    .replace(/https?:\/\/\S+|\S+@\S+|\b[A-Z]:[\\/]\S+|(?:^|\s)\/\S+|\b[\w=-]{30,}\b/gi, ' […] ')
    .replace(/(?:mot de passe|password|token|secret|api[_ -]?key|identifiant)\s*[:=]\s*\S+/giu, '[…]')
    .replace(/[*#<>_\x60\[\]\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, n);
const epoch = (s) => Date.parse(s) || 0;
const recent = (a, b) => epoch(b.at) - epoch(a.at);
const labels = {
  approval: 'Accord requis',
  input: 'Réponse demandée',
  waiting: 'Intervention demandée',
  error: 'Échec',
  running: 'En cours',
  queued: 'En file',
  done: 'Tour terminé',
  idle: 'Au repos',
  stopped: 'Interrompu',
  journal: 'Journal',
};
const priority = [
  'approval',
  'input',
  'waiting',
  'error',
  'running',
  'queued',
  'older',
  'stopped',
  'done',
  'journal',
  'idle',
];
const needs = (r) => ['approval', 'input', 'waiting', 'error'].includes(r.status);
// Conserver les accords et questions explicites en tête. L'ancienneté d'une attente
// ordinaire ne doit pas masquer un calcul qui vient de démarrer.
const rank = (r) => priority.indexOf(r.older ? 'older' : r.status);
const sort = (a, b) => rank(a) - rank(b) || recent(a, b);
function agent(a) {
  const k = normal(a);
  return /claude|sonnet|opus/.test(k)
    ? 'Claude'
    : /gemini|agy|neon/.test(k)
      ? 'Gemini'
      : /codex|gpt|astra|luna/.test(k)
        ? 'Codex'
        : /local|qwen/.test(k)
          ? 'Qwen'
          : '';
}
function nexusStatus(t, r, pending, at) {
  // Comme sur l'accueil de NEXUS, « Ignorer » vaut jusqu'au prochain mouvement.
  // Une véritable demande d'accord ou un travail en cours reste prioritaire.
  if (pending.has(r?.id)) return 'approval';
  if (t.driveWaiting) return 'waiting';
  if (t.queued || r?.status === 'queued') return 'queued';
  if (t.status === 'running' || r?.status === 'running') return 'running';
  if (t.ignored) return t.unread ? 'done' : '';
  if (t.partialSlot) return 'error';
  if (t.status === 'waiting_human') {
    const piloted = Object.values(t.participants || {}).some((p) => p?.agent === 'pilot');
    const changed = epoch(t.updatedAt || t.lastAiAt);
    if (piloted || (changed && +at - changed >= 14 * day)) return 'idle';
    return 'waiting';
  }
  if (t.status === 'stopped') return 'stopped';
  if (['error', 'failed'].includes(t.status)) return 'error';
  return t.lastAiAt || t.status === 'done' ? 'done' : 'idle';
}
export function activityRows(a, clock = Date.now()) {
  const rows = [];
  const jobMap = new Map((a.jobs || []).filter((r) => r.threadId).map((r) => [r.threadId, r]));
  const pending = new Set(a.pendingRuns || []);
  const add = (source, id, project, status, at, title, model, extra = {}) => {
    if (!project || !id) return;
    const key = fingerprint([source, id, project]);
    const family = normal(model)
      .split(' ')
      .find((k) => ['astra', 'luna', 'opus', 'neon', 'sonnet', 'sol'].includes(k));
    rows.push({
      source,
      id,
      project,
      key,
      version: fingerprint([key, status, at, title, model, extra]),
      status,
      older:
        (status === 'error' || (source === 'NEXUS' && status === 'waiting')) &&
        epoch(at) > 0 &&
        +clock - epoch(at) >= day,
      at: at || '',
      title: clean(title, 100),
      agent: agent(model),
      family,
      ...extra,
    });
  };
  for (const f of a.fils || []) {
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
    add('T3', f.id, f.projetId, status, f.maj, f.titre, [f.provider, f.modele].join(' '), {
      runId: f.runId,
      alsoAsked: !!(f.accord && f.question),
    });
  }
  const busy = new Set();
  for (const t of a.other || []) {
    const r = (a.running || []).find((job) => job.threadId === t.id) || jobMap.get(t.id);
    const p = t.participants?.[t.lastAiAuthor || 'a'] || t.participants?.a;
    const status = nexusStatus(t, r, pending, clock);
    if (!status) continue;
    if (r) busy.add(r.id);
    add('NEXUS', t.id, t.projectId, status, t.updatedAt || t.lastAiAt, t.title, p?.model || p?.agent);
  }
  for (const r of a.running || [])
    if (!busy.has(r.id))
      add(
        'Mission',
        r.id,
        r.projectId,
        pending.has(r.id) ? 'approval' : r.status,
        r.startedAt || r.createdAt,
        r.title,
        r.agent,
      );
  return rows.sort(sort);
}
export function boardIntent(text, previous, at) {
  const key = reportWords(text)
    .replace(/^(?:voir )?ce que fait /, 'que fait ')
    .replace(
      /^(?:(?:qu est )?ce qu(?:e)? )?(claude|codex|gemini|qwen|astra|luna|neon|opus|sonnet) (?:est en train de faire|fait)(?= |$)/,
      'que fait $1',
    );
  const wake = previous && +at - previous.at >= 0 && +at - previous.at <= 300000;

  const family = key.match(/\b(claude|opus|sonnet|gemini|neon|codex|qwen|astra|luna)\b/)?.[1];
  const filter = family
    ? {
        agent: agent(family),
        family: ['claude', 'gemini', 'codex', 'qwen'].includes(family) ? undefined : family,
      }
    : {};
  const since = /depuis (?:ce matin|hier|mon depart|la derniere fois|le dernier (?:point|bilan))/.exec(
    key,
  )?.[0];
  const q = (since ? key.replace(since, '').trim().replace(/^et +/, '') : key).trim();
  if (
    /^(?:est ce que )?(?:(?:tu as|t as|as tu|avoir) acces (?:aux|a mes|a nos)|tu vois (?:les|mes|nos)) (?:projets|sessions)(?: nexus)?$/.test(
      q,
    )
  )
    return { kind: 'access' };
  const request = projectQuestion(q);
  if (request)
    return { ...request, kind: since && request.kind === 'brief' ? 'changes' : request.kind, since };
  const named = detailRequest(q, null, at);
  if (named) return { kind: 'project', target: named.target, detail: true, ...filter, since };
  if (
    /^(?:ou en sont (?:mes|les) (?:sessions|fils|agents)|que font (?:mes|les) agents|qui travaille(?: sur quoi)?|quels agents travaillent)$/.test(
      q,
    )
  )
    return { kind: since ? 'changes' : 'brief', since };
  if (
    /^(?:qui (?:m attend|attend(?: ma reponse| mon accord| une reponse)?|a besoin de moi)|qu est ce qui (?:bloque|necessite (?:vraiment )?mon intervention)|quels (?:agents|projets) (?:attendent|sont bloques)|mes (?:urgences|blocages|decisions)|a traiter)$/.test(
      q,
    )
  )
    return { kind: 'waiting', since };
  if (
    /^(?:quoi de neuf|qu est ce qui (?:a change|a avance)|j ai rate quoi|qu est ce que j ai rate|fais (?:moi )?(?:le|un) (?:point|bilan)(?: sur (?:mes|les) projets)?|bilan du jour|resume ma journee|(?:alors )?ca avance|ou en sont mes projets|montre mes projets)$/.test(
      q,
    )
  )
    return { kind: since || /neuf|change|avance|rate/.test(q) ? 'changes' : 'brief', since };
  if (
    /^(?:quels projets (?:sont a l arret|n avancent plus|sont inactifs)(?: depuis plusieurs jours)?|projets inactifs)$/.test(
      q,
    )
  )
    return { kind: 'idle' };
  if (
    /^(?:est ce que )?(?:deux agents travaillent sur la meme chose|il y a des doublons|quels sont les doublons)$/.test(
      q,
    )
  )
    return { kind: 'duplicates' };
  if (
    /^(?:compare (?:les (?:avis|conclusions) de )?(?:claude et gemini|gemini et claude)|(?:claude et gemini|gemini et claude) sont ils d accord)$/.test(
      q,
    )
  )
    return { kind: 'compare', detail: true };
  const byProject = q.match(
    /^(?:et |ou en est |que fait |qu est ce que fait |sur quoi travaille )(?:claude|codex|gemini|qwen|astra|luna|neon|opus|sonnet) (?:sur|dans) (?:le projet )?(.{1,70})$/,
  );
  if (byProject) return { kind: 'project', target: byProject[1], detail: true, ...filter, since };
  const who = q.match(
    /^(?:et |quel est le dernier (?:resultat|message|retour|avis) de |(?:dis moi )?ce qu a fait |qu a (?:dit|fait|termine|livre) |ou en est |qu est ce que fait |que fait |pourquoi |sur quoi travaille |est ce que |reviens sur (?:ce que disait |ce qu a dit )?)(claude|codex|gemini|qwen|astra|luna|neon|opus|sonnet)(?: exactement| est bloque| a termine.*| a fini.*)?$/,
  );
  if (who) return { kind: 'agent', ...filter, detail: true, since };
  const which = q.match(
    /^(?:(?:fais le (?:point|bilan) sur |que font (?:les|mes) agents sur |que se passe t il (?:sur|dans) |ou en est |remets moi dans )(?:le projet )?|reprends le projet )(.{1,70})$/,
  );
  if (which && !/ (?:et|puis) /.test(which[1]))
    return { kind: 'project', target: which[1], detail: true, since };
  if (!wake) return null;
  const other = q.match(/^et (?:sur|dans|pour) (?:le projet )?(.{1,70})$/);
  if (other && !/\b(?:et|puis|ensuite)\b/.test(other[1]))
    return { kind: 'project', target: other[1], detail: true, since };
  if ((since && !q) || /^(?:et depuis|et depuis ce matin)$/.test(q)) return { kind: 'changes', since };
  if (
    /^(?:qu est ce qu il reste a faire|et maintenant|je dois faire quoi|je commence par quoi|quelle est la prochaine etape)$/.test(
      q,
    )
  )
    return { ...previous.intent, followup: true, advice: true, detail: true };
  if (
    /^(?:que me conseilles tu|qu est ce que tu me conseilles(?: de faire)?|tu en penses quoi|par (?:quoi|ou) commencer|ton avis)$/.test(
      q,
    )
  )
    return { ...previous.intent, followup: true, advice: true, detail: true };
  if (
    /^(?:l autre|(?:et )?le suivant|(?:et )?la suivante|et l autre(?: projet)?|et (?:le|la) (?:deuxieme|seconde?)|et les autres(?: projets)?|passe au suivant)$/.test(
      q,
    )
  )
    return { ...previous.intent, followup: true, next: true, detail: true };
  if (/^(?:reviens (?:sur|au) (?:le )?premier|le premier)$/.test(q))
    return { ...previous.intent, followup: true, first: true, detail: true };
  if (
    /^(?:precise[rz]?|(?:donne moi )?(?:les|plus de) details|developpe[rz]?|plus de details|detaille[rz]?|dis m en plus|tu peux m en dire plus|m en dire plus|sur quoi|qui fait quoi|explique moi pourquoi|pourquoi|il attend quoi|qu est ce qu il attend|quel travail|quel agent|qui travaille|que fait il|qu est ce qu il fait|et la suite|fais plus court|en bref)(?: un peu)?$/.test(
      q,
    )
  )
    return { ...previous.intent, followup: true, detail: true, short: /court|bref/.test(q) };
  return null;
}
export function extractProgress(text) {
  if (typeof text !== 'string') return '';
  const lines = text
    .slice(-6000)
    .replace(/\x60{3}[^]*?\x60{3}/g, '')
    .split(/\r?\n/)
    .map((x) => clean(x, 220))
    .filter((x) => x.length > 6);
  const known = lines.filter((x) =>
    /vérifi|réussi|test|termin|attend|reste|blocage|bloqu|prochaine|correctif|livré|décision/i.test(x),
  );
  return (known.length ? known.slice(-2) : lines.slice(-1)).join(' ').slice(0, 320);
}

const day = 86400000;
function cutoff(since, at) {
  if (!since || !/ce matin|hier/.test(since)) return 0;
  const start = new Date(at);
  start.setHours(0, 0, 0, 0);
  if (since.endsWith('hier')) start.setDate(start.getDate() - 1);
  return +start;
}
function similarity(rows) {
  const words = (r) =>
    new Set(
      normal(r.title)
        .split(' ')
        .filter((x) => x.length > 3 && !['avec', 'pour', 'dans', 'sans', 'depuis', 'projet'].includes(x)),
    );
  return rows.filter((r) =>
    rows.some((other) => {
      if (r === other || r.project !== other.project) return false;
      const a = words(r),
        b = words(other);
      return [...a].filter((k) => b.has(k)).length >= Math.max(2, Math.max(a.size, b.size) * 0.6);
    }),
  );
}
function advice(r) {
  if (!r) return 'Pas assez d’éléments pour te conseiller.';
  if (needs(r))
    return (
      'Je commencerais par ' +
      r.name +
      '. ' +
      (r.status === 'error'
        ? 'Relis l’erreur avant toute relance.'
        : 'Ouvre le fil pour vérifier la demande et y répondre.')
    );
  if (r.status === 'running')
    return 'Je laisserais ce travail se poursuivre. Je n’ai pas identifié de demande explicite.';
  return 'Vérifie le dernier résultat et la prochaine étape de ' + r.name + ' avant de relancer le travail.';
}
const describe = (r, detail) =>
  r.name +
  ' — ' +
  (r.agent ? r.agent + (r.family ? ' ' + r.family[0].toUpperCase() + r.family.slice(1) : '') + ', ' : '') +
  r.label.toLowerCase() +
  (detail && r.title ? ' sur « ' + r.title + ' »' : '') +
  '.' +
  (r.note ? ' ' + r.origin + ' — ' + r.note : '');
const regularKey = (p, remote) => fingerprint([p, remote]);
export function sessionBoard({ store, now, change, providers, access }) {
  const states = new Map(),
    notes = new Map(),
    deferred = new Map();
  let rev = 0;
  const projects = providers.projects || getProjects,
    getActivity = providers.resources?.activity || activity;
  const reply = providers.sessionReply || readReply,
    read = providers.projectState || readProjectState;
  const current = () => store.state.settings;
  const clear = () => {
    rev++;
    states.clear();
    notes.clear();
    deferred.clear();
  };
  const allowed = (s, p, remote) =>
    !scope(s, p, now()).confidential &&
    (!remote || (s.remote && s.mobileReports && s.projects[p]?.mobileSummary === true));
  const readable = (s, p) => allowed(s, p, false) && s.projects[p]?.readSessions === true;
  const canPrepare = (s, p) =>
    readable(s, p) &&
    s.sessionNotes &&
    s.support &&
    s.memory &&
    s.summaries &&
    scope(s, p, now()).level >= 1 &&
    ['work', 'night'].includes(scope(s, p, now()).profile);
  const channel = (req) => fingerprint([req.client || 'companion', !!req.remote, req.projectId || '']);
  function parse(req, text) {
    const key = channel(req);
    const intent = boardIntent(text, states.get(key), now());
    if ((!intent && !req.quick) || (intent && !intent.followup)) states.delete(key);
    return intent;
  }
  async function rows(s, projectId, remote, force = false) {
    const [all, a] = await Promise.all([projects(), getActivity(projectId, { force })]);
    const pool = all.filter((p) => (!projectId || projectId === p.id) && allowed(s, p.id, remote));
    const index = new Map(pool.map((p) => [p.id, clean(p.name, 90)]));
    const list = activityRows(a, now()).filter((r) => index.has(r.project));
    return {
      pool,
      allRows: list.map((r) => ({ ...r, name: index.get(r.project) })),
      partial: !!(a.configured && !a.available),
    };
  }
  function defer(src, delay = 3600000) {
    if (deferred.size >= 150) deferred.delete(deferred.keys().next().value);
    deferred.set(src.version, +now() + delay);
  }
  async function nextSource(signal, ready) {
    const s = current();
    if (!s.sessionNotes || !Object.keys(s.projects).some((id) => canPrepare(s, id))) return;
    const { allRows } = await rows(s, '', false);
    signal.throwIfAborted();
    const candidates = allRows
      .filter(
        (r) =>
          canPrepare(s, r.project) &&
          !notes.has(r.version) &&
          !(deferred.get(r.version) > +now()) &&
          r.status === 'done' &&
          +now() - epoch(r.at) > 90000 &&
          +now() - epoch(r.at) < 7 * day &&
          r.source !== 'Mission',
      )
      .sort(recent)
      .slice(0, 3);
    if (!candidates.length || (ready && !(await ready()))) return;
    for (const r of candidates) {
      signal.throwIfAborted();
      if (!canPrepare(current(), r.project)) continue;
      let raw;
      try {
        raw = await reply(r);
      } catch {
        signal.throwIfAborted();
        defer(r);
        continue;
      }
      signal.throwIfAborted();
      const text = typeof raw === 'string' ? clean(raw.slice(-4400), 3400) : '';
      if (!text) {
        defer(r, 6 * 3600000);
        continue;
      }
      if (canPrepare(current(), r.project)) return { project: r.project, version: r.version, text };
    }
  }
  function remember(src, text) {
    if (!canPrepare(current(), src.project)) return;
    if (notes.size >= 80) notes.delete(notes.keys().next().value);
    const summary = typeof text === 'string' ? clean(text, 320) : '';
    if (summary) notes.set(src.version, summary);
    else defer(src);
  }
  async function report(req, intent, { preview = false } = {}) {
    const s = current(),
      at = now(),
      projectId = req.projectId || '',
      remote = !!req.remote;
    access(remote, projectId);
    if (!s.enabled || s.paused) throw fail('Dot est en pause.', 409);
    if (remote && !s.mobileReports)
      return { handled: true, reply: 'Les bilans mobiles sont désactivés sur le PC.' };
    const revision = rev;
    const guard = () => {
      access(remote, projectId);
      if (
        revision !== rev ||
        JSON.stringify(s) !== JSON.stringify(current()) ||
        scope(s, projectId, at).profile !== scope(current(), projectId, now()).profile
      )
        throw fail('Autorisations modifiées. Redemande le bilan.', 409);
    };
    if (intent.kind === 'access') {
      const pool = (await projects()).filter(
        (p) => (!projectId || projectId === p.id) && allowed(s, p.id, remote),
      );
      guard();
      const count = pool.filter((p) => readable(s, p.id)).length;
      const reply = remote
        ? pool.length
          ? 'Sur le téléphone, je peux te donner le projet, l’agent et le statut. Dis « Fais le point ».'
          : 'Aucun projet sélectionné pour le bilan mobile. Vérifie les autorisations sur le PC.'
        : count
          ? 'Sur le PC, je peux lire les dernières réponses de ' +
            count +
            (count === 1 ? ' projet autorisé.' : ' projets autorisés.') +
            ' Dis « Fais le point » puis « Précise ».'
          : 'Je peux vérifier les statuts des projets visibles. La lecture des réponses est désactivée pour ces projets.';
      return { handled: true, reply };
    }
    const { pool, allRows, partial } = await rows(s, projectId, remote, true);
    guard();
    const key = channel(req),
      previous = states.get(key);
    const baselineKey = regularKey(projectId, remote);
    const baseline = store.state.boardMarks?.[baselineKey];
    const departure = intent.since === 'depuis mon depart';
    const start = departure ? store.state.boardDeparture : cutoff(intent.since, at);
    if (departure && (!start || start > +at))
      return {
        handled: true,
        reply: 'Je n’ai pas de départ enregistré. Essaie « Quoi de neuf depuis ce matin ? ».',
      };
    const selectedProject = intent.target
      ? pool.filter((p) =>
          [p.name, p.name.split(/\s+[—–-]\s+/u)[0]].some(
            (n) => normal(n) === intent.target || normal(n) === 'projet ' + intent.target,
          ),
        )
      : null;
    if (selectedProject && selectedProject.length !== 1)
      return {
        handled: true,
        reply:
          'Je ne peux pas identifier ce projet avec certitude. Vérifie le projet et les autorisations sur le PC.',
      };
    let list = allRows,
      problem = '',
      unavailable = false;
    // Un journal peut changer après la fermeture d’un fil. Comparer les dates
    // de ces sources sans dupliquer l’activité déjà annoncée pour ce projet.
    if (!remote && ['changes', 'idle', 'project', 'all', 'brief'].includes(intent.kind) && !intent.agent) {
      const picks = (selectedProject || pool).filter((p) => readable(s, p.id));
      if (picks.length > 24)
        problem += '24 journaux examinés au maximum. Choisis un projet pour le consulter seul. ';
      for (const p of picks.slice(0, 24)) {
        guard();
        const latest = list.filter((r) => r.project === p.id).sort(recent)[0];
        if (
          !intent.target &&
          !start &&
          intent.kind === 'brief' &&
          latest &&
          (needs(latest) || ['running', 'queued'].includes(latest.status))
        )
          continue;
        let record;
        try {
          record = await read(p.id, { journalLimit: 1 });
        } catch {
          unavailable = true;
          continue;
        }
        const journal = record?.journal?.[0];
        const written = epoch(journalDate(journal));
        const updated = record?.etatVide ? 0 : epoch(record?.updatedAt);
        const timestamp = Math.max(written, updated);
        if (!timestamp || timestamp > +at + 60000 || (latest && epoch(latest.at) >= timestamp)) continue;
        const isJournal = written >= updated;
        const note = clean(isJournal ? journal?.text : record.etat, 320);
        if (!note) continue;
        const origin = isJournal ? 'Journal du projet' : 'État du projet';
        list.push({
          key: fingerprint(['journal', p.id]),
          version: fingerprint([p.id, timestamp, note]),
          name: clean(p.name, 90),
          project: p.id,
          source: 'Journal',
          at: new Date(timestamp).toISOString(),
          status: 'journal',
          note,
          origin,
        });
      }
      guard();
    }
    if (selectedProject) list = list.filter((r) => r.project === selectedProject[0].id);
    const primary = intent.kind;
    if (intent.agent)
      list = list.filter((r) => r.agent === intent.agent && (!intent.family || r.family === intent.family));
    if (primary === 'compare')
      list = ['Claude', 'Gemini']
        .map((name) => list.filter((r) => r.agent === name).sort(recent)[0])
        .filter(Boolean);
    if (primary === 'waiting') list = list.filter(needs);
    if (primary === 'duplicates')
      list = remote
        ? []
        : similarity(list.filter((r) => r.status === 'running' || r.status === 'queued').slice(0, 60));
    if (primary === 'idle')
      list = pool.flatMap((p) => {
        const r = list.filter((r) => r.project === p.id).sort(recent)[0];
        return r && !needs(r) && r.status !== 'running' && epoch(r.at) && +at - epoch(r.at) >= 3 * day
          ? [r]
          : [];
      });
    if (start) list = list.filter((r) => epoch(r.at) >= start);
    if (primary === 'changes' && !start) {
      const size = list.length;
      list = [...list].sort(recent).slice(0, 250);
      if (size > list.length) problem = 'Comparaison limitée aux 250 sessions les plus récentes. ';
      if (intent.followup && previous?.keys)
        list = previous.keys.map((k) => list.find((r) => r.key === k)).filter(Boolean);
      else if (baseline) list = list.filter((r) => baseline[r.key] !== r.version);
      else {
        list = list.filter((r) => +at - epoch(r.at) <= day || needs(r));
        problem += 'Premier point sur les dernières 24 heures. ';
      }
    }
    if (primary === 'brief')
      list = list.filter(
        (r) =>
          r.status !== 'idle' &&
          (needs(r) || ['running', 'queued'].includes(r.status) || +at - epoch(r.at) < day),
      );
    if (primary !== 'compare' && !(primary === 'changes' && intent.detail)) list.sort(sort);
    if (!list.length && primary === 'project' && !remote && !intent.agent && !start) {
      const p = selectedProject?.[0];
      if (p && readable(s, p.id))
        list = [
          {
            key: fingerprint(p.id),
            name: clean(p.name),
            project: p.id,
            source: 'Journal',
            status: 'journal',
          },
        ];
    }
    if (primary === 'compare' && list.length !== 2) problem = 'Il me manque un des deux avis. ';
    let index = 0;
    if (intent.followup && !intent.first && previous?.selected) {
      // « Précise » cible le premier point, « suivant » saute les points déjà annoncés.
      const selected = intent.next ? previous.lastSpoken : previous.selected;
      const n = list.findIndex((r) => r.key === selected);
      if (n < 0)
        return {
          handled: true,
          reply: 'Ce fil n’est plus dans le bilan. Redemande le point pour actualiser.',
        };
      index = n + (intent.next ? 1 : 0);
    }
    if (index >= list.length && list.length)
      return { handled: true, reply: 'C’était le dernier élément de ce bilan.' };
    const compare = primary === 'compare' && !intent.followup && list.length === 2;
    const shown = list.slice(index, index + (preview ? 60 : intent.detail ? (compare ? 2 : 1) : 8));
    let availableReads = preview ? 3 : 2;
    const expand = async (r) => {
      const days = r.older ? Math.floor((+at - epoch(r.at)) / day) : 0;
      const row = {
        key: r.key,
        name: r.name,
        agent: r.agent,
        at: r.at,
        source: r.source,
        label: r.alsoAsked
          ? 'Accord et réponse demandés'
          : labels[r.status] +
            (days > 0 ? ' · dernière activité il y a ' + days + (days === 1 ? ' jour' : ' jours') : ''),
        status: r.status,
      };
      // Aucun titre, lien, message ou résumé de contenu ne sort par le canal mobile.
      if (remote) return row;
      row.title = r.title;
      row.family = r.family;
      if (r.source === 'T3' || r.source === 'NEXUS') row.canOpen = true;
      if (r.note && r.source === 'Journal') {
        row.note = r.note;
        row.origin = r.origin;
        return row;
      }
      if (!readable(s, r.project)) {
        row.limited = true;
        return row;
      }
      if (notes.has(r.version)) {
        row.note = notes.get(r.version);
        row.origin = 'Résumé local à vérifier';
      }
      if (
        !row.note &&
        (intent.detail || preview || ['brief', 'changes', 'waiting'].includes(primary)) &&
        availableReads > 0
      ) {
        availableReads--;
        guard();
        if (r.source !== 'Journal' && r.source !== 'Mission') {
          try {
            const raw = await reply(r);
            const excerpt = extractProgress(raw);
            if (excerpt) {
              row.note = excerpt;
              row.origin = 'Dernière réponse';
              if (/\?\s*$/.test(raw) && !needs(r)) row.question = 'Question possible, à vérifier';
            }
          } catch {
            unavailable = true;
          }
        }
        if (!row.note) {
          try {
            guard();
            const p = await read(r.project, { journalLimit: 1 });
            const j = p.journal?.[0];
            row.note = clean(j?.text || (!p.etatVide ? p.etat : ''), 250);
            row.origin = j ? 'Journal du projet ' + clean(j.title, 16) : 'État du projet';
          } catch {
            unavailable = true;
          }
        }
      }
      return row;
    };
    const cards = [];
    // Borner le nombre de lectures et les effectuer en série.
    for (const row of shown) cards.push(await expand(row));
    guard();
    if (partial) problem = 'Bilan partiel, T3 est indisponible. ' + problem;
    if (unavailable) problem += 'Une source n’a pas pu être lue. ';
    if (primary === 'duplicates' && remote) problem = 'Cette comparaison est réservée au PC. ';
    const counts = {
      waiting: list.filter(needs).length,
      running: list.filter((r) => r.status === 'running').length,
      items: list.length,
    };
    let text =
      primary === 'changes'
        ? 'Aucun changement repéré.'
        : primary === 'waiting'
          ? 'Aucune demande explicite ni échec repéré.'
          : 'Aucun travail correspondant dans les projets autorisés.';
    if (cards.length) {
      if (intent.advice) text = advice(cards[0]);
      else if (compare)
        text =
          cards.map((r) => describe(r, true)).join(' ') +
          (shown[0].project === shown[1].project
            ? ' Ces deux retours ne suffisent pas à confirmer un accord.'
            : ' Ces avis concernent des projets différents.');
      else if (intent.detail)
        text =
          describe(cards[0], true) +
          (cards[0].question ? ' ' + cards[0].question + '.' : '') +
          (cards[0].limited
            ? ' Pour lire la dernière réponse, autorise la lecture des sessions dans les droits du projet.'
            : '');
      else
        text =
          (primary === 'duplicates' ? 'Titres proches à vérifier. ' : '') +
          cards
            .slice(0, 2)
            .map((r) => describe({ ...r, note: r.note?.slice(0, 160) }, true))
            .join(' ') +
          (list.length > 2
            ? ' Et ' + (list.length - 2) + (list.length === 3 ? ' autre élément.' : ' autres éléments.')
            : '');
      if (intent.short) text = cards[0].name + '. ' + cards[0].label + '.';
    }
    if (remote && !pool.length)
      text = 'Aucun projet sélectionné pour le bilan mobile. Vérifie les autorisations sur le PC.';
    if (!preview) {
      const spoken = intent.detail && !compare ? 1 : 2;
      if (states.size > 60) states.delete(states.keys().next().value);
      states.set(key, {
        at: +at,
        keys: list.slice(0, 100).map((r) => r.key),
        selected: cards[0]?.key,
        lastSpoken: cards.slice(0, spoken).at(-1)?.key,
        intent: {
          kind: primary,
          agent: intent.agent,
          family: intent.family,
          target: intent.target,
          since: intent.since,
        },
      });
      if (!partial && !unavailable && !intent.detail && primary === 'changes' && !start && s.memory) {
        const rendered = new Set(shown.map((r) => r.key));
        const remaining = new Set(list.filter((r) => !rendered.has(r.key)).map((r) => r.key));
        const marks = Object.fromEntries(
          [...allRows]
            .sort(recent)
            .slice(0, 250)
            .filter((r) => !remaining.has(r.key) || baseline?.[r.key])
            .map((r) => [r.key, remaining.has(r.key) ? baseline?.[r.key] : r.version]),
        );
        if (JSON.stringify(marks) !== JSON.stringify(baseline))
          change((state) => {
            state.boardMarks ??= {};
            if (Object.keys(state.boardMarks).length >= 50)
              delete state.boardMarks[Object.keys(state.boardMarks)[0]];
            state.boardMarks[baselineKey] = marks;
          });
      }
    }
    return {
      handled: true,
      reply: problem + text,
      report: { cards, partial: partial || unavailable, at: at.toISOString(), counts, problem },
    };
  }
  async function locate(projectId, key) {
    const s = current(),
      revision = rev;
    if (!s.enabled || s.paused || !/^[a-f0-9]{32}$/.test(key)) throw fail('Source indisponible.', 404);
    const { allRows } = await rows(s, projectId, false, true);
    const row = allRows.find((r) => r.key === key);
    if (!row || revision !== rev || !allowed(current(), row.project, false))
      throw fail('Source déplacée ou inaccessible. Actualise le bilan.', 404);
    if (row.source === 'NEXUS') return { threadId: row.id };
    if (row.source === 'T3') return { threadUrl: lien(row.id), projectId: row.project };
    throw fail('Ce point n’a pas de fil associé.', 404);
  }
  return { parse, report, locate, clear, nextSource, remember, defer, canPrepare };
}
