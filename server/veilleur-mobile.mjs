/**
 * Alertes du veilleur sur le téléphone, par Web Push (Apple, Google ou Mozilla selon l'appareil).
 * Le message est chiffré et ne contient qu'une catégorie et un nombre : ni projet, ni agent, ni texte.
 * Les clés et les adresses d'appareil restent dans data/.local/veilleur/mobile.json.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { subscription } from './dot/push.mjs';

// Contact exigé par la norme. Adresse d'exemple réservée : aucune donnée personnelle n'est transmise.
const CONTACT = 'https://example.com/';
const MAX = 4;
const erreur = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const cle = (endpoint) => createHash('sha256').update(endpoint).digest('hex').slice(0, 16);

export function alertesMobiles({ fichier, ecrire, charger, transport = fetch, maintenant = () => new Date() }) {
  let etat = null;
  let file = Promise.resolve();
  const seul = (fn) => {
    const op = file.then(fn);
    file = op.catch(() => {});
    return op;
  };
  async function lire() {
    if (etat) return etat;
    try {
      const lu = JSON.parse(await fs.readFile(fichier, 'utf8'));
      if (lu?.schema !== 1 || !lu.cles?.publicKey || !Array.isArray(lu.appareils)) throw erreur('Réglages du téléphone illisibles sur le Mac.', 503);
      etat = lu;
    } catch (e) {
      if (e.code !== 'ENOENT') throw e.statusCode ? e : erreur('Réglages du téléphone illisibles sur le Mac.', 503);
      etat = { schema: 1, cles: null, appareils: [] };
    }
    return etat;
  }
  async function garder(suivant) {
    await ecrire(fichier, suivant);
    etat = suivant;
  }
  const info = () => seul(async () => {
    let e = await lire();
    // Clés créées à la première visite. Les changer obligerait à réactiver chaque appareil.
    if (!e.cles) {
      await garder({ ...e, cles: charger().generateVAPIDKeys() });
      e = etat;
    }
    return { cle: e.cles.publicKey, appareils: e.appareils.map((a) => a.id) };
  });
  const abonner = ({ appareil }) => seul(async () => {
    const choisi = subscription(appareil);
    const e = await lire();
    if (!e.cles) throw erreur('Recharge la page avant d’activer les alertes.', 409);
    const id = cle(choisi.endpoint);
    const autres = e.appareils.filter((a) => a.id !== id);
    if (autres.length >= MAX) throw erreur('Quatre appareils sont déjà reliés. Retire un ancien appareil.', 409);
    await garder({ ...e, appareils: [...autres, { id, depuis: maintenant().toISOString(), ...choisi }] });
    return { id };
  });
  const retirer = ({ id }) => seul(async () => {
    const e = await lire();
    await garder({ ...e, appareils: e.appareils.filter((a) => a.id !== id) });
    return { retire: true };
  });
  /** Rend le nombre d'appareils joints. Un appareil désabonné par le téléphone est oublié. */
  const pousser = ({ categorie, n = 1, id = '' }) => seul(async () => {
    const e = await lire();
    const cibles = e.appareils.filter((a) => !id || a.id === id);
    if (!cibles.length) return 0;
    const lib = charger();
    const partis = new Set();
    let joints = 0;
    for (const a of cibles) {
      try {
        const envoi = lib.generateRequestDetails({ endpoint: a.endpoint, keys: a.keys }, JSON.stringify({ categorie, n }), {
          TTL: 4 * 3600, urgency: 'high', contentEncoding: 'aes128gcm', vapidDetails: { ...e.cles, subject: CONTACT },
        });
        const r = await transport(a.endpoint, { method: 'POST', headers: envoi.headers, body: envoi.body, redirect: 'error', signal: AbortSignal.timeout(9000) });
        await r.body?.cancel().catch(() => {});
        if (r.ok) joints++;
        else if ([404, 410].includes(r.status)) partis.add(a.id);
        else console.warn('[Veilleur] Alerte téléphone refusée, code ' + r.status);
      } catch {
        console.warn('[Veilleur] Alerte téléphone non envoyée.');
      }
    }
    if (partis.size) await garder({ ...e, appareils: e.appareils.filter((a) => !partis.has(a.id)) });
    return joints;
  });
  return { info, abonner, retirer, pousser };
}
