// Essais reproductibles des extensions facultatives. Seulement des documents et des phrases fictives.
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { miniLm } from '../server/dot/search.mjs';
import { collect } from '../server/dot/source-reader.mjs';
import { sources } from '../server/dot/sources.mjs';
import { extensions } from '../server/dot/extensions.mjs';

const dataDir = path.resolve(process.argv[2] || process.env.NEXUS_DATA_DIR || 'data');
const model = miniLm(dataDir, process.argv[3] || dataDir);
assert(model.ready(), 'Installe le modèle MiniLM et prépare les voix.');
const items = [
  'Le vélo rouge a besoin de freins neufs.',
  'Nous irons dîner au restaurant vendredi prochain.',
  'J’ai réservé deux billets pour le train de Lyon.',
  'J’aime recevoir mes courriels sous forme de liste courte.',
];
for (const [q, expected] of [
  ['Où va-t-on manger en fin de semaine ?', 1],
  ['La bicyclette est-elle bien entretenue ?', 0],
  ['Quel moyen de transport pour notre déplacement ferroviaire ?', 2],
]) {
  const begin = performance.now(),
    scores = await model.rank(q, items, AbortSignal.timeout(20000));
  assert(scores[expected] > 0.31);
  assert.equal(scores.indexOf(Math.max(...scores)), expected);
  console.log('MiniLM ·', q, '·', Math.round(performance.now() - begin) + ' ms');
}
const root = await mkdtemp(path.join(tmpdir(), 'dot-qa-local-'));
try {
  const folder = path.join(root, '.local', 'dot-sources');
  await mkdir(path.join(folder, 'agenda'), { recursive: true });
  await mkdir(path.join(folder, 'courrier'));
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:essai@invalid',
    'SUMMARY:Réunion de démonstration',
    'DTSTART;TZID=Europe/Paris:20261214T100000',
    'DTEND;TZID=Europe/Paris:20261214T110000',
    'RRULE:FREQ=DAILY;COUNT=4',
    'EXDATE;TZID=Europe/Paris:20261215T100000',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
  await writeFile(path.join(folder, 'agenda', 'exemple.ics'), ics);
  await writeFile(path.join(folder, 'agenda', 'lu.ics'), 'fichier invalide');
  await writeFile(
    path.join(folder, 'courrier', 'exemple.eml'),
    [
      'From: Camille <camille@example.invalid>',
      'Subject: =?utf-8?B?UsOpdW5pb24=?=',
      'Date: Mon, 14 Dec 2026 10:00:00 +0100',
      '',
      'SECRET_TEST_EXCLU',
    ].join('\r\n'),
  );
  const read = (kind) =>
    collect({ kind, dataDir: root, extDir: dataDir, now: +new Date(2026, 11, 14, 9, 30) });
  const events = await read('agenda');
  assert.equal(events.items.length, 3);
  assert.equal(events.ignored, 1);
  assert.equal(events.items[0].at, '2026-12-14T09:00:00.000Z');
  assert.equal(events.items[1].at, '2026-12-16T09:00:00.000Z');
  const letters = await read('courrier');
  assert.equal(letters.items.length, 1);
  assert.equal(letters.items[0].title, 'Réunion');
  assert.equal(letters.items[0].from, 'Camille');
  assert.doesNotMatch(JSON.stringify(letters), /SECRET_TEST_EXCLU/);
  console.log('iCalendar · récurrence, exception et date locale. EML · objet décodé sans le corps.');
} finally {
  if (path.dirname(root) === path.resolve(tmpdir()) && path.basename(root).startsWith('dot-qa-local-'))
    await rm(root, { recursive: true, maxRetries: 3, force: true });
}

// Signature d’une requête pour un périphérique inventé. Aucune connexion au service de notifications.
const { createECDH, randomBytes } = await import('node:crypto');
const { subscription } = await import('../server/dot/push.mjs');
const webpush = extensions(dataDir).load('web-push');
const key = createECDH('prime256v1');
key.generateKeys();
const synthetic = subscription({
  endpoint: 'https://web.push.apple.com/abonnement-fictif-uniquement',
  keys: { auth: randomBytes(16).toString('base64url'), p256dh: key.getPublicKey('base64url') },
});
const req = webpush.generateRequestDetails(synthetic, '{"type":"dot"}', {
  TTL: 600,
  urgency: 'normal',
  contentEncoding: 'aes128gcm',
  vapidDetails: { ...webpush.generateVAPIDKeys(), subject: 'mailto:test@example.invalid' },
});
assert(req.body.length > 100);
assert(!req.body.includes('{"type":"dot"}'));
assert.match(JSON.stringify(req.headers), /vapid t=/i);
console.log('Web Push · chiffrement et signature VAPID vérifiés sans envoi.');
