import { check, clean, frDate, iso, norm, timeOf, trim, uid } from './core.mjs';
import { verdict, labels, sameAgent } from './judgment.mjs';

const french = [
  'zero',
  'une',
  'deux',
  'trois',
  'quatre',
  'cinq',
  'six',
  'sept',
  'huit',
  'neuf',
  'dix',
  'onze',
  'douze',
  'treize',
  'quatorze',
  'quinze',
  'seize',
  'dix sept',
  'dix huit',
  'dix neuf',
  'vingt',
  'vingt et une',
  'vingt deux',
  'vingt trois',
];
const weekday = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
function number(s) {
  const value = norm(s);
  if (value === 'un') return 1;
  if (value === 'midi') return 12;
  if (value === 'minuit') return 0;
  if (value === 'vingt et un') return 21;
  if (/^\d{1,4}$/.test(value)) return Number(value);
  for (const [name, n] of [
    ['vingt', 20],
    ['trente', 30],
    ['quarante', 40],
    ['cinquante', 50],
  ]) {
    if (value === name) return n;
    if (value.startsWith(name + ' ')) {
      const ones = value.slice(name.length + 1).replace(/^et /, '');
      const digit = ones === 'un' ? 1 : french.indexOf(ones);
      if (digit > 0 && digit <= 9) return n + digit;
    }
  }
  return french.indexOf(value);
}
function wallTime(value) {
  const numeric = value.match(/^(\d{1,2})(?:\s+(\d{2}))?$/);
  let hour,
    minute = 0;
  if (numeric) {
    hour = Number(numeric[1]);
    minute = Number(numeric[2] || 0);
  } else {
    const split = value.match(/^(.+?)\s*(?:h(?:eures?)?(?=\s|$|\d))\s*(.*)$/);
    const noon = value.match(/^(midi|minuit)\s*(.*)$/);
    if (!split && !noon) {
      const simple = number(value);
      return simple >= 0 && simple <= 23 ? { hour: simple, minute: 0 } : null;
    }
    const [, h, m] = split || noon;
    hour = number(h);
    if (m) {
      if (/^et demi(?:e)?$/.test(m)) minute = 30;
      else if (m === 'et quart') minute = 15;
      else if (m === 'moins le quart' && hour > 0) {
        hour--;
        minute = 45;
      } else minute = number(m.replace(/ minutes?$/, ''));
    }
  }
  return hour >= 0 && hour <= 23 && minute >= 0 && minute < 60 ? { hour, minute } : null;
}
export function localDeadline(when, now) {
  // Conserver la séparation entre heures et minutes. « 18 » vaut 18 h,
  // « 1:8 » n'est jamais interprété comme 18 h.
  const text = clean(when);
  if (/:\s*(?:\d(?!\d)|\d{3}|$)/.test(text)) return null;
  const q = norm(text);
  if (q.startsWith('dans ')) {
    const delay = q.slice(5);
    if (/^(?:une |1 )?demi heure$/.test(delay)) return now + 1800000;
    if (/^(?:un |1 )?quart d heure$/.test(delay)) return now + 900000;
    const hm = delay.match(/^(.+?)\s*h(?:eures?)?(?=\s|$|\d)\s*(.+?)?(?: minutes?)?$/);
    if (hm) {
      const h = number(hm[1]),
        m = hm[2] ? (/^et demi(?:e)?$/.test(hm[2]) ? 30 : number(hm[2])) : 0;
      if (h >= 0 && m >= 0 && m < 60 && h * 60 + m > 0) return now + (h * 60 + m) * 60000;
    }
    const dur = delay.match(/^(.+?)\s*(minutes?|min|jours?)$/);
    if (!dur) return null;
    const amount = number(dur[1]);
    if (amount < 1) return null;
    if (!dur[2].startsWith('jour')) return now + amount * 60000;
    const d = new Date(now);
    d.setDate(d.getDate() + amount);
    return +d;
  }
  const time = q.match(
    /^(?:(aujourd hui|demain|apres demain|ce soir|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche) )?(?:(matin|soir|apres midi) )?(?:a |vers )?(.+)$/,
  );
  if (!time) return null;
  const clock = wallTime(time[3]);
  if (!clock) return null;
  let { hour, minute } = clock;
  if ((time[1] === 'ce soir' || time[2] === 'soir' || time[2] === 'apres midi') && hour > 0 && hour <= 11)
    hour += 12;
  if (time[2] === 'matin' && hour > 12) return null;
  const d = new Date(now);
  const target = weekday.indexOf(time[1]);
  const offset =
    target >= 0 ? (target - d.getDay() + 7) % 7 : time[1] === 'demain' ? 1 : time[1] === 'apres demain' ? 2 : 0;
  d.setDate(d.getDate() + offset);
  d.setHours(hour, minute, 0, 0);
  if (d.getHours() !== hour || d.getMinutes() !== minute) return null;
  if (target >= 0 && +d <= now) d.setDate(d.getDate() + 7);
  // Une heure murale répétée lors du changement de fuseau est ambiguë.
  for (const delta of [30, 60, 120]) {
    const later = new Date(+d + delta * 60000);
    if (later.getHours() === hour && later.getMinutes() === minute) return null;
  }
  return +d;
}
export function validDeadline(due, now) {
  check(
    Number.isFinite(due) && due > now && due <= now + 366 * 86400000,
    'Choisis une échéance future dans les douze mois.',
  );
  return iso(due);
}
export function command(text, now) {
  const raw = clean(text)
    .replace(/[.?!…]+$/u, '')
    .trim();
  const q = norm(raw);
  if (
    /^(?:je vais (?:au boulot|au travail|travailler)|je pars (?:au travail|au boulot))(?: (?:previens moi|dis moi) si tu as besoin de moi)?$/.test(
      q,
    )
  )
    return { type: 'leave' };
  if (/^(?:montre|liste|quels sont|affiche|rappelle moi) (?:mes |les )?(?:engagements|rappels|suivis)$/.test(q))
    return { type: 'tasks' };
  if (
    /^(?:rappelle moi|peux tu me rappeler|tu peux me rappeler) (?:ce que|ce qui|pourquoi|comment|ou |qui |quand |combien |quel|le bilan|mes souvenirs|tes souvenirs)/.test(
      q,
    )
  )
    return null;
  const reminder = raw.match(
    /^(?:(?:peux[- ]tu|tu peux) (?:me )?rappeler|rappelle[- ]moi|pense à me rappeler|mets (?:un |une )?rappel)\s+(?:(?:de\s+)|d[’'])?(.+)$/iu,
  );
  if (reminder) {
    const parts = reminder[1];
    // Éviter de couper le titre à « à » dans « répondre à Léa demain à 8h ».
    const options = [
      ...parts.matchAll(
        /\s+(?=dans\s|aujourd[’']hui\s|(?:après[- ]?)?demain\s|ce soir\s|(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|à|vers)\s)/giu,
      ),
    ];
    for (const option of options) {
      const suffix = parts.slice(option.index).trim();
      const due = localDeadline(suffix, now);
      if (!due) {
        if (
          /^(?:aujourd|(?:après[- ]?)?demain|ce soir|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\b/iu.test(
            suffix,
          )
        )
          break;
        continue;
      }
      if (due <= now || due > now + 366 * 86400000) break;
      return { type: 'reminder', title: trim(parts.slice(0, option.index), 200), due: iso(due) };
    }
    return { type: 'clarify' };
  }
  const watch = q.match(
    /^(?:tu me dis|dis moi|previens moi|alerte moi|tu peux me (?:dire|prevenir)|tiens moi au courant) (?:quand|lorsque|des que) (.+?) (?:a fini|aura fini|finit|termine|a termine|aura termine|est termine|aura termine son travail)(?: sur (.+))?$/,
  );
  if (watch) return { type: 'watch', target: watch[1], project: watch[2] || '' };
  return null;
}
export function addReminder(d, title, due, now, scope = []) {
  const text = trim(title, 200),
    at = validDeadline(Date.parse(due), now);
  check(text, 'Précise le rappel.');
  check(
    !d.tasks.some((t) => t.type === 'reminder' && t.title === text && t.due === at),
    'Rappel déjà présent.',
    409,
  );
  check(d.tasks.length < 150, 'Limite de suivis atteinte.');
  const task = { type: 'reminder', id: uid(), title: text, due: at, created: iso(now), scope };
  d.tasks.unshift(task);
  return (
    'Rappel enregistré pour le ' +
    frDate(at) +
    ' sur ce PC. Je le signale dans Dot à l’échéance ou à la prochaine ouverture.'
  );
}
export function addWatch(d, target, items, now) {
  const q = norm(target);
  const rows = items.filter(
    (x) =>
      x.kind === 'session' &&
      ['running', 'queued'].includes(x.status) &&
      (['le fil', 'le travail', 'le tour', 'la session'].includes(q) ||
        sameAgent(x, q) ||
        norm(x.title).includes(q)),
  );
  check(
    rows.length === 1,
    rows.length
      ? 'Plusieurs tours correspondent. Sélectionne un seul projet ou indique le titre exact.'
      : 'Je ne vois aucun tour en cours correspondant dans tes sources. Vérifie la lecture des sessions.',
  );
  const x = rows[0];
  check(!d.tasks.some((t) => t.target === x.id), 'Ce fil est déjà suivi.', 409);
  check(d.tasks.length < 150, 'Limite de suivis atteinte.');
  const t = {
    type: 'watch',
    id: uid(),
    scope: [x.key],
    created: iso(now),
    target: x.id,
    title: (x.runKey ? 'Fin du tour de ' : 'Suivi du fil de ') + (x.agent || 'l’agent') + ' · ' + x.project,
    version: x.version,
    agent: x.agent,
    runKey: x.runKey || '',
  };
  d.tasks.unshift(t);
  return (
    'Je surveille « ' +
    trim(x.title, 110) +
    ' » dans ' +
    x.project +
    '. ' +
    (t.runKey
      ? 'J’ai identifié le tour en cours.'
      : 'Seul le fil est identifiable. Un autre tour peut démarrer entre deux relevés.') +
    ' Je vérifierai son statut toutes les deux minutes tant que Dot est ouvert, même si la veille générale est coupée. Aucun appel de modèle ni relance de l’agent.'
  );
}
// Conserver la date et le statut observés tant que le suivi n'est pas
// acquitté. Aucun titre de session, identifiant brut ou extrait en base.
export function watchResult(task, items) {
  if (task.observed) return task.observed;
  const x = items.find((r) => r.id === task.target && r.key === task.scope[0] && r.agent === task.agent);
  if (!x || x.version === task.version || timeOf(x.at) < timeOf(task.created)) return null;
  if (task.runKey) {
    if (!x.runKey) return null;
    if (task.runKey !== x.runKey) return { status: 'changed', at: x.at };
  }
  if (!['done', 'error', 'stopped'].includes(x.status)) return null;
  return { at: x.at, status: x.status, version: x.version };
}
export function taskSignals(tasks, items, now) {
  const events = [];
  for (const t of tasks) {
    const base = {
      id: 'task-' + t.id,
      task: t.id,
      scope: t.scope,
      key: t.scope[0] || '',
      project: 'Engagement',
      title: t.title,
      priority: 99,
      evidence: [],
    };
    if (t.type === 'reminder' && timeOf(t.due) <= now) {
      events.push({
        ...base,
        kind: 'due',
        at: t.due,
        reason: 'Prévu le ' + frDate(t.due),
        next: 'Termine ce rappel ou reporte-le.',
      });
    } else if (t.type === 'watch') {
      const result = watchResult(t, items);
      if (!result) continue;
      if (result.status === 'changed') {
        events.push({
          ...base,
          kind: 'watch',
          at: result.at,
          title: 'Le fil de ' + (t.agent || 'l’agent') + ' a changé de tour',
          reason: 'Un autre tour est visible. Je n’ai pas observé la fin du tour demandé.',
          next: 'Retrouve le résultat dans le fil avant de conclure.',
        });
        continue;
      }
      const x = items.find(
        (r) =>
          r.id === t.target &&
          r.key === t.scope[0] &&
          r.version === result.version &&
          (!t.runKey || t.runKey === r.runKey),
      );
      const v = x ? verdict(x) : result.status;
      const next =
        v === 'danger' || v === 'error'
          ? 'Un problème est signalé. Vérifie le résultat avant de poursuivre.'
          : v === 'success'
            ? 'Les vérifications annoncées sont positives. Contrôle le livrable.'
            : 'La fin du tour ne suffit pas à valider le travail.';
      const note = t.runKey ? '' : 'Statut du fil, tour précis non vérifiable. ';
      const detail = x
        ? trim(x.text || x.title, 230)
        : 'Statut relevé le ' + frDate(result.at) + '. Consulte le fil pour retrouver la réponse.';
      events.push({
        ...base,
        project: x?.project || 'Suivi',
        kind: 'watch',
        at: result.at,
        problem: v === 'danger' || v === 'error',
        reason: note + labels[result.status] + ' · ' + detail,
        next,
        evidence: x ? [x.id] : [],
      });
    }
  }
  return events;
}
