import { prepareHub, imageDirectory, voiceBrief } from './policy.mjs';
import { readOwn, replaceOwn } from './notebook.mjs';
import { createServer } from 'node:net';
import { createServer as httpServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { voiceHost } from './voice-host.mjs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { runtimeRoot } from '../../src/store.mjs';
import { binary, inspect } from '../../src/providers/cli.mjs';
import { inAgyProfile, checkConfig } from '../../src/providers/helium.mjs';
import { spawnTerminal } from '../antigravity/terminal.mjs';

// Antigravity se met à jour seul. Les correctifs 1.6.x sont acceptés, une
// nouvelle branche doit être essayée avant d'être ajoutée ici.
export const hubVersion = (value) => /^1\.6\.\d{1,3}$/.test(String(value).trim());

// Canal de navigation éphémère, sans message ni commande entrante.
export async function navigation(root, origin, keys = false) {
  if (!/^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(origin)) throw Error();
  const token = randomBytes(24).toString('hex');
  const started = Date.now();
  let latest = '';
  const voice = voiceHost(
    root,
    join(root, process.platform === 'win32' ? 'DotVoiceKeys.exe' : 'DotVoiceKeys'),
  );
  const server = httpServer((req, res) => {
    const preview = keys && req.method === 'GET' && req.url === '/voice-style/' + token;
    if (
      (req.method !== 'GET' && !(keys && req.method === 'POST' && req.url === '/voice/' + token)) ||
      req.headers.host !== '127.0.0.1:' + server.address().port ||
      req.headers.origin !== origin ||
      (!preview && req.url !== '/' + token && !(keys && req.url === '/voice/' + token))
    ) {
      res.writeHead(403).end();
      return;
    }
    if (preview) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      try {
        res.end(voiceBrief(root));
      } catch {
        res.writeHead(409).end();
      }
      return;
    }
    if (req.method === 'POST') return void voice.change(req, res, origin);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Access-Control-Allow-Origin': origin,
      'Cache-Control': 'no-store',
    });
    res.write(': Dot\n\n');
    if (req.url.startsWith('/voice/')) return voice.connect(res);
    let ticks = 0;
    const timer = setInterval(() => {
      if (++ticks % 20 === 0) res.write(': Dot\n\n');
      try {
        const event = JSON.parse(readOwn(join(root, 'ouvrir-t3.json'), 512) || 'null');
        if (
          event &&
          event.at >= started &&
          event.at > Date.now() - 60000 &&
          event.event !== latest &&
          /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,119}$/.test(event.id)
        ) {
          latest = event.event;
          res.write('data: ' + event.id + '\n\n');
        }
      } catch {}
    }, 750);
    res.once('close', () => {
      clearInterval(timer);
    });
  });
  await new Promise((ok, no) => {
    server.once('error', no);
    server.listen(0, '127.0.0.1', ok);
  });
  return {
    keys,
    key: server.address().port + '.' + token,
    close() {
      void voice.close();
      server.close();
      server.closeAllConnections();
    },
  };
}

// Le Hub affiche son lien de lancement uniquement dans un terminal interactif.
// Ne jamais journaliser son écran, la ligne de lancement ou les erreurs du client.
export async function startHub(onExit, root = join(runtimeRoot(), 'hub'), origin) {
  prepareHub(root, await imageDirectory());
  const route = join(root, 'vue.json');
  function focus(id) {
    try {
      replaceOwn(route, readOwn(route, 512), JSON.stringify({ id, at: Date.now() }));
    } catch {}
  }
  focus('');
  return inAgyProfile(root, async (profile) => {
    const signal = AbortSignal.timeout(16000);
    await checkConfig();
    await checkConfig(join(profile.env.HOME, '.gemini', 'antigravity-cli', 'settings.json'));
    if (!hubVersion(await inspect('agy', '--version', signal, profile)))
      throw Object.assign(Error(), { reason: 'version' });
    const probe = createServer();
    await new Promise((ok, no) => {
      probe.once('error', no);
      probe.listen(0, '127.0.0.1', ok);
    });
    const port = String(probe.address().port);
    await new Promise((ok) => probe.close(ok));
    const term = await spawnTerminal(
      binary('agy'),
      ['--hub', '--hub-port', port, '--settings', JSON.stringify({ useG1Credits: false })],
      profile,
      signal,
    );
    try {
      while (!signal.aborted) {
        const screen = term
          .screen()
          .lines.map((l) => l.value)
          .join('\n');
        const link = screen.match(
          /Open in your browser:\s*(http:\/\/localhost:\d+\/#[^\s]+)\s+Local only:/,
        )?.[1];
        if (link) {
          const url = new URL(link);
          if (url.port !== port || url.hash.length < 20) throw Error();
          const events = origin
            ? await navigation(
                root,
                origin,
                JSON.parse(readOwn(join(root, 'dot-options.json'), 2048)).keys === true,
              )
            : null;
          if (events) url.searchParams.set('dot', events.key);
          if (events?.keys) url.searchParams.set('keys', '1');
          term.exited.then(() => {
            events?.close();
            onExit();
          });
          return {
            url: url.href,
            focus,
            close: async () => {
              focus('');
              await term.close();
            },
          };
        }
        await wait(120);
      }
      throw Error();
    } catch {
      await term.close().catch(() => {});
      throw Error();
    }
  });
}
