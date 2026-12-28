import { escapeHtml } from './markdown.mjs';

// Le nombre d’éditions borne aussi la mémoire de la trace de Myers. Les indices
// dans une séquence tiennent dans un Int16 (lignes ou mots d’une seule ligne).
const MAX_LIGNES = 6_000;
const MAX_TEXTE = 320_000;
const MAX_EDITS = 768;

function correspondances(a, b, limite) {
  const trace = [];
  const v = new Int16Array(2 * limite + 3);
  const milieu = limite + 1;
  for (let d = 0; d <= limite; d++) {
    for (let k = milieu - d; k <= milieu + d; k += 2) {
      const ajout = k === milieu - d || (k < milieu + d && v[k - 1] < v[k + 1]);
      let x = ajout ? v[k + 1] : v[k - 1] + 1;
      let y = x - (k - milieu);
      while (x < a.length && y < b.length && a[x] === b[y]) { x++; y++; }
      v[k] = x;
      if (x < a.length || y < b.length) continue;

      // Remonter les diagonales communes, de la fin vers le début.
      const paires = [];
      while (d > 0) {
        const precedent = trace[d - 1];
        const diag = milieu + x - y;
        const descend = diag === milieu - d || (diag < milieu + d && precedent[diag - 1] < precedent[diag + 1]);
        const origine = diag + (descend ? 1 : -1);
        const px = precedent[origine];
        const py = px - (origine - milieu);
        while (x > px && y > py) paires.push([--x, --y]);
        x = px; y = py;
        d--;
      }
      while (x > 0 && y > 0) paires.push([--x, --y]);
      return paires.reverse();
    }
    trace.push(v.slice());
  }
  return null;
}

function lignes(texte) {
  if (texte.length > MAX_TEXTE) return null;
  const liste = texte ? texte.split('\n', MAX_LIGNES + 1) : [];
  return liste.length <= MAX_LIGNES && liste.every(l => l.length <= 8_000) ? liste : null;
}

export function renduBorne(texte) {
  return lignes(texte) !== null;
}

// Un fichier minifié ou des millions de sauts de ligne ne doivent pas créer
// autant de nœuds DOM. Chercher le premier changement dans le texte entier.
function extrait(a, b) {
  let index = 0, ligne = 1, debut = 0;
  while (index < a.length && a[index] === b[index]) {
    if (a[index] === '\n') { ligne++; debut = index + 1; }
    index++;
  }
  const identique = a === b;
  const position = identique ? 0 : index;
  const numero = identique ? 1 : ligne;
  const gauche = identique ? 0 : Math.max(debut, index - 130);
  const couper = (s) => {
    if (position === s.length && gauche === position && !s.endsWith('\n')) return [];
    const tronque = position + 800 < s.length;
    return ((gauche > debut ? '…' : '') + s.slice(gauche, position + 800) + (tronque ? '…' : '')).split('\n', 6);
  };
  const avant = couper(a), apres = couper(b);
  const rows = Array.from({ length: Math.max(avant.length, apres.length) }, (_, i) => ({
    avant: avant[i] == null ? null : { ligne: numero + i, texte: avant[i] },
    apres: apres[i] == null ? null : { ligne: numero + i, texte: apres[i] },
    change: avant[i] !== apres[i],
  }));
  const avis = identique ? 'Les textes sont identiques. Seul le début est affiché.'
    : `Comparaison partielle · Premier écart à la ligne ${ligne}, colonne ${index - debut + 1}. Extrait limité pour garder la lecture fluide.`;
  return { rows, avis, identique };
}

export function diffLignes(avant, apres) {
  const a = String(avant ?? '').replace(/\r\n?/g, '\n');
  const b = String(apres ?? '').replace(/\r\n?/g, '\n');
  const gauche = lignes(a), droite = lignes(b);
  if (!gauche || !droite) return extrait(a, b);
  const paires = correspondances(gauche, droite, MAX_EDITS);
  if (!paires) return extrait(a, b);

  const rows = [];
  let i = 0, j = 0;
  for (const [x, y] of [...paires, [gauche.length, droite.length]]) {
    while (i < x || j < y) {
      rows.push({
        avant: i < x ? { ligne: i + 1, texte: gauche[i++] } : null,
        apres: j < y ? { ligne: j + 1, texte: droite[j++] } : null,
        change: true,
      });
    }
    if (x < gauche.length) {
      rows.push({
        avant: { ligne: i + 1, texte: gauche[i++] },
        apres: { ligne: j + 1, texte: droite[j++] },
        change: false,
      });
    }
  }
  return { rows, identique: a === b, ajouts: droite.length - paires.length, suppressions: gauche.length - paires.length };
}

// Conserver les espaces, accents, signes et symboles. Les deux chaînes sont
// toujours échappées, y compris les fragments inchangés et les replis.
export function diffMots(avant, apres) {
  const marquer = (s, tag) => s ? `<${tag}>${escapeHtml(s)}</${tag}>` : '';
  const tout = () => [marquer(avant, 'del'), marquer(apres, 'ins')];
  if (!avant || !apres || avant.length + apres.length > 4_000) return tout();
  const mots = (s) => s.match(/[\p{L}\p{M}\p{N}_]+|\s+|./gu) || [];
  const a = mots(avant), b = mots(apres);
  const paires = correspondances(a, b, 80);
  if (!paires) return tout();
  let i = 0, j = 0, ancien = '', nouveau = '';
  for (const [x, y] of [...paires, [a.length, b.length]]) {
    ancien += marquer(a.slice(i, x).join(''), 'del');
    nouveau += marquer(b.slice(j, y).join(''), 'ins');
    if (x < a.length) {
      const commun = escapeHtml(a[x]);
      ancien += commun;
      nouveau += commun;
    }
    i = x + 1; j = y + 1;
  }
  return [ancien, nouveau];
}
