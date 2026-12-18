// Essai optionnel en isolation. Les IA et le micro sont simulés par défaut. Pour la voix CPU, une phrase synthétique remplace le micro.
// Lancer avec DOT_PLAYWRIGHT (fichier index.mjs de playwright-core), DOT_EDGE et, si souhaité, DOT_VOICE_DATA.
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const { chromium } = await import(
  process.env.DOT_PLAYWRIGHT ? pathToFileURL(path.resolve(process.env.DOT_PLAYWRIGHT)) : 'playwright-core'
);
const root = await mkdtemp(path.join(tmpdir(), 'nexus-dot-essai-'));
const dataDir = path.join(root, 'data');
Object.assign(process.env, {
  NEXUS_DATA_DIR: dataDir,
  NEXUS_NO_QUOTA: '1',
  NEXUS_NO_MAJ_CHECK: '1',
  NEXUS_NO_DRIVE_WATCH: '1',
  T3CODE_HOME: path.join(root, 't3'),
  NEXUS_T3_CLI: '',
  NEXUS_T3_SERVER_URL: 'http://127.0.0.1:1',
  NEXUS_T3_URL: 'http://127.0.0.1:1',
});
const { setProbeToolForTests } = await import('../server/config.mjs');
setProbeToolForTests(async () => ({ available: false, version: '' }));
const { createNexusServer } = await import('../server/index.mjs');
const { saveProjects } = await import('../server/store.mjs');
const { voiceEngine } = await import('../server/dot/voice.mjs');
const { cpuChat, cpuStatus } = await import('../server/dot/cpu.mjs');
const real = !!process.env.DOT_VOICE_DATA;
const extensionsRoot = process.env.DOT_EXTENSION_DATA;
const { miniLm } = await import('../server/dot/search.mjs');
const { extensions } = await import('../server/dot/extensions.mjs');
const { files } = await import('../server/dot/sources.mjs');
const cpu = real && process.env.DOT_CPU_DATA ? path.resolve(process.env.DOT_CPU_DATA) : '';
const voice = real
  ? voiceEngine(path.resolve(process.env.DOT_VOICE_DATA), extensionsRoot || process.env.DOT_VOICE_DATA)
  : { ready: () => true, request: async () => ({ text: '' }), close() {} };
const asked = [];
const spoken = [];
let responseDone = false;
const tracedVoice = {
  ...voice,
  request: async (job) => {
    if (job.op === 'speak') spoken.push({ text: job.text, responseDone });
    return voice.request(job);
  },
};
const errors = [];
const snapshots = process.env.DOT_SNAPSHOTS;
let browser, server, page;
let game = true,
  available = 93,
  timeOffset = -3 * 3600000;
const providers = {
  ...(extensionsRoot
    ? {
        extensions: extensions(extensionsRoot),
        ...(real ? { semantic: miniLm(extensionsRoot, process.env.DOT_VOICE_DATA) } : {}),
        sources: { files: (params) => files({ ...params, extDir: extensionsRoot }) },
      }
    : {}),
  resources: {
    read: async () => ({
      ...(cpu ? cpuStatus(cpu) : {}),
      game,
      free: 8.8,
      block: game ? 'Jeu ou appli 3D détecté' : '',
      localReady: true,
      ollama: true,
      models: [{ name: 'qwen3.5:9b' }, { name: 'gemma4:12b' }],
      quota: {
        weekly: { remainingPct: available },
        fiveHour: { remainingPct: Math.min(100, available + 4) },
      },
      gemini: { fiveHour: { remainingPct: Math.max(1, available - 8) } },
    }),
    gpu: async () => ({ game: false }),
  },
  catalog: async () => [{ name: 'gpt-6-luna' }, { name: 'gpt-6.2-sol' }],
  answer: async ({ provider, model, messages, delta, signal, short }) => {
    asked.push({ model, text: messages.at(-1).content });
    if (cpu && provider === 'cpu') {
      const start = performance.now();
      const result = await cpuChat({ dataDir: cpu, messages, delta, signal, short });
      console.log(
        'Réponse réelle sur CPU',
        Math.round(performance.now() - start),
        'ms',
        result.text.slice(0, 90),
      );
      return result;
    }
    if (short && real) {
      delta('La réunion est prévue à huit heures. Tu');
      await delay(1650, null, { signal });
      delta(' peux venir un peu avant.');
      responseDone = true;
      return { text: 'La réunion est prévue à huit heures. Tu peux venir un peu avant.', tokens: 75 };
    }
    const text = 'Bonjour, la prochaine réunion est prévue à huit heures.';
    delta(text.slice(0, 12));
    await delay(100, null, { signal });
    delta(text.slice(12));
    return { text, tokens: 67 };
  },
};
const screen = async (name) => {
  if (snapshots) await page.screenshot({ path: path.join(snapshots, name + '.png') });
  const metrics = await page.evaluate(() => {
    const box = document.querySelector('#dot-workspace');
    return [
      window.innerWidth,
      document.documentElement.scrollWidth,
      box.offsetWidth,
      box.scrollWidth,
      box.offsetHeight,
      box.scrollHeight,
    ];
  });
  console.log(name, metrics.join(' / '));
  for (let i = 0; i < 6; i += 2) assert.ok(metrics[i] + 2 >= metrics[i + 1], name + ' dépasse la fenêtre');
};
try {
  assert.ok(voice.ready(), 'Voix CPU demandée mais introuvable');
  await mkdir(dataDir, { recursive: true });
  await writeFile(
    path.join(dataDir, 'settings.json'),
    JSON.stringify({ t3: { actif: false }, soundEnabled: false }),
  );
  server = await createNexusServer({
    dotOptions: { voice: tracedVoice, providers, now: () => new Date(Date.now() + timeOffset) },
  });
  await saveProjects([
    {
      id: 'demo',
      path: root,
      name: 'Mon projet de démonstration',
      nodeId: 'local',
      context: { rules: 'Règle de démonstration' },
    },
  ]);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const args = [
    '--no-first-run',
    '--disable-gpu',
    '--mute-audio',
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--disable-background-networking',
  ];
  if (real) {
    const { wav } = await voice.request({
      op: 'speak',
      text: cpu
        ? 'Bonjour, comment tu t’appelles ?'
        : 'Bonjour, je suis ton assistant. Le bilan de tes projets est prêt pour ce soir.',
      voice: 'siwis',
    });
    const bytes = Buffer.from(wav, 'base64'),
      hz = bytes.readUInt32LE(24);
    const padded = Buffer.concat([
      bytes.subarray(0, 44),
      Buffer.alloc(4 * hz),
      bytes.subarray(44),
      Buffer.alloc(20 * hz),
    ]);
    padded.writeUInt32LE(padded.length - 8, 4);
    padded.writeUInt32LE(padded.length - 44, 40);
    const mic = path.join(root, 'micro.wav');
    await writeFile(mic, padded);
    await voice.request({ op: 'warm', fast: true });
    args.push('--use-file-for-fake-audio-capture=' + mic + '%noloop');
  }
  browser = await chromium.launch({
    executablePath: process.env.DOT_EDGE || undefined,
    headless: true,
    args,
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'fr-FR' });
  page.setDefaultTimeout(7500);
  page.on('pageerror', (err) => {
    errors.push(err.message);
    console.error(err.stack?.slice(0, 450));
  });
  page.on('response', async (r) => {
    if (r.status() >= 400 && r.url().includes('/api/dot/')) {
      const problem = r.status() + ' ' + r.url().slice(base.length) + ' ' + (await r.text()).slice(0, 160);
      errors.push(problem);
      console.error(problem);
    }
  });
  await page.route('**/*', (route) =>
    route
      .request()
      .url()
      .startsWith(base + '/')
      ? route.continue()
      : route.abort(),
  );
  await page.goto(base + '/#/dot', { waitUntil: 'domcontentloaded' });
  const dotManifest = page.locator('head link[rel="manifest"][href="/dot-manifest.json"]');
  await dotManifest.waitFor({ state: 'attached' });
  assert.equal((await (await fetch(base + '/dot-manifest.json')).json()).start_url, '/#/dot');
  const el = (css) => page.locator('#dot-workspace ' + css);
  const cmd = (k) =>
    el('[data-cmd="' + k + '"]')
      .first()
      .click();
  const form = (k) => el('[data-form="' + k + '"]');
  const save = (k) => form(k).locator('button[type="submit"]').first().click();
  const send = async (text) => {
    await form('chat').locator('textarea').fill(text);
    await save('chat');
  };
  await el('[data-route]').filter({ hasText: /Luna/i }).waitFor();
  await screen('bureau');
  await page
    .locator('[data-theme-set="sombre"]')
    .first()
    .evaluate((b) => b.click());
  await screen('nuit');
  await page
    .locator('[data-theme-set="clair"]')
    .first()
    .evaluate((b) => b.click());
  await cmd('turn');
  await form('turn').locator('[name="mode"]').selectOption('power');
  await form('turn').evaluate((f) => f.requestSubmit());
  await send('Bonjour Dot');
  await el('[data-turn]').filter({ hasText: 'prochaine réunion' }).first().waitFor();
  assert.equal(asked[0].model, 'gpt-6.2-sol');
  await el('.dn-send').waitFor();
  await send('Merci');
  await el('[data-turn]').filter({ hasText: 'prochaine réunion' }).nth(1).waitFor();
  assert.equal(asked[1].model, 'gpt-6-luna');
  await screen('reponse');
  await send('Rappelle-moi demain à huit heures de relire la synthèse.');
  await el('.dn-proposal').filter({ hasText: 'relire la synthèse' }).waitFor();
  await screen('proposition');
  await cmd('confirm-proposal');
  await el('.dn-proposal').waitFor({ state: 'hidden' });
  await send('Montre mon planning');
  await el('[data-turn]').filter({ hasText: 'relire la synthèse' }).waitFor();
  await el('.dn-send').waitFor();
  await send('Retiens que je préfère les bilans courts');
  await el('.dn-proposal').filter({ hasText: 'Souvenir local' }).waitFor();
  await send('Confirme le souvenir');
  await el('.dn-proposal').waitFor({ state: 'hidden' });
  assert.equal(asked.length, 2, 'Les commandes locales ne doivent pas appeler le modèle');
  await cmd('tab-memory');
  await el('.dn-body').filter({ hasText: 'bilans courts' }).waitFor();
  await form('memory').locator('textarea').fill('Préférence de démonstration');
  await save('memory');
  await el('.dn-body').filter({ hasText: 'Préférence de démonstration' }).first().waitFor();
  await cmd('tab-tasks');
  await form('task').locator('[name="kind"]').selectOption('reminder');
  await form('task').locator('textarea').fill('Essai du rappel');
  await save('task');
  await el('[data-turn]').filter({ hasText: 'Rappel · Essai du rappel' }).first().waitFor();
  await cmd('tab-settings');
  await form('general').locator('[name="name"]').fill('Ariane');
  await save('general');
  await el('[data-name]').filter({ hasText: 'Ariane' }).waitFor();
  for (const key of ['models', 'profiles', 'rights', 'voice']) {
    await cmd('section-' + key);
    await form(key).waitFor();
    await screen(key);
  }
  await cmd('tab-chat');
  await el('[data-project]').selectOption('demo');
  await page.waitForFunction(
    () =>
      !document.querySelector('[data-turn]') &&
      document.querySelector('.dn-inner')?.innerText.includes('démonstration'),
  );
  await page.setViewportSize({ width: 320, height: 640 });
  await screen('petit');
  await cmd('tab-tasks');
  await screen('petit-missions');
  await cmd('tab-chat');
  await page.setViewportSize({ width: 390, height: 844 });
  await screen('telephone');
  await el('[data-project]').selectOption('');
  await el('[data-turn]').first().waitFor();
  await screen('telephone-reponse');
  await cmd('tab-settings');
  await screen('telephone-reglages');
  await cmd('tab-chat');
  await cmd('turn');
  await form('turn')
    .locator('[name="mode"]')
    .selectOption(cpu ? 'cpu' : 'power');
  await form('turn').evaluate((f) => f.requestSubmit());
  await el('.dn-hint').waitFor();
  if (cpu) {
    assert.ok(cpuStatus(cpu).cpuReady);
    assert.match(await el('.dn-caption').innerText(), /reste sur ce PC/);
  }
  await cmd('call');
  await el('.dn-phase')
    .filter({ hasText: /écoute|Parle/ })
    .first()
    .waitFor({ timeout: 15000 });
  await screen('appel');
  if (real) {
    await el('.dn-phase')
      .filter({ hasText: 'Ariane parle' })
      .waitFor({ timeout: cpu ? 75000 : 25000 });
    assert.match(asked.at(-1).text, cpu ? /comment tu/i : /je suis ton assistant/i);
    if (cpu) assert.match(asked.at(-1).model, /Qwen3/);
    else {
      assert.equal(asked.at(-1).model, 'gpt-6.2-sol');
      await el('[data-turn]').filter({ hasText: 'Tu peux venir' }).waitFor();
      await el('.dn-phase')
        .filter({ hasText: /écoute/ })
        .waitFor({ timeout: 15000 });
      assert.deepEqual(spoken, [
        { text: 'La réunion est prévue à huit heures.', responseDone: false },
        { text: 'Tu peux venir un peu avant.', responseDone: true },
      ]);
      console.log('Première phrase lue avant la fin de la génération, sans répétition');
    }
    await el('.dn-hint').waitFor({ state: 'hidden' });
    console.log('Appel vérifié avec la voix CPU. Demande reçue', asked.at(-1).text.slice(-115));
    await cmd('cut');
    if (!cpu) {
      game = false;
      await page.setViewportSize({ width: 1280, height: 800 });
      await cmd('tab-settings');
      await cmd('section-general');
      await form('general').locator('[name="spokenEvents"]').check();
      await save('general');
      await cmd('tab-chat');
      await el('[data-mode]').selectOption('auto');
      await el('[data-route]').filter({ hasText: 'qwen3.5' }).waitFor();
      const announce = async (text, priv) => {
        await cmd('tab-tasks');
        await form('task').locator('[name="kind"]').selectOption('reminder');
        await form('task').locator('textarea').fill(text);
        await form('task').locator('[name="private"]').setChecked(priv);
        await save('task');
        await el('[data-turn]').filter({ hasText: text }).last().waitFor();
      };
      await announce('Ceci est un rappel pendant l’appel.', false);
      await el('.dn-phase').filter({ hasText: 'Ariane parle' }).waitFor({ timeout: 15000 });
      assert.match(spoken.at(-1).text, /rappel pendant/);
      await cmd('cut');
      const count = spoken.length;
      await announce('Rappel réservé au PC.', true);
      await delay(1400);
      assert.equal(spoken.length, count, 'Un rappel privé ne doit jamais être annoncé à voix haute.');
      console.log('Annonce en appel et silence des événements privés vérifiés');
      game = true;
      await cmd('refresh');
      await el('[data-route]').filter({ hasText: /Luna/i }).waitFor();
    }
  }
  await cmd('mute');
  await el('.dn-phase').filter({ hasText: 'Micro coupé' }).waitFor();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.keyboard.press('F8');
  await page.waitForFunction(() => !document.querySelector('.dn-call .dn-light.is-muted'));
  await el('[data-listen]').selectOption('push');
  await el('[data-cmd="push"]').waitFor();
  await page.keyboard.down('F8');
  await el('.dn-push.dn-selected').waitFor();
  await page.keyboard.up('F8');
  await el('.dn-push.dn-selected').waitFor({ state: 'hidden' });
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('nexus-dot-f8', { detail: true })));
  await el('.dn-push.dn-selected').waitFor();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('nexus-dot-f8', { detail: false })));
  await el('.dn-push.dn-selected').waitFor({ state: 'hidden' });
  await el('[data-listen]').selectOption('wake');
  await el('.dn-phase').filter({ hasText: 'Ariane' }).waitFor();
  if (await el('[data-cmd="pop"]').isVisible()) {
    await cmd('pop');
    await page.waitForFunction(() =>
      documentPictureInPicture.window?.document.querySelector('.dn-phase')?.innerText.includes('Ariane'),
    );
    await page.evaluate(() =>
      documentPictureInPicture.window.document.querySelector('[data-cmd="mute"]').click(),
    );
    await el('.dn-phase').filter({ hasText: 'Micro coupé' }).waitFor();
    console.log('Mini-fenêtre et micro vérifiés');
    await cmd('pop');
    await page.waitForFunction(() => !documentPictureInPicture.window);
  } else console.log('Mini-fenêtre non disponible dans ce navigateur');
  await page.goto(base + '/#/cockpit', { waitUntil: 'domcontentloaded' });
  await dotManifest.waitFor({ state: 'detached' });
  await page.locator('#dn-float').waitFor();
  await page.locator('#dn-float [data-cmd="open"]').click();
  await el('.dn-call').waitFor();
  if (cpu) {
    await el('[data-mode]').selectOption('cpu');
    await el('[data-route]').filter({ hasText: 'CPU' }).waitFor();
  }
  await cmd('end');
  await el('.dn-call').waitFor({ state: 'hidden' });
  if (cpu) {
    assert.equal(await el('[data-mode]').inputValue(), 'cpu');
    await el('[data-mode]').selectOption('auto');
    await el('[data-route]').filter({ hasText: /Luna/i }).waitFor();
    assert.equal(await el('[data-mode]').inputValue(), 'auto');
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await screen('panneau');
  await cmd('pause');
  await el('[data-route]').filter({ hasText: 'En pause' }).waitFor();
  await cmd('pause');
  await el('[data-route]').filter({ hasText: 'Luna' }).waitFor();
  await cmd('close');
  await page.waitForFunction(() => document.querySelector('#dot-workspace').hidden);
  await page.locator('[data-dot-toggle]:visible').first().click();
  await el('.dn-composer').waitFor();
  await cmd('expand');
  await page.waitForFunction(
    () =>
      location.hash.endsWith('/dot') &&
      !document.querySelector('#dot-workspace').classList.contains('dn-drawer'),
  );
  await cmd('tab-memory');
  await cmd('memory-habits');
  await form('habits').locator('[name="learning"]').check();
  await save('habits');
  await el('.dn-page h3').filter({ hasText: 'Habitudes détectées' }).waitFor();
  await cmd('tab-chat');
  game = false;
  timeOffset = -2 * 3600000;
  // Sans micro synthétique, l'option ponctuelle de l'appel n'a pas encore servi.
  if (!real) await cmd('reset-turn');
  await el('[data-mode]').selectOption('auto');
  await cmd('refresh');
  await el('[data-route]').filter({ hasText: 'qwen3.5' }).waitFor();
  const say = async (text) => {
    await el('.dn-send').waitFor();
    await send(text);
    await el('.dn-exchange').filter({ hasText: text }).last().locator('[data-cmd="keep"]').waitFor();
  };
  await el('[data-mode]').selectOption('hybrid');
  await el('[data-route]').filter({ hasText: /Luna/i }).waitFor();
  await say('Comment se passe ta journée ?');
  assert.equal(asked.at(-1).model, 'gpt-6-luna');
  await cmd('economy');
  await el('[data-route]')
    .filter({ hasText: /qwen3.5/i })
    .waitFor();
  await say('Explique la théorie des couleurs');
  assert.equal(asked.at(-1).model, 'qwen3.5:9b');
  await send('Repasse sur GPT');
  await el('[data-route]').filter({ hasText: /Luna/i }).waitFor();
  await cmd('tab-memory');
  await cmd('memory-digests');
  await cmd('prep');
  await el('[data-cmd="prep-clear"]').waitFor();
  await cmd('prep-clear');
  await el('[data-cmd="prep-clear"]').waitFor({ state: 'hidden' });
  await cmd('tab-chat');
  await el('[data-mode]').selectOption('auto');
  await el('[data-route]')
    .filter({ hasText: /qwen3.5/i })
    .waitFor();
  console.log('Hybride · Luna, économie, reprise GPT et préparation locale vérifiées');
  await say('On garde le nom Orchidée pour le satellite.');
  assert.equal(asked.at(-1).model, 'qwen3.5:9b');
  await say('Fais un plan de migration détaillé');
  assert.equal(asked.at(-1).model, 'gpt-6.2-sol');
  available = 42;
  timeOffset = -3600000;
  await say('Audite cette architecture puis compare les risques');
  assert.equal(asked.at(-1).model, 'qwen3.5:9b');
  for (let n = 1; n <= 3; n++) await say('Compare les options ' + n + ' en tableau');
  await cmd('tab-memory');
  await cmd('memory-habits');
  await el('[data-cmd="habit-keep"]').first().waitFor();
  await screen('habitudes');
  await cmd('habit-keep');
  assert.equal(await form('memory').locator('[name="category"]').inputValue(), 'preference');
  await save('memory');
  await el('.dn-body').filter({ hasText: 'sous forme de tableau' }).waitFor();
  await cmd('memory-digests');
  await form('digest-search').locator('input').fill('orchidee');
  await save('digest-search');
  await el('[data-digests] .dn-extract').filter({ hasText: 'Orchidée' }).waitFor();
  await cmd('digest-open');
  await el('.dn-excerpt').filter({ hasText: 'Orchidée' }).waitFor();
  await cmd('dismiss');
  await screen('resumes');
  await cmd('tab-tasks');
  await form('task').locator('[name="kind"]').selectOption('review');
  await form('task').locator('[name="targets"]').check();
  await screen('revue');
  await save('task');
  await el('[data-turn]').filter({ hasText: 'Revue du' }).last().waitFor();
  await el('.dn-send').waitFor();
  await cmd('tab-tasks');
  await cmd('tab-settings');
  await cmd('section-rights');
  const autonomy = form('rights').locator('[name="autonomy"]');
  assert.equal(await autonomy.inputValue(), '0');
  await autonomy.selectOption('1');
  const granted = page.waitForResponse((r) => r.url().endsWith('/api/dot/settings') && r.ok());
  await save('rights');
  await granted;
  await cmd('tab-tasks');
  await form('task').locator('[name="kind"]').selectOption('ask');
  await form('task').locator('[name="when"]').selectOption('waiting');
  await form('task').locator('[name="priority"]').selectOption('secondary');
  await form('task').locator('[name="delay"]').fill('4');
  await form('task').locator('textarea').fill('Conseils si un accord est attendu');
  await save('task');
  await el('[data-task-list]').filter({ hasText: 'Secondaire' }).waitFor();
  available = 71;
  timeOffset = 0;
  await cmd('tab-settings');
  await cmd('section-budget');
  await cmd('refresh');
  await el('[data-gauges]').filter({ hasText: '71 %' }).waitFor();
  await screen('budget');
  await form('budget').locator('[name="maxAutoCloud"]').fill('4');
  await form('budget').locator('[name="economy"]').fill('55');
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/dot/settings') && r.status() === 200);
  await save('budget');
  await saved;
  await cmd('tab-log');
  await el('[data-samples] .dn-screen').first().waitFor();
  await el('.dn-stat').filter({ hasText: '0 / 4' }).first().waitFor();
  await cmd('period-30');
  await el('[data-samples] .dn-screen').first().waitFor();
  await screen('activite');
  await el('[data-samples]').scrollIntoViewIfNeeded();
  await screen('courbes');
  await el('.dn-scroll').evaluate((box) => (box.scrollTop = 0));
  await page.setViewportSize({ width: 320, height: 640 });
  await screen('petit-activite');
  await cmd('section-budget');
  assert.equal(await form('budget').locator('[name="economy"]').inputValue(), '55');
  await screen('petit-budget');
  await cmd('tab-memory');
  await cmd('memory-digests');
  await screen('petit-resumes');
  await cmd('memory-habits');
  await cmd('habit-mute');
  await el('.dn-page').filter({ hasText: 'Détection bloquée' }).waitFor();
  await cmd('habit-forget');
  await el('.dn-page').filter({ hasText: 'Aucune habitude' }).waitFor();
  await cmd('tab-chat');
  await send('Ne me dérange pas pendant une heure');
  await el('.dn-flash').filter({ hasText: 'Annonces suspendues' }).waitFor();
  await send('Réactive les annonces');
  await el('.dn-flash').filter({ hasText: 'Fin de la pause' }).waitFor();
  await send('Oublie le souvenir sur les bilans courts');
  await el('.dn-dialog [data-cmd="mem-delete"]').waitFor();
  page.once('dialog', (dlg) => dlg.accept());
  await el('.dn-dialog [data-cmd="mem-delete"]').click();
  await el('.dn-dialog').waitFor({ state: 'hidden' });
  await cmd('tab-memory');
  await cmd('memory-notes');
  assert.equal(await el('.dn-body').filter({ hasText: 'bilans courts' }).count(), 0);
  await cmd('tab-chat');
  await el('[data-project]').selectOption('demo');
  await el('[data-cmd="thread"]').waitFor();
  await cmd('thread');
  await form('attach').locator('select').selectOption({ index: 1 });
  await save('attach');
  await el('.dn-hint').filter({ hasText: 'Référence NEXUS' }).waitFor();
  await say('Question avec référence');
  assert.equal(asked.at(-1).model, 'qwen3.5:9b');
  assert.match(await el('.dn-exchange').last().innerText(), /Local/);
  console.log('Oubli confirmé sur le PC et pièce jointe locale vérifiés');
  console.log('V2 · mémoire, habitudes, bilans, programmation, alertes et mesures validées');
  await page.setViewportSize({ width: 1280, height: 840 });
  await cmd('tab-settings');
  await cmd('section-rights');
  await form('rights').locator('[name="autonomy"]').selectOption('2');
  await form('rights').locator('[name="level"]').selectOption('2');
  await form('rights').locator('[name="share"]').check();
  const rightsSaved = page.waitForResponse(
    (r) => r.url().endsWith('/api/dot/settings') && r.status() === 200,
  );
  await save('rights');
  await rightsSaved;
  await cmd('tab-tasks');
  await cmd('plan-new');
  await form('build-plan').locator('textarea').fill('Prépare une synthèse des points bloquants.');
  await form('build-plan').locator('[name=planner]').selectOption('standard');
  await form('build-plan').locator('[name=writer]').selectOption('plain');
  await form('build-plan').locator('[name=choose-codex]').uncheck();
  await form('build-plan').locator('[name=publish]').check();
  await screen('coordination');
  await save('build-plan');
  await form('accept-plan').waitFor();
  await page.setViewportSize({ width: 320, height: 640 });
  await cmd('plan-revise');
  await form('revise-plan').locator('textarea').fill('Résume les risques sans contacter les autres agents.');
  await save('revise-plan');
  await form('accept-plan').filter({ hasText: 'Résume les risques' }).waitFor();
  await screen('validation-coordination');
  assert(await el('dialog').evaluate((n) => n.scrollWidth <= n.clientWidth + 1));
  await save('accept-plan');
  await el('[data-plans]').filter({ hasText: 'Prêt à commencer' }).waitFor();
  await page.setViewportSize({ width: 1280, height: 840 });
  await el('[data-plans]').filter({ hasText: 'Bilan disponible dans Aperçu' }).waitFor({ timeout: 43000 });
  await cmd('plan-see');
  await el('.dn-plan > .dn-report').waitFor();
  await screen('bilan-coordination');
  assert.match(await el('.dn-plan > .dn-report').innerText(), /Contributions/);
  await cmd('dismiss');
  await cmd('tab-chat');
  await send('Coordonne Claude et Gemini sur la revue du dossier.');
  await form('accept-plan').waitFor();
  await cmd('plan-cancel');
  console.log('V3 · répartition, préparation, suivi, rapport Aperçu et abandon du plan vocal vérifiés');
  await send('Montre le rapport.');
  await el('.dn-plan > .dn-report').waitFor();
  await cmd('dismiss');
  await send(
    'Je pars au boulot, regarde où en sont mes projets, demande à Claude de terminer ce qu’il faisait hier et prépare-moi un bilan pour dix-huit heures. Économise mes quotas aujourd’hui.',
  );
  await form('build-plan').waitFor();
  assert.equal(
    await form('build-plan').locator('[name=objective]').inputValue(),
    'terminer ce qu’il faisait hier',
  );
  assert(await form('build-plan').locator('[name=work]').isChecked());
  assert((await form('build-plan').locator('[name=reportAt]').inputValue()).endsWith('T18:00'));
  await screen('depart-travail');
  await cmd('dismiss');
  await cmd('tab-memory');
  await cmd('memory-search');
  await form('semantic').locator('[name=query]').fill('Question avec référence');
  await save('semantic');
  await el('[data-hits] [data-id]').first().waitFor({ timeout: 15000 });
  if (extensionsRoot && real) assert.match(await el('[data-hits]').innerText(), /par sens/);
  await screen('recherche');
  await el('[data-hits] [data-cmd="digest-open"]').first().click();
  await el('.dn-excerpt').waitFor();
  await cmd('dismiss');
  await cmd('tab-settings');
  await dotManifest.waitFor({ state: 'attached' });
  // Véritable enregistrement dans le profil temporaire. Aucun abonnement ni demande de permission.
  assert(
    await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.register('/dot-sw.js', { scope: '/' });
      const active = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((resolve) => setTimeout(() => resolve(null), 5000)),
      ]);
      const ok = active?.active?.scriptURL === location.origin + '/dot-sw.js';
      await reg.unregister();
      return ok;
    }),
  );
  await cmd('section-mobile');
  await screen('mobile');
  await cmd('section-links');
  await screen('sources');
  if (extensionsRoot) {
    const folder = path.join(dataDir, '.local', 'dot-sources', 'courrier');
    await mkdir(folder, { recursive: true });
    await writeFile(
      path.join(folder, 'exemple.eml'),
      'From: Camille <camille@example.invalid>\r\nSubject: Objet de test\r\nDate: Mon, 14 Dec 2026 10:00:00 +0100\r\n\r\nCORPS_EXCLU',
    );
    await form('links').locator('[name=courrier]').selectOption('files');
    await save('links');
    await cmd('read-courrier');
    await el('.dn-step').filter({ hasText: 'Objet de test' }).waitFor();
    assert.doesNotMatch(await el('dialog').innerText(), /CORPS_EXCLU/);
    await screen('entetes');
    await cmd('dismiss');
  }
  console.log('V4 · recherche, ouverture d’un extrait et réglages mobiles vérifiés');
  assert.deepEqual(errors, []);
  console.log('Interface et appels validés');
} catch (e) {
  console.error(e.message);
  if (page) {
    console.error(
      await page
        .locator('body')
        .innerText({ timeout: 1000 })
        .then((s) => s.slice(-880))
        .catch(() => ''),
    );
    if (snapshots) await page.screenshot({ path: path.join(snapshots, 'echec.png') }).catch(() => {});
  }
  throw e;
} finally {
  await browser?.close();
  voice.close();
  if (server?.listening) {
    const stopped = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await stopped;
  }
  if (path.dirname(root) === path.resolve(tmpdir()) && path.basename(root).startsWith('nexus-dot-essai-')) {
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
}
