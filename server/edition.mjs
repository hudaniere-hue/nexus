/**
 * Projet réglé « édition : aucune » : même règle partout. Les fils la suivent déjà ; ici, les missions, duels et relais.
 * Un duel ou une IA qui passe par l'API peut ne donner qu'un dossier : le projet est aussi reconnu par ce dossier.
 */
import path from 'node:path';

/** Un dossier écrit autrement (barres, majuscules, « .. ») reste le même dossier. */
const norme = (p) => (p ? path.posix.normalize(String(p).trim().replaceAll('\\', '/')) : '').replace(/\/$/, '').toLowerCase();
const dans = (dossier, racine) => Boolean(racine) && (dossier === racine || dossier.startsWith(racine + '/'));

/** `lieux` : [{ node, cwd }] où l'IA travaillera. Rend le projet fermé concerné, ou null. */
export function projetFerme(projects, { projectId = '', lieux = [] } = {}) {
  return projects.find((p) => p.editPolicy === 'none' && (p.id === projectId || lieux.some(({ node, cwd }) =>
    (p.nodeId || 'local') === (node?.id || 'local') && dans(norme(cwd || node?.defaultCwd), norme(p.path))))) || null;
}

/** Lève une erreur 403 si la demande pourrait modifier un projet fermé. `accords` : « Demander mon accord » actif. */
export function refuserEcriture(projects, { mode, accords = false, ...cible }) {
  if (mode === 'plan' && !accords) return;
  const p = projetFerme(projects, cible);
  if (p) throw Object.assign(new Error(`Le projet « ${p.name} » est réglé « édition : aucune » : choisis la lecture seule, ou change ce réglage dans sa fiche.`), { statusCode: 403 });
}
