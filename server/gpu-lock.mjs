/**
 * Verrou de la carte graphique entre l'IA locale de texte et la création d'images (version 1.9.0, fiche B4b).
 *
 * Les deux ne tiennent pas ensemble dans la mémoire de la carte (16 Go) : une réponse de l'IA locale en cours
 * empêche de lancer une image, et une image en cours (ou un entraînement) empêche l'IA locale de partir
 * (voir runner.mjs et images.mjs). Module à part pour éviter que runner et images s'importent l'un l'autre.
 */
let localTextRuns = 0;

/** Une réponse de l'IA locale commence (+1) ou se termine (-1). */
export function markLocalText(delta) {
  localTextRuns = Math.max(0, localTextRuns + (delta > 0 ? 1 : -1));
}

/** L'IA locale de texte est-elle en train de répondre ? */
export function localTextRunning() {
  return localTextRuns > 0;
}

/**
 * Version 1.11.0 (fiche B5) : travail de fond qui occupe la carte (`"carte": true`), tenu par fonds.mjs.
 * Libellé du travail, ou '' s'il n'y en a pas.
 */
let fondCarteLabel = '';
export function setFondCarte(label) {
  fondCarteLabel = String(label || '');
}
export function fondCarteRunning() {
  return fondCarteLabel;
}

/** Tests seulement. */
export function resetGpuLockForTests() {
  localTextRuns = 0;
  fondCarteLabel = '';
}
