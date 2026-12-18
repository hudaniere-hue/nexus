// Notifications facultatives. La clé privée et les adresses de livraison ne sortent pas du service.
// Même chiffrée, une alerte ne contient ni texte, ni nom de projet, ni identifiant NEXUS.
import { ECDH, createHash } from 'node:crypto';
import { scope } from './policy.mjs';
import { fail } from './codex.mjs';
const rules = new Map([
  ['web.push.apple.com', /^\/[a-zA-Z0-9._~%+\/=-]{8,3000}$/],
  ['fcm.googleapis.com', /^\/(?:fcm\/send|wp)\/[a-zA-Z0-9._~%+:\/=-]{8,3000}$/],
  ['updates.push.services.mozilla.com', /^\/wpush\/v[12]\/[a-zA-Z0-9._~%+:\/=-]{8,3000}$/],
]);
const bad = () => {
  throw fail('Abonnement mobile non reconnu.', 400);
};
const digest = (endpoint) => createHash('sha256').update(endpoint).digest('hex');
function bytes(value, size) {
  if (typeof value !== 'string' || value.length > 100 || !/^[a-zA-Z0-9_-]+$/.test(value)) bad();
  const raw = Buffer.from(value, 'base64url');
  if (raw.length !== size || raw.toString('base64url') !== value) bad();
  return raw;
}
export function subscription(value) {
  try {
    if (typeof value?.endpoint !== 'string' || value.endpoint.length > 3200) bad();
    const endpoint = value.endpoint,
      uri = new URL(endpoint);
    if (
      uri.protocol !== 'https:' ||
      uri.href !== endpoint ||
      uri.username ||
      uri.password ||
      uri.port ||
      uri.search ||
      uri.hash ||
      !rules.get(uri.hostname)?.test(uri.pathname)
    )
      bad();
    const { p256dh, auth } = value.keys;
    bytes(auth, 16);
    const pub = bytes(p256dh, 65);
    if (pub[0] !== 4 || !ECDH.convertKey(pub, 'prime256v1').equals(pub)) bad();
    return { endpoint, keys: { p256dh, auth } };
  } catch {
    bad();
  }
}
export function mobileAlerts({ store, now, resources, library, change, transport = fetch }) {
  let last = store.state.events[0]?.id,
    work = null,
    again = false,
    closed = false;
  const s = () => store.state.settings;
  const allowed = () =>
    s().pushEnabled && s().remote && s().enabled && !s().paused && !scope(s(), '', now()).localOnly;
  const check = () => {
    if (!allowed() || closed || !store.state.delivery)
      throw fail('Active les alertes mobiles et l’accès distant depuis le PC.', 403);
  };
  const info = (remote) => ({
    pushEnabled: !!allowed(),
    ...(allowed() ? { pushKey: store.state.delivery?.keys.publicKey || '' } : {}),
    ...(!remote
      ? {
          pushCount: store.state.delivery?.devices.length || 0,
          pushReady: library.ready('web-push'),
          pushError: store.state.delivery?.warning || '',
        }
      : {}),
  });
  function configure(next) {
    if (!next.settings.remote || !next.settings.pushEnabled) {
      next.settings.pushEnabled = false;
      next.settings.pushContact = '';
      delete next.delivery;
      return;
    }
    if (!/^[a-z0-9._+-]{1,70}@[a-z0-9.-]{1,180}\.[a-z]{2,40}$/i.test(next.settings.pushContact))
      throw fail('Un courriel de contact valide est requis pour Web Push.');
    if (!next.delivery) next.delivery = { keys: library.load('web-push').generateVAPIDKeys(), devices: [] };
    if (next.settings.pushContact !== s().pushContact) next.delivery.warning = '';
  }
  function register({ op, device }, remote) {
    if (op === 'clear' && !remote) {
      change((n) => {
        if (n.delivery) n.delivery = { keys: library.load('web-push').generateVAPIDKeys(), devices: [] };
      });
      return { ok: true };
    }
    check();
    const selected = subscription(device);
    if (!['add', 'remove'].includes(op)) bad();
    change((n) => {
      n.delivery.devices = n.delivery.devices.filter((x) => x.endpoint !== selected.endpoint);
      if (op === 'add') {
        if (n.delivery.devices.length >= 8)
          throw fail('Huit appareils déjà enregistrés. Retire les anciens depuis le PC.', 409);
        n.delivery.devices.push(selected);
      }
      n.delivery.warning = '';
    });
    return { ok: true };
  }
  async function deliver() {
    while (again && !closed) {
      again = false;
      const event = store.state.events[0];
      if (!event || event.id === last) continue;
      last = event.id;
      if (
        !allowed() ||
        !store.state.delivery?.devices.length ||
        event.private ||
        !['task', 'attention'].includes(event.kind)
      )
        continue;
      const quiet = () => {
        const r = scope(s(), event.projectId, now());
        return (
          !allowed() ||
          closed ||
          s().quietUntil > +now() ||
          r.confidential ||
          ['gaming', 'night'].includes(r.profile)
        );
      };
      if (quiet() || (await resources.gpu(s()).catch(() => ({ game: true }))).game || quiet()) continue;
      const config = store.state.delivery;
      if (!config) continue;
      const lib = library.load('web-push'),
        expired = new Set();
      let issue = false;
      for (const entry of config.devices) {
        if (quiet() || store.state.delivery?.keys.publicKey !== config.keys.publicKey) break;
        if (!store.state.delivery.devices.some((i) => i.endpoint === entry.endpoint)) continue;
        try {
          const item = subscription(entry);
          const req = lib.generateRequestDetails(item, JSON.stringify({ type: 'dot' }), {
            TTL: 600,
            urgency: 'normal',
            contentEncoding: 'aes128gcm',
            vapidDetails: { ...config.keys, subject: 'mailto:' + s().pushContact },
          });
          const r = await transport(item.endpoint, {
            method: 'POST',
            headers: req.headers,
            body: req.body,
            redirect: 'error',
            signal: AbortSignal.timeout(9000),
          });
          await r.body?.cancel().catch(() => {});
          if ([404, 410].includes(r.status)) expired.add(digest(item.endpoint));
          else if (!r.ok) issue = true;
        } catch {
          issue = true;
        }
      }
      const warning = issue ? 'Une livraison a échoué. Vérifie le réseau et les abonnements.' : '';
      if (
        !closed &&
        store.state.delivery?.keys.publicKey === config.keys.publicKey &&
        (expired.size || warning !== (store.state.delivery.warning || ''))
      ) {
        change((n) => {
          n.delivery.warning = warning;
          n.delivery.devices = n.delivery.devices.filter((item) => !expired.has(digest(item.endpoint)));
        });
      }
    }
  }
  function update() {
    if (closed || !allowed() || !store.state.delivery?.devices.length) return;
    const event = store.state.events[0];
    if (!event || event.id === last) return;
    again = true;
    if (!work)
      work = deliver()
        .catch(() => {})
        .finally(() => {
          work = null;
          if (again) update();
        });
  }
  return {
    info,
    configure,
    register,
    update,
    wait: () => work,
    close: () => {
      closed = true;
      return work;
    },
  };
}
