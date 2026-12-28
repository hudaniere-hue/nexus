/**
 * Liaison de la page NEXUS avec l'iframe T3 (0.1.16 et 0.1.18).
 *
 * cibleAtelier() et l'événement window « nexus:cible-atelier » donnent la même
 * cible immuable { projectId, threadId, environmentId, projetT3, chemin } ou null.
 * projectId vient de /api/t3/affiche. Dans un fil T3 standard, projetT3 reste
 * vide si le serveur ne fournit pas son identifiant interne.
 *
 * capaciteAtelier() et « nexus:capacite-atelier » donnent le mode d'insertion
 * 'native', 'brouillon' (collage gardé sur /draft) ou 'copie' (action manuelle).
 * insererBrouillon({projectId, threadId, environmentId, texte}) rend {ok, code}.
 * 'ajoute' confirme l'insertion. 'cible', 'copie', 'taille', 'occupe' ou
 * 'champ' signalent un refus. Après 'incertain', vérifier le champ avant
 * tout nouvel essai. Aucun envoi, aucune copie automatique et aucune
 * seconde tentative en cas de silence.
 *
 * Le relais signale la route via nexus-t3. L'adaptation facultative annonce
 * nexus-atelier v1 « cible » au changement de fil et au moins toutes les 5 s.
 * Sur action de la personne uniquement, « conserver » et « projet » deviennent
 * « nexus:conserver » et « nexus:projet » dans NEXUS. La page demande ensuite
 * confirmation. Le pont ne consulte ni messages, ni pièces jointes, ni fichiers.
 */
import { api } from './api.mjs';

import { tourT3, messageT3, pieceT3 } from './atelier-identifiants.mjs';
const TTL = 10000;
const DELAI = 3300;
const ID = /^[a-z0-9][\w.:-]{0,119}$/i;
const FORMATS = ['markdown', 'html', 'svg', 'code', 'text'];
const MAX_OCTETS = 4 * 1024 * 1024;
const champs = ['type', 'version', 'action', 'threadId', 'environmentId', 'projetT3', 'chemin'];
const facultatifs = ['runId', 'messageId', 'attachmentId'];
const identifiant = (s) => typeof s === 'string' && ID.test(s);
const refus = (code) => ({ ok: false, code });
let liaison;

export function cibleAtelier() { return liaison?.lire() || null; }
export function capaciteAtelier() { return liaison?.mode() || 'copie'; }
export async function insererBrouillon(demande) {
  return liaison ? liaison.inserer(demande || {}) : refus('copie');
}

function route(d, env) {
  if (!identifiant(env) || typeof d.chemin !== 'string' || d.chemin.length > 800) return null;
  const m = d.chemin.match(/^\/([^/]+)\/([^/]+)$/);
  if (!m) return null;
  let espace, id;
  try { espace = decodeURIComponent(m[1]); id = decodeURIComponent(m[2]); } catch { return null; }
  if (!identifiant(id)) return null;
  if (espace === 'draft') {
    if (m[1] !== espace || !identifiant(d.projetT3) || !identifiant(d.threadId) || d.environmentId !== env) return null;
    return { chemin: d.chemin, threadId: d.threadId, environmentId: env, projetT3: d.projetT3 };
  }
  if (espace !== env) return null;
  return { chemin: d.chemin, threadId: id, environmentId: env, projetT3: '' };
}

function correspond(a, b) {
  return a && b && a.chemin === b.chemin && a.threadId === b.threadId && a.environmentId === b.environmentId
    && (!a.projetT3 || a.projetT3 === b.projetT3);
}

// Ne pas propager de lien signé, y compris une URL T3 relative ou échappée dans un attribut HTML.
function lienPrive(s) {
  const normalise = s.replace(/%25/gi, '%')
    .replace(/&amp;|&#0*38;|&#x0*26;|%26/gi, '&').replace(/&#0*63;|&#x0*3f;|%3f/gi, '?')
    .replace(/%3d|&#0*61;|&#x0*3d;/gi, '=').replace(/%2f|\\\/|\\u002f|&#0*47;|&#x0*2f;/gi, '/');
  return /\/api\/(?:assets|attachments\/upload)\/|[?&#](?:(?:x-amz-|x-goog-)?(?:signature|credential)|sig|token|access_token|auth|key-pair-id)=/i.test(normalise);
}

function valide(d, env) {
  if (d?.type !== 'nexus-atelier' || d.version !== 1 || !['cible', 'projet', 'conserver'].includes(d.action)) return false;
  const extra = d.action === 'conserver' ? ['format', 'titre', 'contenu', 'sourcePath'] : d.action === 'projet' ? ['section'] : [];
  const permis = [...champs, ...facultatifs, ...extra];
  if (Object.keys(d).some(k => !permis.includes(k) || (k !== 'version' && typeof d[k] !== 'string'))) return false;
  if (!identifiant(d.projetT3) || !correspond(route(d, env), d)
      || (d.runId && !tourT3(d.runId, d.threadId)) || (d.messageId && !messageT3(d.messageId))
      || (d.attachmentId && !pieceT3(d.attachmentId))) return false;
  if (d.action === 'projet') return ['etat', 'journal', 'consignes'].includes(d.section);
  if (d.action === 'cible') return true;
  if (!FORMATS.includes(d.format) || !d.contenu || d.contenu.length > MAX_OCTETS || !d.contenu.trim()
    || d.contenu.includes('\0') || new TextEncoder().encode(d.contenu).length > MAX_OCTETS) return false;
  const source = d.sourcePath || '', titre = d.titre || '';
  return source.length <= 260 && titre.length <= 260 && !/[\x00-\x1f\x7f]/.test(source + titre)
    && (!source || (!/[:?#]/.test(source) && source.split(/[\\/]/).every(p => p && p !== '.' && p !== '..')))
    && !lienPrive(source) && !lienPrive(titre) && !lienPrive(d.contenu);
}

// L'API privilégie le projet si les deux paramètres sont présents. Les vérifier
// séparément empêche une annonce native de substituer le projet d'un autre fil.
async function verifier(c, { projetSeul = false } = {}) {
  let timer;
  const demandes = [];
  if (!projetSeul && !c.chemin.startsWith('/draft/')) demandes.push(api.t3Affiche({ fil: c.threadId }));
  if (c.projetT3) demandes.push(api.t3Affiche({ projetT3: c.projetT3 }));
  try {
    const resultats = await Promise.race([
      Promise.all(demandes),
      new Promise(resolve => { timer = setTimeout(() => resolve([]), DELAI); }),
    ]);
    const r = resultats[0];
    if (!r || resultats.some(p => p.connu === false || p.projetId !== r.projetId
      || (c.projetT3 && p.projetT3 && p.projetT3 !== c.projetT3))) return null;
    return r;
  } finally { clearTimeout(timer); }
}

function ajouter(fenetre, origine, cible, mode, texte) {
  const { threadId, environmentId, projetT3, chemin } = cible;
  const msg = mode === 'native' ? { type: 'nexus-atelier', action: 'inserer' } : { type: 'nexus-notes-brouillon' };
  return new Promise(resolve => {
    const { port1, port2 } = new MessageChannel();
    const finir = (resultat) => {
      clearTimeout(timer);
      port1.close();
      resolve(resultat);
    };
    const timer = setTimeout(() => finir(refus('incertain')), DELAI);
    port1.onmessageerror = () => finir(refus('incertain'));
    port1.onmessage = ({ data }) => {
      if (typeof data?.ok !== 'boolean' || !identifiant(data.code) || data.ok !== (data.code === 'ajoute'))
        return finir(refus('incertain'));
      finir({ ok: data.ok, code: data.code });
    };
    try {
      fenetre.postMessage({ ...msg, version: 1, threadId, environmentId, projetT3, chemin, texte }, origine, [port2]);
    } catch { port2.close(); finir(refus('copie')); }
  });
}

/** Un seul cadre pour l'Atelier. t3.mjs lui transmet les événements MessageEvent intacts. */
export function brancherAtelier({ cadre, fenetre, visible, local, projetActif, afficher }) {
  liaison?.oublier();
  let page, annonce, cible = null, mode = 'copie', minuterie, insertion = false;
  const diffuser = (type, detail) => window.dispatchEvent(new CustomEvent(type, { detail }));
  const source = (e) => Boolean(e.source && e.source === fenetre() && cadre.origine && e.origin === cadre.origine);
  const ici = (p) => p && page === p && p.fenetre === fenetre() && p.origine === cadre.origine && cadre.pret
    && p.route.chemin === cadre.chemin && p.route.environmentId === cadre.environnement && !cadre.voulu && visible();

  function publier(suivante, capacite) {
    const change = cible !== suivante, nouvelle = mode !== capacite;
    cible = suivante;
    mode = capacite;
    if (change) diffuser('nexus:cible-atelier', cible);
    if (nouvelle || change) diffuser('nexus:capacite-atelier', mode);
  }

  function oublier() {
    clearTimeout(minuterie);
    page = annonce = null;
    publier(null, 'copie');
  }

  function lire() {
    const p = page;
    if (!p) return null;
    const now = Date.now();
    if (!ici(p) || p.fin <= now || p.fin - now > TTL || (p.cible && !local(p.cible.projectId))) { oublier(); return null; }
    if (p.natif && (p.natif.fin <= now || p.natif.fin - now > TTL)) p.natif = null;
    if (p.natif?.cible) publier(p.natif.cible, 'native');
    else if (p.cible) publier(p.cible, !p.adapte && p.route.chemin.startsWith('/draft/') ? 'brouillon' : 'copie');
    clearTimeout(minuterie);
    minuterie = setTimeout(lire, Math.min(p.fin, p.natif?.fin ?? Infinity) - now);
    return cible;
  }

  async function activer(p, d) {
    if (!correspond(p.route, d)) return;
    if (p.natif?.projetT3 === d.projetT3 && p.natif.fin > Date.now()) {
      p.natif.fin = Date.now() + TTL;
      lire();
      return;
    }
    const natif = { fin: Date.now() + TTL, projetT3: d.projetT3 };
    p.natif = natif;
    lire();
    await p.verification;
    if (!ici(p) || p.natif !== natif || !p.cible) return;
    const c = { ...p.cible, projetT3: d.projetT3 };
    // Le premier contrôle a déjà résolu le fil. Vérifier maintenant le projet annoncé.
    const verifie = p.cible.projetT3 ? p.cible.projetT3 === d.projetT3
      : (await verifier(c, { projetSeul: true }).catch(() => null))?.projetId === c.projectId;
    if (!ici(p) || p.natif !== natif) return;
    if (verifie) {
      p.adapte = true;
      natif.cible = Object.freeze(c);
    } else p.natif = null;
    lire();
  }

  async function suivre(e) {
    const d = e.data;
    const r = route(d, cadre.environnement);
    if (!r || (d.version !== undefined && d.version !== 1)) { oublier(); return; }
    if (ici(page) && correspond(page.route, r) && page.fin > Date.now()) {
      page.fin = Date.now() + TTL;
      lire();
      return;
    }
    const attend = annonce;
    oublier();
    const p = page = { route: r, fin: Date.now() + TTL, fenetre: e.source, origine: e.origin };
    if (!ici(p)) { oublier(); return; }
    p.verification = verifier(r).catch(() => null);
    lire();
    const infos = await p.verification;
    if (!ici(p) || p.fin <= Date.now()) return;
    if (!infos?.projetId || !local(infos.projetId)) {
      afficher('', infos?.nom || 'Projet inconnu');
      if (!infos) oublier();
      return;
    }
    const projetT3 = r.projetT3 || (identifiant(infos.projetT3) ? infos.projetT3 : '');
    p.cible = Object.freeze({ ...r, projetT3, projectId: infos.projetId });
    afficher(infos.projetId);
    lire();
    if (attend && !p.natif && attend.fin > Date.now() && attend.fenetre === e.source && attend.origine === e.origin) {
      return activer(p, attend.d);
    }
  }

  async function recevoir(e) {
    if (!source(e) || !visible() || !cadre.pret || cadre.voulu) return;
    if (e.data?.type === 'nexus-t3') return suivre(e);
    if (!valide(e.data, cadre.environnement)) return;
    const d = { ...e.data };
    const c = lire();
    if (d.action === 'cible') {
      if (page && correspond(page.route, d)) return activer(page, d);
      // Le routeur de T3 peut devancer de 500 ms la détection du relais.
      oublier();
      annonce = { d, fin: Date.now() + 2000, fenetre: e.source, origine: e.origin };
      e.source.postMessage({ type: 'nexus-redire' }, e.origin);
      return;
    }
    if (!c || mode !== 'native' || !correspond(c, d) || projetActif() !== c.projectId) return;
    await revalider(c);
    if (!actuelle(c)) return;
    diffuser('nexus:' + d.action, Object.freeze({ ...d, projectId: c.projectId }));
  }

  const actuelle = c => lire() === c && projetActif() === c.projectId;
  async function revalider(c) {
    const info = await verifier(c).catch(() => null);
    if (lire() === c && info?.projetId !== c.projectId) oublier();
  }

  async function inserer({ projectId, threadId, environmentId, projetT3, chemin, texte } = {}) {
    const c = lire(), p = page, capacite = mode;
    if (!c || c.projectId !== projectId || c.threadId !== threadId || c.environmentId !== environmentId
      || (projetT3 && c.projetT3 !== projetT3) || (chemin && c.chemin !== chemin)
      || projetActif() !== projectId) return refus('cible');
    if (mode === 'copie' || typeof MessageChannel === 'undefined') return refus('copie');
    if (typeof texte !== 'string' || !texte.trim() || texte.includes('\0') || texte.length > 48000) return refus('taille');
    if (insertion) return refus('occupe');
    insertion = true;
    try {
      await revalider(c);
      if (!actuelle(c) || mode !== capacite) return refus('cible');
      const retour = await ajouter(p.fenetre, p.origine, c, mode, texte);
      return actuelle(c) && mode === capacite ? retour : refus('incertain');
    } finally { insertion = false; }
  }

  liaison = { recevoir, source, oublier, lire, mode: () => { lire(); return mode; }, inserer };
  return liaison;
}
