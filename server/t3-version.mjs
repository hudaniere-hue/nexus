import path from 'node:path';

// Version posée par l’installateur et utilisée pour un Atelier neuf. Garder cette forme : le bouton « Mettre à jour » la
// lit sans l’exécuter. Tant qu’elle ne change pas, mettre NEXUS à jour ne change rien à T3 ni à Dot.
export const T3_VERSION = '0.1.16';

// Version proposée par installation/basculer-t3.mjs, sur décision de la personne seulement.
export const T3_CIBLE = '0.1.18';

/**
 * Versions que NEXUS sait piloter, avec le numéro de la dernière transformation de leur base.
 * Ajouter une ligne ici seulement après un passage complet de outils/banc-t3/banc.mjs.
 */
export const T3_SUPPORTEES = Object.freeze([
  Object.freeze({ version: '0.1.16', migration: 135 }),
  Object.freeze({ version: '0.1.18', migration: 185 }),
]);

/** Programme T3_CIBLE examiné : empreinte npm du lanceur et SHA-256 de t3. Archive officielle signée « T3 Tools Inc ». */
export const T3_EMPREINTES = Object.freeze({
  npm: 'sha512-7jGE8L5rCxCWah6BTGIokRDrneA1VL1w4cry8Tvb/kyMCYXuUmW5sURiNn2VYvtj/z3Gz/vSFL53VqtuShbpxg==',
  'win32-x64': 'd820eb0a3f40d17a4c58db69b031a4b2de05d9537e2225aa06a99a74cab8ef1e',
});

export const binaireT3 = (home, version = T3_VERSION) =>
  path.join(home, 'runtime', 'versions', version, process.platform === 'win32' ? 't3.exe' : 't3');
