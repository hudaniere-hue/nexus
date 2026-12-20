import { join } from 'node:path';
import { runtimeRoot } from '../../src/store.mjs';
import { readOwn } from './notebook.mjs';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { checkHost } from '../../src/http.mjs';

// Un seul propriétaire par Hub. Aucun chemin, port, réglage ou texte
// reçu du navigateur ne devient une commande.
export function cockpit({ simulation = true, nexusRoot, profileRoot = runtimeRoot() } = {}) {
  const slots = new Map();
  function start(mode, origin) {
    const prior = slots.get(mode);
    if (prior) {
      if (mode !== 'dot' || prior.origin !== origin) throw Error();
      return prior.ready;
    }
    const child = fork(
      new URL('./worker.mjs', import.meta.url),
      [mode, origin, simulation ? 'simulation' : 'pc'],
      {
        execArgv: [],
        silent: true,
        windowsHide: true,
        ...(nexusRoot
          ? { env: { ...process.env, DOT_NEXUS_ROOT: nexusRoot, DOT_PROFILE_ROOT: profileRoot } }
          : {}),
      },
    );
    child.stdout.resume();
    child.stderr.resume();
    const slot = { child, origin, lease: randomUUID() };
    slots.set(mode, slot);
    slot.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => {
          child.kill();
          reject(Error());
        },
        mode === 'hub' ? 22000 : 10000,
      );
      function finished() {
        clearTimeout(timer);
        if (slots.get(mode) === slot) slots.delete(mode);
        reject(Error());
      }
      child.once('error', finished);
      child.once('exit', finished);
      child.once('message', ({ url }) => {
        clearTimeout(timer);
        resolve({ url, lease: slot.lease });
      });
    });
    return slot.ready;
  }
  return {
    get hubOpen() {
      return slots.has('hub');
    },
    async handle(req, res, sendJson) {
      const port = req.socket.localPort;
      const name = req.headers.host === 'localhost:' + port ? 'localhost' : '127.0.0.1';
      const host = name + ':' + port;
      const origin = 'http://' + host;
      try {
        checkHost(req, host);
        if (
          req.method !== 'POST' ||
          req.headers.origin !== origin ||
          req.headers['sec-fetch-site'] !== 'same-origin' ||
          req.headers['x-dot-panel'] !== 'open' ||
          req.headers['content-type'] !== 'application/json' ||
          req.headers['content-length'] !== '0' ||
          req.headers['transfer-encoding']
        )
          throw Error();
      } catch {
        return sendJson(res, 403, { error: 'Ouverture depuis le cockpit local uniquement.' });
      }
      if (req.url === '/api/dot-pc/status') return sendJson(res, 200, { enabled: true });
      if (req.url === '/api/dot-pc/memory' && !simulation) {
        try {
          const { vault } = JSON.parse(readOwn(join(profileRoot, 'hub', 'dot-options.json'), 2048));
          return sendJson(res, 200, {
            url:
              'obsidian://open?path=' + encodeURIComponent(join(vault, 'Dot personnel', 'Accueil de Dot.md')),
          });
        } catch {
          return sendJson(res, 503, { error: 'Mémoire indisponible.' });
        }
      }
      if (['/api/dot-pc/close-hub', '/api/dot-pc/pulse'].includes(req.url)) {
        const slot = slots.get('hub');
        if (
          slot &&
          slot.origin === origin &&
          req.headers['x-dot-lease'] === slot.lease &&
          slot.child.connected
        ) {
          if (req.url.endsWith('/pulse')) {
            const id = req.headers['x-dot-project'] || '';
            if (!/^[a-zA-Z0-9_-]{0,80}$/.test(id)) return sendJson(res, 400, { error: 'Projet invalide.' });
            slot.child.send({ type: 'pulse', id }, () => {});
            return sendJson(res, 200, { alive: true });
          }
          await new Promise((resolve) => {
            slot.child.once('exit', resolve);
            slot.child.disconnect();
          });
        }
        return sendJson(res, 200, { closed: true });
      }
      const mode = /^\/api\/dot-pc\/(dot|hub)$/.exec(req.url)?.[1];
      if (!mode) return sendJson(res, 404, { error: 'Commande inconnue.' });
      try {
        const session = await start(mode, origin);
        return sendJson(res, 200, { ...session, simulation });
      } catch {
        return sendJson(res, 409, {
          error:
            mode === 'hub'
              ? 'Hub indisponible ou déjà ouvert. Vérifie les autres onglets et le guide Configurer Dot · 1.25.'
              : 'Dot est indisponible. Ferme la version autonome si elle est ouverte puis réessaie.',
        });
      }
    },
    close() {
      for (const { child } of slots.values()) if (child.connected) child.disconnect();
    },
  };
}
