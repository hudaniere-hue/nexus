import { parentPort, workerData } from 'node:worker_threads';
import ICAL from 'ical.js';
import { decodeWords, addressParser } from 'postal-mime';
import { hash, iso, trim, frDate } from '../core.mjs';

function headerOnly(raw) {
  const head = raw
    .slice(0, 65536)
    .split(/\r?\n\r?\n/, 1)[0]
    .replace(/\r?\n[ \t]+/g, ' ');
  const get = (key) => head.match(new RegExp('^' + key + ':[ \\t]*(.*)$', 'im'))?.[1]?.trim() || '';
  const date = Date.parse(get('Date'));
  if (!Number.isFinite(date) || !get('Subject')) throw Error();
  const from = addressParser(get('From'))?.[0];
  const title = trim(decodeWords(get('Subject')), 180);
  const label = trim(from?.name || from?.address || 'Expéditeur inconnu', 110);
  return {
    id: 'm-' + hash([date, title, label]),
    kind: 'mail',
    title,
    origin: 'En-tête importé',
    at: iso(date),
    text: 'De ' + label + ' · ' + title,
    localOnly: true,
  };
}

// Cas des exports avec identifiant IANA mais sans définition VTIMEZONE.
function instant(t, comp, prop) {
  const zone =
    comp.getFirstProperty(prop)?.getParameter('tzid') || comp.getFirstProperty('dtstart')?.getParameter('tzid');
  if (t.isDate || !zone || t.zone?.tzid === zone || t.zone?.tzid === 'UTC') return +t.toJSDate();
  const z = new Intl.DateTimeFormat('fr-FR', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const utc = Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second);
  let result = utc;
  for (let i = 0; i < 3; i++) {
    const p = Object.fromEntries(z.formatToParts(result).map((x) => [x.type, +x.value]));
    const drift = utc - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    if (!drift) return result;
    result += drift;
  }
  throw Error('Heure locale invalide');
}
// ical.js normalise certaines dates impossibles vers le mois suivant.
// Vérifier la représentation jCal avant la conversion en objet Date.
function validDates(component) {
  return component.jCal[1].every(([name, , kind, ...values]) => {
    if (!['dtstart', 'dtend', 'recurrence-id', 'exdate', 'rdate'].includes(name)) return true;
    if (!['date-time', 'date'].includes(kind)) return false;
    return values.every((value) => {
      const v = String(value).replace(/Z$/, '');
      if (!/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d)?$/.test(v)) return false;
      const date = new Date(v + (kind === 'date' ? 'T00:00:00Z' : 'Z'));
      return Number.isFinite(+date) && date.toISOString().slice(0, v.length) === v;
    });
  });
}
function calendar(raw, now, add, skip) {
  const c = new ICAL.Component(ICAL.parse(raw));
  if (c.name !== 'vcalendar') throw Error();
  const all = c.getAllSubcomponents('vevent');
  if (all.length > 1200) throw Error();
  const exceptions = all.filter((x) => x.hasProperty('recurrence-id'));
  const horizon = now + 35 * 86400000;
  let left = 12000;
  for (const comp of all) {
    if (comp.hasProperty('recurrence-id') || comp.getFirstPropertyValue('status') === 'CANCELLED') continue;
    try {
      const rule = comp.getFirstPropertyValue('rrule');
      if (rule && !['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(rule.freq)) {
        skip();
        continue;
      }
      const related = exceptions.filter(
        (x) => x.getFirstPropertyValue('uid') === comp.getFirstPropertyValue('uid'),
      );
      if (!comp.hasProperty('dtstart') || !validDates(comp) || !related.every(validDates)) {
        skip();
        continue;
      }
      const event = new ICAL.Event(comp, { exceptions: related });
      const iterator = event.isRecurring() ? event.iterator() : null;
      for (let t = iterator ? iterator.next() : event.startDate; t; t = iterator?.next()) {
        if (--left < 0) {
          skip();
          return;
        }
        const row = iterator
          ? event.getOccurrenceDetails(t)
          : { item: event, startDate: t, endDate: event.endDate };
        const actual = row.item.component;
        if (actual.getFirstPropertyValue('status') === 'CANCELLED') continue;
        const start = instant(row.startDate, actual, 'dtstart');
        if (start >= horizon) break;
        const end = row.endDate ? instant(row.endDate, actual, 'dtend') : start;
        if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
          skip();
          break;
        }
        if (end <= now) continue;
        const title = trim(row.item.summary || 'Sans titre', 180);
        const description = row.startDate.isDate
          ? 'Journée entière · ' + new Date(start).toLocaleDateString('fr-FR')
          : frDate(start) + ' → ' + frDate(end);
        add({
          kind: 'event',
          id: 'a-' + hash([event.uid, start, title]),
          title,
          origin: 'Calendrier importé',
          at: iso(start),
          end: iso(end),
          allDay: !!row.startDate.isDate,
          text: title + ' · ' + description,
          localOnly: true,
        });
      }
    } catch {
      skip();
    }
  }
}
const { files, kind, now } = workerData;
const rows = new Map();
let ignored = 0;
const skip = () => ignored++;
const add = (item) => (rows.size < 500 ? rows.set(item.id, item) : skip());
for (const file of files) {
  try {
    if (kind === 'courrier') add(headerOnly(file));
    else calendar(file, now, add, skip);
  } catch {
    skip();
  }
}
parentPort.postMessage({ at: iso(now), items: [...rows.values()], ignored });
