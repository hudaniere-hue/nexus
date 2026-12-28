/**
 * Recherche commune de Ctrl+K : fils T3, échanges IA, livrables et demandes passées, en une fois.
 * Lecture seule. Une source en panne ou trop lente n'empêche pas les autres : son nom est rendu dans `indisponibles`.
 */
import { listApercus, readApercuBuffer } from './apercus.mjs';
import { runHistory } from './historique.mjs';
import { searchThreads } from './threads.mjs';

const PAR_SOURCE = 6;
const LIVRABLES_LUS = 100;
const TAILLE_LUE = 256 * 1024;
const TEXTES = new Set(['markdown', 'html', 'text', 'code']);

const plier = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const mots = (q) => plier(q).split(/\s+/).filter(Boolean);
const contient = (texte, termes) => { const t = plier(texte); return termes.every((m) => t.includes(m)); };

/** Quelques mots autour du premier terme trouvé. `plie` a la même longueur que `texte` dans l'immense majorité des cas. */
function extrait(texte, terme) {
  const net = texte.replace(/\s+/g, ' ').trim().normalize('NFC');
  const at = plier(net).indexOf(terme);
  if (at < 0) return '';
  const de = Math.max(0, at - 40), a = Math.min(net.length, at + terme.length + 80);
  return (de ? '… ' : '') + net.slice(de, a).trim() + (a < net.length ? ' …' : '');
}

const contenus = new Map(); // id → { version, texte } ; relu seulement quand le livrable change
async function texteDe(doc) {
  const version = doc.majLe || doc.creeLe || '';
  const deja = contenus.get(doc.id);
  if (deja?.version === version) return deja.texte;
  const { buffer } = await readApercuBuffer(doc.id);
  let texte = buffer.length > TAILLE_LUE ? '' : buffer.toString('utf8');
  if (doc.format === 'html') texte = texte.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ');
  contenus.delete(doc.id);
  contenus.set(doc.id, { version, texte });
  if (contenus.size > LIVRABLES_LUS) contenus.delete(contenus.keys().next().value);
  return texte;
}

async function livrables(termes, nomProjet) {
  const { apercus } = await listApercus({ limit: 200, latest: true, compact: true });
  const trouves = [];
  for (const [i, d] of apercus.entries()) {
    if (trouves.length === PAR_SOURCE) break;
    const projet = nomProjet(d.projectId);
    let passage = '';
    if (!contient([d.titre, d.resume, d.auteur, projet].join(' '), termes)) {
      if (i >= LIVRABLES_LUS || !TEXTES.has(d.format)) continue;
      const texte = await texteDe(d).catch(() => '');
      if (!contient(texte, termes)) continue;
      passage = extrait(texte, termes[0]);
    }
    trouves.push({ type: 'livrable', id: d.id, titre: d.titre, projetId: d.projectId || '', projet, extrait: passage, date: d.majLe || d.creeLe || '' });
  }
  return trouves;
}

const delai = (promesse, ms) => new Promise((ok, non) => {
  const t = setTimeout(() => non(new Error('trop long')), ms);
  promesse.then((v) => { clearTimeout(t); ok(v); }, (e) => { clearTimeout(t); non(e); });
});

/** `filsT3` : lecture des fils T3, absente à distance (l'Atelier ne s'ouvre que sur ce PC). */
export async function rechercher(q, { projects = [], filsT3 = null, attente = 2500 } = {}) {
  const question = String(q || '').trim().slice(0, 120);
  const termes = mots(question);
  if (termes.join('').length < 2) return { q: question, resultats: [], indisponibles: [] };
  const noms = new Map(projects.map((p) => [p.id, p.name]));
  const nomProjet = (id) => noms.get(id) || '';
  const sources = {
    'fils T3': async () => {
      if (!filsT3) return [];
      const { fils = [], disponible, configure } = await filsT3();
      if (configure === false) return [];
      if (!disponible && !fils.length) throw new Error('T3 indisponible');
      return fils.filter((f) => contient([f.titre, f.projetNom].join(' '), termes))
        .sort((a, b) => Number(!!a.range) - Number(!!b.range) || String(b.maj).localeCompare(String(a.maj))).slice(0, PAR_SOURCE)
        .map((f) => ({ type: 't3', id: f.id, titre: f.titre, projetId: f.projetId, projet: f.projetNom || '', page: f.page, clos: !!f.range, date: f.maj || '' }));
    },
    'échanges IA': async () => (await searchThreads(question)).results.slice(0, PAR_SOURCE)
      .map((t) => ({ type: 'echange', id: t.id, titre: t.title, projetId: t.projectId, projet: nomProjet(t.projectId), extrait: t.inTitle ? '' : t.snippet, clos: t.archived, date: t.updatedAt || '' })),
    livrables: () => livrables(termes, nomProjet),
    // Les tours d'un échange sont déjà trouvés par l'échange lui-même.
    demandes: async () => (await runHistory({ q: question, limit: 40, projects })).rows.filter((r) => !r.threadId).slice(0, PAR_SOURCE)
      .map((r) => ({ type: 'demande', id: r.id, titre: r.title || 'Sans titre', projetId: r.projectId || '', projet: nomProjet(r.projectId), date: r.createdAt || '' })),
  };
  const indisponibles = [];
  const listes = await Promise.all(Object.entries(sources).map(([nom, lire]) => delai(Promise.resolve().then(lire), attente).catch(() => { indisponibles.push(nom); return []; })));
  return { q: question, resultats: listes.flat(), indisponibles };
}
