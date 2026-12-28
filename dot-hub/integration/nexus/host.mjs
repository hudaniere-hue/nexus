import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { runtimeRoot } from '../../src/store.mjs';
import { readOptions } from './profil.mjs';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { checkHost } from '../../src/http.mjs';
import { mailbox, unread } from './mail.mjs';
import { consommation } from './consommation.mjs';

const causes = {
  version:
    'Antigravity a changé de version et Dot ne la connaît pas encore. Dot doit être mis à jour, tes données ne sont pas touchées.',
};

// Un seul propriétaire par Hub. Aucun chemin, port, réglage ou texte
// reçu du navigateur ne devient une commande.
export function cockpit({ simulation = true, nexusRoot, profileRoot = runtimeRoot(), box } = {}) {
  const slots = new Map();
  // Jetons de Dot : un relevé toutes les dix minutes, pour garder ceux d'un fil supprimé ensuite.
  const compteur = consommation(profileRoot);
  let releves;
  if (!simulation) {
    const relever = () => {
      try {
        compteur.relever();
      } catch {}
    };
    releves = [setTimeout(relever, 30000), setInterval(relever, 600000)];
    for (const t of releves) t.unref();
  }
  function start(mode, origin) {
    if (slots.has(mode)) throw Error();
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
      child.once('message', ({ url, reason }) => {
        clearTimeout(timer);
        if (!url) {
          // Libérer la place tout de suite, le panneau réessaie une fois.
          if (slots.get(mode) === slot) slots.delete(mode);
          reject(Object.assign(Error(), { reason }));
          return;
        }
        resolve({ url, lease: slot.lease });
      });
    });
    return slot.ready;
  }
  // Un message, une réponse. Le téléphone apprend si le Hub est ouvert pour ne jamais écrire dans le même fil que lui.
  let calls = 0;
  async function phone(op, body = {}) {
    if (!slots.has('phone')) await start('phone', 'telephone');
    const slot = slots.get('phone');
    await slot.ready;
    const n = ++calls;
    return new Promise((resolve, reject) => {
      const end = (fn, value) => {
        clearTimeout(timer);
        slot.child.off('message', listen);
        slot.child.off('exit', gone);
        fn(value);
      };
      const listen = (m) => m?.type === 'phone' && m.n === n && end(resolve, m);
      const gone = () => end(reject, Error());
      // Lire et répondre interrogent T3 plusieurs fois.
      const timer = setTimeout(gone, ['read', 'prepare', 'reply'].includes(op) ? 60000 : 30000);
      slot.child.on('message', listen);
      slot.child.once('exit', gone);
      slot.child.send({ type: 'phone', n, op, body: { ...body, hub: slots.has('hub') } }, (e) => e && gone());
    });
  }
  // Mails non lus pour le bilan. Une lecture toutes les dix minutes au plus, et jamais plus de six secondes d'attente.
  let mail, reading;
  async function courrier() {
    if (simulation && !box) return null;
    box ??= mailbox(join(profileRoot, 'hub'));
    if (!box.ready()) return null;
    if (!mail || Date.now() - mail.at > 600000) {
      reading ??= unread(box)
        .then((value) => (mail = { at: Date.now(), value }))
        .catch(() => (mail = { at: Date.now() - 480000, value: { erreur: true } }))
        .finally(() => (reading = null));
      let timer;
      await Promise.race([reading, new Promise((ok) => (timer = setTimeout(ok, 6000)))]);
      clearTimeout(timer);
    }
    return mail && Date.now() - mail.at < 3600000 ? mail.value : { erreur: true };
  }
  const phoneRoutes = {
    'GET etat': 'state',
    'GET fils': 'list',
    'POST envoyer': 'send',
    'POST arreter': 'stop',
    'POST nouveau': 'fresh',
    'POST reprendre': 'resume',
    'POST agent/lire': 'read',
    'POST agent/preparer': 'prepare',
    'POST agent/repondre': 'reply',
  };
  async function handlePhone(req, res, sendJson) {
    // NEXUS a déjà vérifié l'origine et, par Tailscale, le compte du propriétaire (checkRequestOrigin).
    const name = String(req.headers.host || '').replace(/:\d+$/, '');
    const relayed = Object.keys(req.headers).some((k) => /^(?:x-forwarded-|forwarded$)/.test(k));
    const mine = /\.ts\.net$/i.test(name) || (['127.0.0.1', 'localhost'].includes(name) && !relayed);
    const op = phoneRoutes[req.method + ' ' + new URL(req.url, 'http://x').pathname.split('/telephone/')[1]];
    if (!mine) return sendJson(res, 403, { error: 'Accès réservé à tes appareils.' });
    if (!op) return sendJson(res, 404, { error: 'Commande inconnue.' });
    let text = '';
    if (req.method === 'POST') {
      req.setEncoding('utf8');
      for await (const part of req) {
        text += part;
        if (text.length > 20000) return sendJson(res, 413, { error: 'Message trop long.' });
      }
    }
    try {
      const body = text ? JSON.parse(text) : {};
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error();
      const r = await phone(op, body);
      return sendJson(res, r.error ? r.status : 200, r.error ? { error: r.error } : r.data);
    } catch {
      return sendJson(res, 503, { error: 'Dot n’a pas pu démarrer sur le Mac. Réessaie dans un instant.' });
    }
  }
  return {
    /** Réponses aux agents T3 autorisées par la personne dans la configuration de Dot. */
    get replies() {
      try {
        const { t3 } = readOptions(join(profileRoot, 'hub'));
        return t3?.enabled === true && t3.reply === true;
      } catch {
        return false;
      }
    },
    get hubOpen() {
      return slots.has('hub');
    },
    courrier,
    async handle(req, res, sendJson) {
      if (req.url.startsWith('/api/dot-pc/telephone/')) return handlePhone(req, res, sendJson);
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
      if (req.url === '/api/dot-pc/status') {
        let autoStyle = false;
        try {
          autoStyle = readOptions(join(profileRoot, 'hub')).poste === true;
        } catch {}
        const guide = !!nexusRoot && existsSync(join(nexusRoot, 'public', 'setup-dot.html'));
        return sendJson(res, 200, { enabled: true, autoStyle, guide });
      }
      if (req.url === '/api/dot-pc/memory' && !simulation) {
        try {
          const { vault } = readOptions(join(profileRoot, 'hub'));
          return sendJson(res, 200, {
            url:
              'obsidian://open?path=' + encodeURIComponent(join(vault, 'Dot personnel', 'Accueil de Dot.md')),
          });
        } catch {
          return sendJson(res, 503, { error: 'Mémoire indisponible.' });
        }
      }
      if (req.url === '/api/dot-pc/consommation') {
        try {
          return sendJson(res, 200, compteur.bilan());
        } catch {
          return sendJson(res, 503, { error: 'Relevé des jetons indisponible.' });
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
      const mode = /^\/api\/dot-pc\/(hub)$/.exec(req.url)?.[1];
      if (!mode) return sendJson(res, 404, { error: 'Commande inconnue.' });
      try {
        // Libérer le fil côté téléphone avant que le Hub puisse l'ouvrir.
        if (slots.has('phone'))
          for (let i = 0; i < 20 && (await phone('release').catch(() => null))?.data?.occupe; i++)
            await new Promise((ok) => setTimeout(ok, 1000));
        const session = await start(mode, origin);
        return sendJson(res, 200, { ...session, simulation });
      } catch (e) {
        return sendJson(res, 409, {
          error: Object.hasOwn(causes, e?.reason ?? '')
            ? causes[e.reason]
            : mode === 'hub'
              ? 'Hub indisponible ou déjà ouvert. Vérifie les autres onglets NEXUS et réessaie.'
              : 'Dot est indisponible. Ferme la version autonome si elle est ouverte puis réessaie.',
        });
      }
    },
    close() {
      for (const t of releves || []) clearTimeout(t);
      for (const { child } of slots.values()) if (child.connected) child.disconnect();
    },
  };
}
