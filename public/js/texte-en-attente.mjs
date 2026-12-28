/**
 * Textes saisis dans la page, pas encore envoyés ni enregistrés. Ils sont gardés dans ce navigateur (brouillons-gardes.mjs).
 * Ce module dit ce qui serait quand même perdu en rechargeant : fichiers joints, ou tout si le navigateur refuse de garder.
 * Chaque écran déclare ce qu'il tient. Seuls des libellés circulent ici, jamais le texte.
 */
import { occupied } from './brouillons.mjs';
import { enregistrer } from './brouillons-gardes.mjs';

const sources = new Set();
const pertes = new Set();
const declarer = (ou, lire) => { ou.add(lire); return () => ou.delete(lire); };

/** `lire` rend une liste de libellés, vide si rien n'est en attente. */
export const declarerTextes = (lire) => declarer(sources, lire);
/** Ce qui ne peut jamais être gardé (fichiers joints). */
export const declarerPertes = (lire) => declarer(pertes, lire);

/** Ce qu'un rechargement effacerait. */
export function textesEnAttente() {
  const vus = [];
  for (const lire of enregistrer() ? pertes : [...sources, ...pertes]) {
    try { vus.push(...lire()); } catch { /* un écran en cours de changement n'empêche pas les autres */ }
  }
  return [...new Set(vus)];
}

const demandes = (ui) => { const { simple = new Map(), advanced = new Map() } = ui.requestDrafts || {}; return [...simple.values(), ...advanced.values()]; };

/** Demandes, réponses dans les fils et fiches de projet : l'état commun de la page. */
export function textesDesFormulaires(ui) {
  return [
    demandes(ui).some(occupied) && 'une demande',
    [...(ui.threadReplies?.values() || [])].some((t) => t?.trim()) && 'une réponse dans un fil',
    Object.values(ui.projectFiches || {}).some((f) => f.draft && f.server && (f.draft.journalText?.trim()
      || f.draft.etat !== (f.server.state.etatVide && !f.server.state.etat ? f.server.state.modele : f.server.state.etat))) && 'l’état ou le journal d’un projet',
  ].filter(Boolean);
}

export const fichiersDesFormulaires = (ui) => (demandes(ui).some((d) => d.pieces?.files?.length) ? ['les fichiers joints d’une demande'] : []);

export function garderLesTextes() {
  window.addEventListener('beforeunload', (e) => {
    if (!textesEnAttente().length) return;
    e.preventDefault();
    e.returnValue = '';
  });
}
