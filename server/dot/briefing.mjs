// Synthèses et surveillance locales. Aucune note de projet ne participe aux annonces globales.
import { createHash } from 'node:crypto';
import { readProjectState } from '../project-context.mjs';
import { activity, forProject } from './context.mjs';
import { remaining } from './codex.mjs';

export const journalDate = (entry) =>
  entry?.title?.match(/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d/)?.[0].replace(' ', 'T');
const clip = (s, n) =>
  String(s || '')
    .replace(/^[\s#>*-]+/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, n);
const heading = (s, pattern) => {
  const parts = s.split(/^#{1,4} +/m);
  const section = parts.find((p) => pattern.test(p.split('\n')[0]));
  return section?.split('\n').slice(1).join('\n') || '';
};
const latest = (p, a) =>
  Math.max(
    0,
    ...[
      p.updatedAt,
      journalDate(p.journal[0]),
      ...a.allT3.map((f) => f.maj),
      ...a.other.map((f) => f.updatedAt),
    ].map((s) => Date.parse(s) || 0),
  );

export async function reviewProjects(task, state, now, signal) {
  const title =
    'Revue du ' + now.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
  const sections = [];
  for (const key of task.targets) {
    signal.throwIfAborted();
    const item = await forProject(key);
    const [p, a] = await Promise.all([readProjectState(key, { journalLimit: 2 }), activity(key)]);
    const at = latest(p, a);
    const days = at ? Math.max(0, Math.floor((+now - at) / 86400000)) : null;
    const situation = heading(p.etat, /où on en est|situation|avancement/i);
    const next = heading(p.etat, /prochain|suite|à faire|reprise immédiate/i);
    const actions = state.tasks
      .filter(
        (t) =>
          t.projectId === key &&
          t.status === 'pending' &&
          !t.private &&
          ['once', 'daily', 'weekly'].includes(t.when) &&
          t.next <= +now + 86400000,
      )
      .sort((a, b) => a.next - b.next);
    const text = [
      '## ' + clip(item.name, 100),
      [
        a.runs + ' en cours',
        a.waiting + ' en attente',
        a.configured && !a.available ? 'T3 indisponible' : '',
        days === null
          ? 'Aucune date connue'
          : days > 0
            ? 'Dernière activité il y a ' + days + ' j'
            : 'Activité récente',
      ]
        .filter(Boolean)
        .join(' · '),
      p.etatVide ? '' : clip(situation || p.etat, 360),
      ...p.journal.map((j) => '• ' + clip(j.title, 16) + ' — ' + clip(j.text, 220)),
      actions.length ? 'À venir · ' + actions.length + ' échéance(s) dans les 24 h.' : '',
      a.waiting ? 'Priorité · vérifier les demandes d’accord.' : '',
      next
        ? 'Prochaine étape · ' + clip(next, 270)
        : !a.runs && !a.waiting
          ? 'À préciser · choisir la prochaine étape de ce projet.'
          : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    sections.push({ text, waiting: a.waiting, days });
  }
  sections.sort((a, b) => b.waiting - a.waiting || (b.days || 0) - (a.days || 0));
  return ['# ' + title, ...sections.map((s) => s.text)].join('\n\n');
}

const token = (key) => createHash('sha256').update(key).digest('hex').slice(0, 24);
export function watchWork(before, a, delay, now) {
  // Une panne de lecture T3 n'est pas une fin de travail.
  if (a.configured && !a.available) return { next: before, notes: [] };
  const active = [
    ...new Set([
      ...a.allT3.filter((f) => f.enCours || f.attend).map((f) => token('t3-' + f.id)),
      ...a.running.map((r) => token('run-' + r.id)),
      ...a.other
        .filter((t) => t.status === 'running' && !a.running.some((r) => r.threadId === t.id))
        .map((t) => token('thread-' + t.id)),
    ]),
  ].sort();
  const waiting = a.waits
    .map((w) => {
      const key = token(w.key);
      const prev = before?.waiting.find((p) => p.key === key);
      const at = w.at || prev?.at || +now;
      return { key, at, kind: w.kind, notified: !!prev?.notified && prev.at === at };
    })
    .sort((a, b) => a.key.localeCompare(b.key));
  const finished = before?.active.filter((key) => !active.includes(key)).length || 0;
  const due = waiting.filter((w) => !w.notified && +now - w.at >= delay * 60000);
  const notes = [];
  if (finished)
    notes.push(
      finished === 1 ? 'Un travail vient de se terminer.' : finished + ' travaux viennent de se terminer.',
    );
  if (due.length) {
    notes.push(
      (due.length === 1 ? 'Une demande attend' : due.length + ' demandes attendent') +
        (due.every((w) => w.kind === 'approval')
          ? ' ton accord'
          : due.every((w) => w.kind === 'input')
            ? ' ta réponse'
            : ' ton intervention') +
        (delay ? ' depuis au moins ' + delay + ' min' : '') +
        '.',
    );
    for (const w of due) w.notified = true;
  }
  return { next: { active, waiting }, notes };
}
export function watchResources(before = {}, read, reserve) {
  const next = { ...before };
  const notes = [];
  for (const [key, name] of [
    ['quota', 'Codex'],
    ['gemini', 'Gemini'],
  ]) {
    const left = remaining(read[key]);
    if (left === null && !read[key]?.exhaustedUntil) continue;
    next[key] = left > reserve;
    if (before[key] === false && next[key])
      notes.push('Le quota ' + name + ' est à nouveau disponible au-dessus de ta réserve.');
  }
  if (typeof read.image === 'boolean') {
    next.image = read.image;
    if (before.image && !read.image) notes.push('Le travail graphique de NEXUS est terminé.');
  }
  return { next, notes };
}
