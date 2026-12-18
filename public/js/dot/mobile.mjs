import { escapeHtml as esc } from '../markdown.mjs';
import { input, button, toggle } from './render.mjs';
const marker = 'nexus.dot.push';
export const registered = () => {
  try {
    return localStorage.getItem(marker) === '1';
  } catch {
    return false;
  }
};
export function mobileForm(d) {
  const { pushReady, pushError, pushCount, pushEnabled } = d.mobile || {};
  const s = d.settings;
  const support =
    globalThis.isSecureContext &&
    'Notification' in globalThis &&
    'serviceWorker' in navigator &&
    'PushManager' in globalThis;
  return `${
    d.remote
      ? ''
      : `<form class="dn-form dn-card" data-form="mobile">
 <h3>Alertes à distance</h3>
 <p>Les rappels et alertes non privés peuvent déclencher une notification générique. Aucun texte de discussion ni nom de projet ne figure dans l’envoi. Les profils Nuit et Gaming ainsi que la pause coupent ces envois.</p>
 ${
   s.remote && pushReady
     ? `${toggle('pushEnabled', 'Accepter les abonnements de mes appareils', s.pushEnabled)}
 ${input('pushContact', 'Courriel de contact Web Push', s.pushContact || '', 'type="email" autocomplete="off" maxlength="260"')}
 <small>Ce courriel est communiqué au service de notifications du navigateur pour identifier l’émetteur. Chaque appareil doit aussi accepter les notifications. Le retrait de l’accès distant efface les abonnements sur le PC.</small><button class="dn-btn dn-primary" type="submit">Enregistrer</button>`
     : `<p>${!s.remote ? 'Active d’abord l’accès distant sous Autorisations.' : 'Installe les extensions de Dot sur le PC.'}</p>`
 }
 <small>Appareils enregistrés · ${Number(pushCount) || 0} ${esc(pushError || '')}</small>
 ${pushCount ? button('push-clear', 'Retirer tous les appareils', '', 'dn-text') : ''}</form>`
  }
 <div class="dn-card"><h3>Cet appareil</h3>
 <p>Sur iPhone, ajoute NEXUS à l’écran d’accueil et ouvre cette icône avant d’activer les alertes. Le PC doit rester allumé.</p>
 ${pushEnabled ? (support ? button('push-add', registered() ? 'Renouveler les alertes' : 'Activer sur cet appareil', '', 'dn-primary') : '<p>Les notifications Web Push ne sont pas disponibles ici.</p>') : '<small>Alertes désactivées sur le PC ou profil local actif.</small>'}
 ${registered() ? button('push-remove', 'Désactiver sur cet appareil', '', 'dn-text') : ''}</div>`;
}
const decode = (x) =>
  Uint8Array.from(
    atob(
      x
        .replaceAll('-', '+')
        .replaceAll('_', '/')
        .padEnd(Math.ceil(x.length / 4) * 4, '='),
    ),
    (c) => c.charCodeAt(0),
  );
export async function registerMobile(op, d, post) {
  if (op === 'clear') {
    if (!d.remote && window.confirm('Retirer les abonnements de tous les appareils ?'))
      await post('push', { op });
    else return;
    localStorage.removeItem(marker);
    return;
  }
  if (op === 'add' && (!d.mobile?.pushKey || (await Notification.requestPermission()) !== 'granted'))
    throw new Error('Notifications non autorisées sur cet appareil.');
  if (!['add', 'remove'].includes(op)) return;
  const reg = await navigator.serviceWorker.register('/dot-sw.js', { scope: '/', updateViaCache: 'none' });
  await navigator.serviceWorker.ready;
  let item = await reg.pushManager.getSubscription();
  if (op === 'remove') {
    if (item) {
      if (d.mobile?.pushEnabled) await post('push', { op, device: item.toJSON() });
      await item.unsubscribe();
    }
    localStorage.removeItem(marker);
    return;
  }
  const key = decode(d.mobile.pushKey);
  if (item && String(new Uint8Array(item.options.applicationServerKey)) !== String(key)) {
    await item.unsubscribe();
    item = null;
  }
  const subscription =
    item || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
  try {
    await post('push', { op, device: subscription.toJSON() });
  } catch (e) {
    if (!item) await subscription.unsubscribe();
    throw e;
  }
  localStorage.setItem(marker, '1');
}
