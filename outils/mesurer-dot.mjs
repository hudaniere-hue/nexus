// Boucle de mesure hors ligne, sans compte ni micro. Effectue la même conversion que le navigateur.
import { voiceEngine } from '../server/dot/voice.mjs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
const data = resolve(process.argv[2] || process.env.NEXUS_DATA_DIR || 'data');
const voice = voiceEngine(data, resolve(process.argv[3] || data));
const test = async (params) => {
  const start = performance.now(),
    value = await voice.request(params);
  return { ...value, ms: Math.round(performance.now() - start) };
};
function pcm(wav) {
  const bytes = Buffer.from(wav, 'base64'),
    hz = bytes.readUInt32LE(24);
  let phase = 0,
    sum = 0,
    n = 0;
  const samples = [];
  for (let i = bytes.indexOf('data') + 8; i + 1 < bytes.length; i += 2) {
    phase += 16000;
    sum += bytes.readInt16LE(i);
    n++;
    if (phase >= hz) {
      samples.push(Math.round(sum / n));
      phase -= hz;
      sum = n = 0;
    }
  }
  while (samples.at(-1) === 0 && samples.length) samples.pop();
  return Buffer.from(Int16Array.from(samples).buffer);
}
try {
  assert(voice.ready(), 'Installer les voix avant cet essai.');
  console.log('Ouverture', (await test({ op: 'warm', voice: 'siwis', fast: true })).ms, 'ms');
  const examples = [
    ['Bonjour, comment tu t’appelles ?', /comment tu/iu],
    ['Je préfère des réponses courtes en français.', /r[ée]ponses? courtes?/iu],
    ['Rappelle-moi à dix-huit heures de vérifier le dossier.', /dossier/iu],
  ];
  const list = [];
  for (const [text, match] of examples) {
    const { wav } = await test({ op: 'speak', voice: 'siwis', text });
    const bytes = pcm(wav);
    for (const fast of [false, true]) {
      const pause = fast ? 200 : 680;
      const r = await test({
        op: 'listen',
        pcm: Buffer.concat([bytes, Buffer.alloc(32 * pause)]).toString('base64'),
        fast,
      });
      const out = await test({ op: 'speak', voice: 'siwis', text: 'D’accord. Le bilan est prêt.' });
      const local = Math.max(fast ? 560 : 680, pause + r.ms) + out.ms;
      console.log(
        JSON.stringify({
          fast,
          engine: r.engine,
          checked: !!r.checked,
          asr: r.ms,
          tts: out.ms,
          local,
          text: r.text,
        }),
      );
      list.push({ fast, local });
      assert.match(r.text, match);
    }
  }
  const median = (fast) =>
    list
      .filter((x) => x.fast === fast)
      .map((x) => x.local)
      .sort((a, b) => a - b)[1];
  console.log(
    'Médianes locales estimées, hors modèle de dialogue et réseau',
    median(false),
    median(true),
    'ms',
  );
} finally {
  voice.close();
}
