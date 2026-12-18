import { createHash, randomUUID } from 'node:crypto';
import { getCodexQuota } from '../codex-quota.mjs';
import { getAgyQuota } from '../quota.mjs';
import {
  actionResult,
  launchAction,
  listActions,
  loadActions,
  stopAction,
  waitAction,
} from '../project-actions.mjs';
import { listFonds } from '../fonds.mjs';
import { fail } from './codex.mjs';
import { validate, line, CLOCK, scope } from './policy.mjs';
import { activity, forProject } from './context.mjs';
import { journalDate } from './briefing.mjs';
import { allowance, PRIORITIES } from './budget.mjs';

export const DELEGATES = ['claude', 'agy', 'codex', 'panel'];
export const TASK_TYPES = ['brief', 'review', 'reminder', 'ask', 'action', ...DELEGATES];
const WHEN = [
  'now',
  'once',
  'daily',
  'weekly',
  'gpu',
  'quota',
  'gemini',
  'after',
  'finish',
  'waiting',
  'idle',
];
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function nextTime(task, now) {
  if (!['daily', 'weekly'].includes(task.when)) return null;
  const [h, m] = task.clock.split(':').map(Number);
  const next = new Date(now);
  next.setHours(h, m, 0, 0);
  if (+next <= +now) next.setDate(next.getDate() + 1);
  if (task.when === 'weekly') next.setDate(next.getDate() + ((task.weekday - next.getDay() + 7) % 7));
  return +next;
}

export async function projectActions(project) {
  if (!project || (project.nodeId && project.nodeId !== 'local')) return [];
  const { actions } = await loadActions(project);
  return actions
    .filter((a) => !a.fond && !a.carte)
    .map((a) => ({
      id: a.id,
      label: a.label,
      effect: a.effet,
      command: a.apercu,
      hash: digest(a),
    }));
}

export async function makeTask(raw, state, now = new Date()) {
  const { settings: s, tasks } = state;
  const projectId = raw.projectId || '';
  const project = await forProject(projectId);
  const rights = scope(s, projectId, now);
  validate(TASK_TYPES.includes(raw.kind) && WHEN.includes(raw.when));
  const when = raw.when,
    kind = raw.kind;
  const priority = raw.priority ?? 'normal';
  validate(PRIORITIES.includes(priority), 'Priorité inconnue.');
  const data = {
    priority,
    id: randomUUID(),
    at: now.toISOString(),
    projectId,
    kind,
    when,
    status: 'pending',
    runs: 0,
    text: line(raw.text, 4000),
    private: rights.localOnly || !!raw.private || (!!projectId && !rights.share) || kind === 'action',
    next: +now,
    note: '',
    turnId: '',
    last: '',
  };
  if (when === 'once') {
    data.next = new Date(raw.at).getTime();
    validate(data.next > +now, 'Choisis une date à venir.');
  }
  if (kind === 'review') {
    validate(
      !projectId &&
        Array.isArray(raw.targets) &&
        raw.targets.length >= 1 &&
        raw.targets.length <= 12 &&
        raw.targets.every((n) => typeof n === 'string' && n && !Object.hasOwn(Object.prototype, n)),
      'Depuis la discussion générale, choisis de 1 à 12 projets pour ton bilan.',
    );
    data.targets = [...new Set(raw.targets)].sort();
    for (const key of data.targets) {
      await forProject(key);
      validate(
        !scope(s, key, now).confidential,
        'Un projet confidentiel se consulte dans sa propre discussion.',
      );
    }
    data.private = true;
  }
  if (when === 'waiting') {
    data.delay = raw.delay ?? 0;
    validate(
      Number.isInteger(data.delay) && data.delay >= 0 && data.delay <= 1440,
      'Précise un délai de 0 à 1 440 minutes.',
    );
  }
  if (['daily', 'weekly'].includes(when)) {
    validate(CLOCK.test(raw.clock) && typeof raw.clock === 'string', 'Heure invalide.');
    data.clock = raw.clock;
    data.weekday = Number(raw.weekday || 0);
    validate(Number.isInteger(data.weekday) && data.weekday >= 0 && data.weekday < 7);
    data.next = nextTime(data, now);
  }
  if (when === 'after') {
    const parent = tasks.find((t) => t.id === raw.after && t.projectId === projectId);
    validate(parent, 'Choisis une mission précédente dans ce projet.');
    data.after = parent.id;
    data.private ||= parent.private;
    if (raw.useResult === true) {
      validate(
        kind === 'ask' || DELEGATES.includes(kind),
        'Seule une mission IA peut recevoir une réponse précédente.',
      );
      data.useResult = true;
    }
  }
  if (when === 'finish') {
    const a = await activity(projectId);
    data.waitIds = [
      ...a.fils.filter((f) => f.enCours).map((f) => f.id),
      ...a.other.filter((f) => f.status === 'running').map((f) => f.id),
    ];
    data.waitRuns = a.running.map((r) => r.id);
    validate(data.waitIds.length || data.waitRuns.length, 'Aucun fil en cours à surveiller.');
  }
  if (when === 'idle') {
    data.days = Number(raw.days);
    validate(
      project && Number.isInteger(data.days) && data.days >= 1 && data.days <= 365,
      'Renseigne un projet et un nombre de jours.',
    );
  }
  if (kind === 'action') {
    const action = (await projectActions(project)).find((a) => a.id === raw.actionId);
    validate(
      action && raw.hash === action.hash && raw.confirm === true,
      'Relis et confirme la commande de cette action.',
    );
    validate(
      action.effect === 'lecture' || (when === 'now' && project.editPolicy !== 'none'),
      'Une modification demande un accord immédiat et un projet modifiable.',
    );
    data.actionId = action.id;
    data.hash = action.hash;
    data.modify = action.effect === 'modifie';
  }
  if (DELEGATES.includes(kind)) validate(raw.confirm === true, 'Confirme la transmission de la mission.');
  assertTask(data, s, now);
  data.key = digest([
    projectId,
    kind,
    when,
    data.text,
    data.clock,
    data.weekday,
    data.actionId,
    data.after,
    when === 'once' ? data.next : 0,
    data.days,
    data.useResult,
    data.private,
    data.targets,
    data.delay,
  ]);
  return data;
}

export function assertTask(t, s, now = new Date()) {
  const rights = scope(s, t.projectId, now);
  if (
    t.kind === 'review' &&
    (!t.private || t.projectId || !t.targets?.length || t.targets.some((k) => scope(s, k, now).confidential))
  )
    throw fail('Ce bilan contient un projet devenu confidentiel. Vérifie la sélection.', 403);
  if (rights.level < 1 && !['brief', 'review', 'reminder'].includes(t.kind))
    throw fail('Projet en observation. Seuls les bilans sans IA et les rappels sont autorisés.', 403);
  if (t.when === 'after' && rights.level < 4)
    throw fail('Les missions en chaîne nécessitent le niveau 4.', 403);
  if (t.kind === 'action') {
    if (rights.level < 3 || !s.projects[t.projectId]?.actions.includes(t.actionId) || rights.confidential) {
      throw fail('Action non autorisée pour ce projet ou ce profil.', 403);
    }
  }
  if (DELEGATES.includes(t.kind)) {
    if (s.mode === 'eco') throw fail('Les avis cloud sont suspendus en mode Économie.', 403);
    if (rights.level < 2 || !t.projectId)
      throw fail('Choisis un projet et le niveau 2 au minimum pour demander un avis.', 403);
    if (!rights.share || rights.localOnly || t.private)
      throw fail('Le partage du contexte de ce projet doit être explicitement autorisé.', 403);
  }
}

export async function condition(t, state, resources, now = new Date()) {
  if (t.status !== 'pending' || t.next > +now) return false;
  switch (t.when) {
    case 'after': {
      const parent = state.tasks.find((p) => p.id === t.after && p.projectId === t.projectId);
      if (!parent) throw fail('La mission précédente a été retirée.', 403);
      return parent.status === 'done' || (parent.runs > 0 && parent.status === 'pending' && !parent.note);
    }
    case 'gpu':
      return (
        !(await resources.gpu(state.settings)).block &&
        scope(state.settings, t.projectId, now).profile !== 'gaming'
      );
    case 'quota':
    case 'gemini': {
      if (scope(state.settings, t.projectId, now).localOnly) return false;
      const gauges = resources.quotas ? await resources.quotas() : null;
      const quota = gauges
        ? t.when === 'quota'
          ? gauges.quota
          : gauges.gemini
        : t.when === 'quota'
          ? await getCodexQuota()
          : await getAgyQuota();
      return !allowance(
        state.settings,
        quota,
        { auto: !['reminder', 'brief', 'review'].includes(t.kind), priority: t.priority },
        now,
      ).reason;
    }
    case 'finish':
    case 'waiting':
    case 'idle': {
      const a = await (resources.activity || activity)(t.projectId);
      if (t.when === 'waiting')
        return a.waits.some((w) => +now - (w.at || Date.parse(t.at)) >= (t.delay || 0) * 60000);
      if (t.when === 'idle') {
        const dates = [...a.allT3.map((f) => f.maj), ...a.other.map((f) => f.updatedAt)];
        const { readProjectState } = await import('../project-context.mjs');
        const p = await readProjectState(t.projectId, { journalLimit: 1 });
        const latest = Math.max(
          0,
          ...dates.concat(p.updatedAt, journalDate(p.journal[0])).map((d) => Date.parse(d) || 0),
        );
        return (
          latest > 0 &&
          !(a.configured && !a.available) &&
          !a.runs &&
          !a.waiting &&
          +now - latest > t.days * 86400000
        );
      }
      return (
        t.waitIds.every(
          (id) =>
            a.allT3.some((f) => f.id === id && !f.enCours && !f.attend) ||
            a.other.some((f) => f.id === id && f.status !== 'running'),
        ) &&
        (t.waitRuns || []).every((id) =>
          a.jobs.some((r) => r.id === id && !['running', 'queued'].includes(r.status)),
        )
      );
    }
    default:
      return true;
  }
}

export async function checkProjectIdle(p, { t3 = false } = {}) {
  const a = await activity(p.id, { force: true });
  const fonds = await listFonds({ limit: 0 });
  // Le pont T3 contrôle lui-même l'atelier dans une transaction en lecture seule.
  // Une action de projet n'a que le relevé d'activité pour faire ce contrôle.
  if (!t3 && a.configured && !a.available)
    throw fail('Atelier indisponible. Impossible de vérifier les travaux en cours.', 409);
  if (
    a.runs ||
    a.waiting ||
    a.allT3.some((f) => f.enCours || f.attend) ||
    fonds.enCours.some((r) => r.projectId === p.id) ||
    (t3 && (await listActions(p)).enCours)
  )
    throw fail('Une IA travaille déjà sur ce projet ou attend un accord.', 409);
}

export async function projectAction(t, signal, settings) {
  const p = await forProject(t.projectId);
  await checkProjectIdle(p);
  const op = await launchAction(p, t.actionId, {
    confirme: t.modify,
    verifyAction(action) {
      signal.throwIfAborted();
      assertTask(t, settings());
      if (action.fond || action.carte || digest(action) !== t.hash || (t.modify && p.editPolicy === 'none'))
        throw fail('La commande ou les droits ont changé. Nouvelle confirmation nécessaire.', 403);
    },
  });
  const stop = () => {
    try {
      stopAction(p, t.actionId);
    } catch {}
  };
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  try {
    await waitAction(p.id);
    const { resultat } = await actionResult(p, t.actionId);
    if (!resultat || resultat.at !== op.startedAt || !resultat.ok)
      throw fail('Action interrompue ou en échec. Consulte sa fiche projet.', 409);
    return `Action terminée · ${op.label}\n\n${String(resultat.sortie || '').slice(-6000)}`;
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

export function finishTask(t, turn, now = new Date()) {
  t.last = now.toISOString();
  t.turnId = turn.id;
  t.note = turn.error || '';
  t.runs++;
  t.status = turn.status;
  const next = nextTime(t, now);
  if (next && turn.status === 'done') {
    t.next = next;
    t.status = 'pending';
  }
}
