import path from 'node:path';
import { existsSync } from 'node:fs';
import { getDataPaths } from '../config.mjs';
import { createDot } from './service.mjs';
import { companion } from './companion.mjs';
import { voiceEngine } from './voice.mjs';
import { activity, forProject } from './context.mjs';
import { projectActions } from './tasks.mjs';
import { listReferences } from './references.mjs';
import { fail } from './codex.mjs';
import { scope, validate } from './policy.mjs';

export function dotHost(helpers, options = {}) {
  const { readBodyJson, sendJson } = helpers;
  const { dataDir } = getDataPaths();
  let instance, promise;
  const disabled = !!process.env.NEXUS_NO_DOT;
  async function get() {
    if (disabled) throw fail('Assistant désactivé sur ce serveur.', 503);
    if (!promise)
      promise = createDot({ dataDir, voice: voiceEngine(dataDir), ...options })
        .then((dot) => {
          instance = dot;
          dot.run();
          return dot;
        })
        .catch(() => {
          promise = null;
          throw fail('Stockage de Dot indisponible. Vérifie le disque et Node.js avec node:sqlite.', 503);
        });
    return promise;
  }
  function listen(req, res, dot, remote, projectId) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-store',
      'X-Accel-Buffering': 'no',
    });
    const send = (event, data) => {
      if (res.destroyed || res.writableEnded) return;
      try {
        dot.access(remote, projectId);
      } catch {
        res.end();
        return;
      }
      if (res.writableLength > 1024 * 1024) return res.end();
      res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
    };
    const listeners = {
      update: (d) => send('update', d),
      fault: (e) => send('fault', e),
      chunk: (d) => {
        if (d.projectId === projectId && dot.visible(d, remote)) send('chunk', d);
      },
      closing: () => res.end(),
    };
    for (const [type, fn] of Object.entries(listeners)) dot.bus.on(type, fn);
    const heartbeat = setInterval(() => send('ping', {}), 24000);
    heartbeat.unref();
    res.once('close', () => {
      clearInterval(heartbeat);
      for (const [type, fn] of Object.entries(listeners)) dot.bus.off(type, fn);
    });
    send('update', { rev: dot.store.state.rev });
  }
  async function handle(req, res, url) {
    const remote = !/^(127\.0\.0\.1|localhost):\d+$/i.test(req.headers.host || '');
    const reply = (body) => sendJson(res, 200, body);
    const action = url.pathname.slice('/api/dot/'.length);
    const projectId = url.searchParams.get('project') || '';
    if (req.method === 'GET' && action === 'status') {
      // L’accueil peut vérifier les rappels sans initialiser le stockage ni un modèle.
      if (disabled || !promise)
        return reply({ configured: false, enabled: !disabled, allowed: !remote && !disabled, remote });
      return reply({
        configured: true,
        ...(await (await get()).status(remote, url.searchParams.get('known'))),
      });
    }
    const dot = await get();
    dot.access(remote, projectId);
    if (req.method === 'GET') {
      if (action === 'state')
        return reply(
          await dot.view(
            projectId,
            remote,
            url.searchParams.get('before') || '',
            url.searchParams.get('known') || '',
          ),
        );
      if (action === 'board-source' && !remote)
        return reply(await dot.board.locate(projectId, url.searchParams.get('key') || ''));
      if (action === 'board') {
        const result = await dot.board.report(
          { projectId, remote },
          { kind: url.searchParams.has('waiting') ? 'waiting' : 'all' },
          { preview: true },
        );
        dot.access(remote, projectId);
        return reply(result);
      }
      if (action === 'stream') return listen(req, res, dot, remote, projectId);
      if (action === 'resources')
        return reply(await dot.resourcesView(projectId, remote, url.searchParams.has('refresh')));
      if (action === 'coordination' && !remote) return reply(await dot.coordinator.choices(projectId));
      if (action === 'project' && !remote) {
        const p = await forProject(projectId);
        if (!p) return reply({ actions: [], threads: [] });
        const [actions, a] = await Promise.all([projectActions(p), activity(projectId)]);
        return reply({
          actions,
          threads: a.fils
            .slice(0, 30)
            .map((f) => ({ id: f.id, title: f.titre, working: f.enCours, waiting: f.attend })),
        });
      }
      if (action === 'memory' && !remote) return reply({ memories: dot.store.state.memory });
      if (action === 'references' && !remote) return reply({ references: await listReferences(projectId) });
      if (action === 'source' && !remote) {
        await forProject(projectId);
        const row = dot.store.get(url.searchParams.get('id'));
        validate(
          row && row.projectId === projectId && row.status === 'done',
          'Échange introuvable pour ce projet.',
        );
        return reply({ text: row.text, reply: row.reply });
      }
      if (action === 'samples' && !remote)
        return reply({ samples: dot.store.samples(Number(url.searchParams.get('days')) === 30 ? 30 : 7) });
      if (action === 'digests' && !remote) {
        await forProject(projectId);
        return reply(
          dot.store.digests.select(projectId, {
            includePrivate: true,
            dayBefore: url.searchParams.get('before') || '',
            search: url.searchParams.get('q') || '',
          }),
        );
      }
    }
    if (req.method !== 'POST') throw fail('Commande Dot introuvable.', 404);
    const b = await readBodyJson(req, action === 'voice' ? 1500000 : 48000);
    validate(b && typeof b === 'object' && !Array.isArray(b));
    // La lecture du corps (en particulier l'audio) peut durer. Une révocation doit s'appliquer immédiatement.
    dot.access(remote, projectId);
    if (action === 'companion') {
      const result = await companion(dot, b, remote);
      dot.access(remote, projectId);
      return reply(result);
    }
    if (remote && !['astra', 'message', 'voice', 'stop', 'push'].includes(action))
      throw fail('Cette commande se règle sur le PC NEXUS.', 403);
    if (action === 'settings') return reply(await dot.configure(b.patch, b.rev));
    if (action === 'push') return reply(dot.alerts.register(b, remote));
    if (action === 'inbox') return reply(await dot.readSource(b.kind));
    if (action === 'coordinate') return reply(await dot.coordinate(b));
    if (action === 'search') return reply(await dot.search(b));
    if (action === 'prepare') return reply(await dot.prepare(b.projectId || '', b.private === true));
    if (action === 'stop') {
      if (remote && (!b.id || b.id !== dot.active(true)?.id)) throw fail('Réponse non accessible.', 403);
      return reply(dot.stop(b.id));
    }
    if (action === 'voice') {
      const s = dot.store.state.settings;
      if (!s.enabled || s.paused) throw fail('Dot est en pause.', 409);
      if (b.op === 'release') return reply(dot.endCall(b.callId, remote));
      const response = await dot.voice.request({ ...b, dictionary: !remote ? s.dictionary : '' });
      dot.access(remote, projectId);
      const current = dot.store.state.settings;
      if (!current.enabled || current.paused) throw fail('Dot est en pause.', 409);
      return reply(response);
    }
    if (action === 'astra' || action === 'message') {
      if (action === 'astra' || b.astra || b.authorization) {
        // Les clients de commande et les intégrations ne valident pas des décisions dans Dot.
        const host = req.headers.host.toLowerCase().replace(/:443$/, '');
        const origin = (remote ? 'https://' : 'http://') + host;
        if (
          req.headers.origin !== origin ||
          req.headers['sec-fetch-site'] !== 'same-origin' ||
          req.headers['x-dot-consent'] !== 'interactive' ||
          action !== 'astra' ||
          b.astra !== 'ask' ||
          typeof b.client !== 'string'
        )
          throw fail('Accord Astra réservé à l’interface de Dot.', 403);
      }
      return reply(
        await dot.start({
          id: b.id,
          text: b.text,
          mode: b.mode,
          effort: b.effort,
          voice: b.voice,
          client: b.client,
          callId: b.callId,
          astra: b.astra,
          authorization: b.authorization,
          fastVoice: b.voice === true && b.fastVoice === true,
          remote,
          private: b.private,
          projectId: b.projectId,
          threadId: b.threadId,
          referenceId: b.referenceId,
          quick: b.quick,
          boardOnly: b.boardOnly === true,
        }),
      );
    }
    if (action === 'task') return reply(await dot.addTask(b));
    if (action === 'tasks') return reply(dot.actionTask(b.id, b.op));
    if (action === 'preview') return reply(await dot.preview(b.id));
    if (action === 'memory') {
      await forProject(b.projectId);
      return reply(dot.remember(b));
    }
    if (action === 'forget') return reply(dot.forget(b.id));
    if (action === 'memory-control') {
      await forProject(b.projectId);
      return reply(dot.manageMemory(b));
    }
    if (action === 'erase' && b.confirm === true) return reply(dot.erase(b.projectId || ''));
    throw fail('Commande Dot introuvable.', 404);
  }
  return {
    handle,
    // Projet confidentiel pour Dot ? null : ses réglages existent mais ne sont pas lisibles.
    prive(projectId) {
      if (instance) return scope(instance.store.state.settings, projectId).confidential;
      return !disabled && existsSync(path.join(dataDir, '.local', 'dot', 'assistant.sqlite')) ? null : false;
    },
    get busy() {
      return !!instance?.busy;
    },
    start() {
      if (!disabled && existsSync(path.join(dataDir, '.local', 'dot', 'assistant.sqlite'))) {
        get().catch((e) => console.warn('[Dot]', e.message));
      }
    },
    close: async () => {
      if (promise) await (await promise).close();
    },
  };
}
