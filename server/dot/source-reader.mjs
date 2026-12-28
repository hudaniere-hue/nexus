// Exécuté dans un worker borné. Aucun lien, aucune pièce jointe ni URL de calendrier n'est suivi.
import { parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { extensions } from './extensions.mjs';

const options = {
  hour12: false,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
};
function instant(t, tz) {
  const wall = Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second);
  if (t.isDate || !tz || tz === 'floating') return t.toJSDate();
  if (tz === 'UTC' || t.zone?.tzid === tz) return t.toJSDate();
  // Export iCalendar sans composant VTIMEZONE, mais avec identifiant IANA.
  const fmt = new Intl.DateTimeFormat('fr-FR', { ...options, timeZone: tz });
  let result = wall;
  for (let i = 0; i < 3; i++) {
    const p = Object.fromEntries(fmt.formatToParts(new Date(result)).map((x) => [x.type, +x.value]));
    const adjustment = wall - Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
    if (!adjustment) break;
    result += adjustment;
  }
  return new Date(result);
}
function agenda(lib, bytes, start, end) {
  const calendar = new lib.Component(lib.parse(bytes.toString('utf8')));
  if (calendar.name !== 'vcalendar') throw Error('format');
  const items = calendar.getAllSubcomponents('vevent');
  if (items.length > 1000) throw Error('taille');
  const events = [],
    exceptions = items.filter((c) => c.hasProperty('recurrence-id'));
  let left = 12000;
  for (const component of items) {
    if (component.hasProperty('recurrence-id') || component.getFirstPropertyValue('status') === 'CANCELLED')
      continue;
    const event = new lib.Event(component, {
      exceptions: exceptions.filter(
        (c) => c.getFirstPropertyValue('uid') === component.getFirstPropertyValue('uid'),
      ),
    });
    const rule = component.getFirstPropertyValue('rrule');
    if (rule && !['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(rule.freq)) continue;
    const iterator = event.isRecurring() ? event.iterator() : null;
    let current = iterator ? iterator.next() : event.startDate;
    while (current && --left > 0) {
      const occurrence = iterator
        ? event.getOccurrenceDetails(current)
        : { item: event, startDate: current, endDate: event.endDate };
      const at = instant(
        occurrence.startDate,
        occurrence.item.component.getFirstProperty('dtstart')?.getParameter('tzid'),
      );
      if (+at > end) break;
      const finish = occurrence.endDate
        ? instant(
            occurrence.endDate,
            occurrence.item.component.getFirstProperty('dtend')?.getParameter('tzid'),
          )
        : at;
      if (
        (+at >= start || +finish > start) &&
        +at < end &&
        occurrence.item.component.getFirstPropertyValue('status') !== 'CANCELLED'
      )
        events.push({
          title: occurrence.item.summary,
          at: at.toISOString(),
          allDay: !!occurrence.startDate.isDate,
        });
      current = iterator?.next();
    }
    if (left <= 0) throw Error('récurrences');
  }
  return events;
}
function mail(lib, bytes) {
  const source = bytes
    .toString('utf8')
    .split(/\r?\n\r?\n/, 1)[0]
    .replace(/\r?\n[ \t]+/g, ' ');
  const header = (name) => source.match(new RegExp('^' + name + ':[ \\t]*(.*)$', 'im'))?.[1]?.trim() || '';
  const sender = lib.addressParser(header('from'))?.[0];
  const time = Date.parse(header('date'));
  if (!Number.isFinite(time)) throw Error('date');
  return [
    {
      title: lib.decodeWords(header('subject')),
      from: sender?.name || sender?.address || '',
      at: new Date(time).toISOString(),
    },
  ];
}
export async function collect({ dataDir, extDir, kind, now }) {
  const local = path.resolve(dataDir, '.local'),
    directory = path.join(local, 'dot-sources', kind);
  if (!['agenda', 'courrier'].includes(kind)) throw Error('source');
  const calendar = kind === 'agenda',
    suffix = calendar ? '.ics' : '.eml';
  const lib = extensions(extDir || dataDir).load(calendar ? 'ical.js' : 'postal-mime');
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 8);
  const files = [],
    result = [];
  let ignored = 0,
    bytesLeft = 12 * 1024 * 1024;
  if ((await fs.realpath(directory)) !== path.join(await fs.realpath(local), 'dot-sources', kind))
    throw Error('lien');
  const source = await fs.opendir(directory);
  for await (const entry of source) {
    if (files.length === 500) {
      ignored++;
      break;
    }
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(suffix)) continue;
    const file = path.join(directory, entry.name);
    const meta = await fs.lstat(file);
    if (
      !meta.isFile() ||
      meta.isSymbolicLink() ||
      meta.nlink !== 1 ||
      meta.size > (calendar ? 2 * 1024 * 1024 : 50 * 1024 * 1024)
    ) {
      ignored++;
      continue;
    }
    files.push({ file, meta });
  }
  for (const { file, meta } of files.sort((a, b) => b.meta.mtimeMs - a.meta.mtimeMs)) {
    let h;
    try {
      if ((await fs.realpath(file)) !== path.join(await fs.realpath(directory), path.basename(file)))
        throw Error('lien');
      h = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      const stat = await h.stat();
      if (stat.ino !== meta.ino || (meta.dev && stat.dev !== meta.dev) || !stat.isFile() || stat.size !== meta.size)
        throw Error('fichier modifié');
      const size = calendar ? stat.size : Math.min(65536, stat.size);
      bytesLeft -= size;
      if (bytesLeft < 0) {
        ignored++;
        break;
      }
      const data = Buffer.alloc(size);
      const read = await h.read(data, 0, size, 0);
      if (read.bytesRead !== size) throw Error('lecture');
      const rows = calendar ? agenda(lib, data, +start, +end) : mail(lib, data);
      result.push(...rows);
      if (result.length >= 2500) {
        ignored++;
        break;
      }
    } catch {
      ignored++;
    } finally {
      await h?.close();
    }
  }
  return { items: result, ignored };
}
if (parentPort && workerData?.dotSources === true)
  collect(workerData)
    .then((data) => parentPort.postMessage(data))
    .catch(() => parentPort.postMessage(null));
