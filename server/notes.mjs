import { randomUUID } from 'node:crypto';
import { createBindings } from './liaisons-notes.mjs';
import { archiveTools, media } from './documents-notes.mjs';
import { panel } from './panneau-obsidian.mjs';
import { fail } from './coffre.mjs';
import { apercusEvents } from './apercus.mjs';

export const localNotes = (req) =>
  /^(?:127\.0\.0\.1|localhost):\d+$/i.test(req.headers.host || '') &&
  !Object.keys(req.headers).some((k) => /^(?:x-forwarded-|tailscale-|forwarded$)/.test(k));
const forbidden = () => fail('Commande de notes réservée au poste et au projet associés.', 403);
const user = (req, method) => {
  const h = req.headers;
  if (
    h['x-nexus-client'] ||
    h.authorization ||
    h['sec-fetch-site'] !== 'same-origin' ||
    (method === 'POST' && h.origin !== 'http://' + h.host)
  )
    throw forbidden();
};
const toolClient = (req) => {
  if (
    req.headers.origin ||
    req.headers['sec-fetch-site'] ||
    !req.headers['x-nexus-client'] ||
    req.headers.authorization
  )
    throw forbidden();
};

export function createNotes({ getPort, sendJson, readBodyJson }) {
  let bindings, extension;
  let queue = Promise.resolve();
  const tickets = new Map();
  const serial = (fn) => {
    const op = queue.then(fn);
    queue = op.catch(() => {});
    return op;
  };
  const load = async () => {
    if (!bindings) {
      bindings = createBindings(getPort());
      extension = panel(bindings);
    }
    return bindings.load();
  };
  const notify = () => apercusEvents.emit('change', { type: 'memoire-notes', bindings: true });
  async function disconnect(b) {
    extension.checkPassages(b.projectId, b.passages);
    const result = await bindings.disconnect(b);
    // Une révision obsolète ou un échec d'écriture ne doit perdre ni passage ni ticket.
    extension.clearPair(b.projectId);
    for (const [key, t] of tickets) if (!b.projectId || t.projectId === b.projectId) tickets.delete(key);
    notify();
    return result;
  }
  async function detach(id) {
    // Même si le coffre est hors ligne, l'ancienne liaison doit rester fermée.
    if (!(await load()) || !Object.hasOwn(bindings.folders, id)) return;
    await disconnect({ projectId: id, revision: bindings.revision });
  }
  // La lecture, la modification et l'enregistrement de la liste des projets
  // doivent rester ensemble dans la file du coffre. detach y est déjà exécuté.
  const withProjectChange = (fn) => serial(() => fn(detach));
  const guidance = (id) =>
    serial(async () => {
      if (!(await load()) || !Object.hasOwn(bindings.folders, id)) return '';
      try {
        return (await bindings.memory.guidance(id)).guide;
      } catch {
        return 'Mémoire Obsidian indisponible pour ce projet. N’utilise pas le coffre.';
      }
    });
  async function execute(req, method, url, b) {
    const match = url.pathname.match(/^\/api\/projects\/([\w-]+)\/obsidian$/);
    const route = match ? 'note' : url.pathname.slice('/api/notes/'.length);
    if (!['GET', 'POST'].includes(method)) throw forbidden();
    if (route === 'session' || route === 'outil') {
      if (method !== 'POST') throw forbidden();
      toolClient(req);
      if (!(await load())) throw forbidden();
      // Ticket éphémère, non enregistré, consommé par une seule commande.
      // L'identité du projet est dérivée du dossier, jamais d'un nom d'auteur.
      if (route === 'session') {
        for (const [key, t] of tickets) if (t.end < Date.now()) tickets.delete(key);
        if (tickets.size >= 128) throw fail('Trop de demandes simultanées.', 429);
        const binding = await bindings.scope(b.cwd, b.projectId);
        const ticket = randomUUID();
        tickets.set(ticket, { binding, projectId: b.projectId, cwd: b.cwd, end: Date.now() + 30000 });
        return { ticket };
      }
      const t = tickets.get(b.ticket);
      tickets.delete(b.ticket);
      if (
        !t ||
        t.end < Date.now() ||
        t.projectId !== b.projectId ||
        t.binding !== (await bindings.scope(t.cwd, t.projectId))
      )
        throw forbidden();
      return bindings.memory.tool(b);
    }
    if (['extension', 'associer'].includes(route)) {
      if (method !== 'POST' || req.headers['x-nexus-client'] || !(await load())) throw forbidden();
      return extension.act(route, b, req.headers.authorization);
    }
    user(req, method);
    const ready = await load();
    if (route === 'configuration' && method === 'GET') return bindings.info();
    if (route === 'relier' && method === 'POST') {
      const result = await bindings.connect(b);
      notify();
      return result;
    }
    if (!ready) throw forbidden();
    if (route === 'deconnecter' && method === 'POST') return disconnect(b);
    if (match) return bindings.memory.obsidian.request(match[1], method, url, b);
    if (route === 'boite' && method === 'GET') return extension.act(route, b);
    if (method !== 'POST') throw forbidden();
    if (route === 'memoire') return bindings.memory.policy(b);
    if (route === 'decision') return bindings.memory.decision(b);
    if (route === 'archiver' || route === 'attribuer' || route === 'fiche-decision') {
      const docs = archiveTools(bindings.disk, bindings.memory.obsidian, getPort());
      if (route === 'fiche-decision') return docs.decision(b);
      return route === 'archiver' ? docs.archive(b) : docs.assign(b);
    }
    if (['code', 'delier', 'passage'].includes(route)) return extension.act(route, b);
    throw fail('Commande inconnue.', 404);
  }
  async function handle(req, res, url) {
    if (!localNotes(req)) throw forbidden();
    const b = req.method === 'POST' ? await readBodyJson(req) : {};
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw fail('Demande invalide.');
    try {
      const attachment = url.pathname.match(/^\/api\/notes\/media\/([\w-]+)\/([\w.]+)$/);
      if (attachment) {
        user(req, req.method);
        if (req.method !== 'GET') throw forbidden();
        const { bytes, mime } = await serial(async () => {
          if (!(await load())) throw forbidden();
          return media(bindings.disk, attachment[1], attachment[2]);
        });
        res.writeHead(200, {
          'Content-Type': mime,
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'X-Content-Type-Options': 'nosniff',
        });
        return res.end(bytes);
      }
      res.setHeader('Cache-Control', 'no-store');
      return sendJson(res, 200, await serial(() => execute(req, req.method, url, b)));
    } catch (e) {
      if (e.statusCode) throw e;
      throw fail(
        'Coffre inaccessible. Vérifie le dossier et les autorisations. L’état et le journal restent disponibles.',
        409,
      );
    }
  }
  return {
    handle,
    guidance,
    withProjectChange,
    close: () =>
      serial(async () => {
        tickets.clear();
        extension?.clearPair();
        await bindings?.close();
      }),
  };
}
