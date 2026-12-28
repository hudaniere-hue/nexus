/**
 * Textes commencés, gardés dans CE navigateur jusqu'à leur envoi : ils survivent à F5, à la fermeture et à une mise à jour.
 * Jamais gardés : fichiers joints (seul leur nom l'est), droits, accords, machine choisie. Rien n'est envoyé au serveur.
 * Plusieurs onglets : un onglet n'écrit que ce qu'il a changé lui-même. Un texte non repris est oublié après 30 jours.
 */
const CLE = 'nexus.brouillons.v1';
const DUREE_MS = 30 * 24 * 3600 * 1000;
const MAX_UN = 200_000;
const MAX_TOUT = 3_000_000;

const sources = new Map();
const connus = new Map(); // clé → JSON lu ou écrit par cet onglet

const stock = () => { try { return globalThis.localStorage || null; } catch { return null; } };
const cleDe = (nom, id) => nom + ':' + (id || '-');

function lireTout(ls) {
  try {
    const lu = JSON.parse(ls.getItem(CLE) || '{}');
    if (!lu || typeof lu !== 'object' || Array.isArray(lu)) return {};
    const limite = Date.now() - DUREE_MS;
    return Object.fromEntries(Object.entries(lu).filter(([, x]) => x && typeof x === 'object' && Number(x.le) > limite && x.v && typeof x.v === 'object'));
  } catch { return {}; }
}

/** Texte gardé pour cet écran, ou null. */
export function retrouver(nom, id) {
  const ls = stock();
  const x = ls && lireTout(ls)[cleDe(nom, id)];
  if (!x) return null;
  connus.set(cleDe(nom, id), JSON.stringify(x.v));
  return x.v;
}

/** Tous les textes gardés pour cet écran : [[id, valeur]]. */
export function retrouverTous(nom) {
  const ls = stock();
  if (!ls) return [];
  return Object.keys(lireTout(ls)).filter((k) => k.startsWith(nom + ':')).map((k) => {
    const id = k.slice(nom.length + 1);
    return [id === '-' ? '' : id, retrouver(nom, id)];
  });
}

/** Noms et identifiants seulement, pour annoncer ce qui a été retrouvé. */
export function inventaire() {
  const ls = stock();
  return ls ? Object.keys(lireTout(ls)).map((k) => { const i = k.indexOf(':'); return { nom: k.slice(0, i), id: k.slice(i + 1) === '-' ? '' : k.slice(i + 1) }; }) : [];
}

/**
 * Un écran déclare ce qu'il tient : `lire()` rend [[id, valeur | null]], null = plus rien à garder.
 * `absentGarde` : un id qui n'est plus tenu reste gardé (l'écran a été vidé sans enregistrement).
 */
export function garder(nom, lire, { absentGarde = false } = {}) {
  sources.set(nom, { lire, absentGarde });
}

/** Écrit ce qui a changé. Rend false si un texte n'a pas pu être gardé : la page doit alors prévenir avant de partir. */
export function enregistrer() {
  const ls = stock();
  if (!ls) return false;
  const changements = new Map();
  let complet = true;
  for (const [nom, { lire, absentGarde }] of sources) {
    let tenus;
    try { tenus = [...lire()]; } catch { complet = false; continue; }
    const vus = new Set();
    for (const [id, valeur] of tenus) {
      const k = cleDe(nom, id);
      vus.add(k);
      const json = valeur ? JSON.stringify(valeur) : '';
      if (json.length > MAX_UN) { complet = false; continue; }
      if (json !== (connus.get(k) || '')) changements.set(k, json);
    }
    if (!absentGarde) for (const k of connus.keys()) if (k.startsWith(nom + ':') && !vus.has(k) && connus.get(k)) changements.set(k, '');
  }
  if (!changements.size) return complet;
  const tout = lireTout(ls);
  for (const [k, json] of changements) {
    if (json) tout[k] = { le: Date.now(), v: JSON.parse(json) };
    else delete tout[k];
  }
  try {
    const texte = JSON.stringify(tout);
    if (texte.length > MAX_TOUT) return false;
    if (Object.keys(tout).length) ls.setItem(CLE, texte); else ls.removeItem(CLE);
  } catch { return false; } // navigation privée ou espace plein
  for (const [k, json] of changements) { if (json) connus.set(k, json); else connus.delete(k); }
  return complet;
}

/** Garde régulièrement, et tout de suite quand la page se cache ou se ferme. */
export function demarrerGarde() {
  setInterval(enregistrer, 1500);
  window.addEventListener('pagehide', enregistrer);
  document.addEventListener('visibilitychange', () => { if (document.hidden) enregistrer(); });
}

export function viderPourTests() { sources.clear(); connus.clear(); }
