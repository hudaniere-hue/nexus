// Les dossiers reliés sont choisis côté serveur. Un lien ne donne jamais le droit de lire un chemin.
export const fold = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
export const noteKey = (id, file) => id + '/' + file;
// Le port inscrit dans un ancien Markdown est celui de l'export, pas l'identité
// du livrable. Dans NEXUS, seule la révision validée est ouverte sur l'origine courante.
export function sourceLink(body, id = '') {
  const links = body.matchAll(
    /(?:^|\n)\[(?:Revoir dans l[’']Atelier|Revoir le livrable(?: · révision \d+)?)\]\((?:http:\/\/(?:127\.0\.0\.1|localhost):\d+\/?)?#\/(?:discussion\/[\w-]+\/|livrables\/)(ap-[a-z0-9-]{4,48})\)[ \t]*\r?(?=\n|$)/g,
  );
  let link;
  for (const match of links) {
    if (!id || id === match[1]) link = { id: match[1], start: match.index, end: match.index + match[0].length };
  }
  return link;
}
export function withoutSourceLink(body, id) {
  const link = id && sourceLink(body, id);
  return link ? (body.slice(0, link.start) + body.slice(link.end)).trim() : body;
}
export function wikiLinks(body) {
  const clean = body.replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gm, '').replace(/`[^`\n]*`/g, '');
  return [
    ...new Set(
      [...clean.matchAll(/(?<!!)\[\[([^\]\n]{1,250})\]\]/g)]
        .map((m) => m[1].split(/[|#]/)[0].trim())
        .filter(Boolean),
    ),
  ].slice(0, 200);
}
// Un index par inventaire, en mémoire seulement. Une collision reste ambiguë, même
// si une autre note porte un titre similaire sans les accents.
const clean = (s) => s.normalize('NFC').toLowerCase();
const fileOf = (n) => n.file || (n.folder ? n.folder + '/' : '') + n.title + '.md';
const keyOf = (n) => n.key || noteKey(n.id, fileOf(n));
const add = (map, key, n) => map.set(key, map.has(key) ? null : n);
export function createNoteIndex(folders, notes) {
  const byKey = new Map(), titles = new Map(), local = new Map(), paths = new Map(), vault = new Map();
  for (const n of notes) {
    const title = clean(n.title);
    const file = clean(fileOf(n).replace(/\.md$/i, ''));
    byKey.set(keyOf(n), n);
    add(titles, title, n);
    add(local, noteKey(n.id, title), n);
    add(paths, noteKey(n.id, file), n);
    if (Object.hasOwn(folders, n.id)) add(vault, clean(folders[n.id]) + '/' + file, n);
  }
  function resolve(link, from, sourceFile = '') {
    const bits = clean(link.split(/[|#]/)[0].trim().replace(/\.md$/i, '')).split('/');
    if (bits.length > 10 || bits.some((s) => !s || /^\./.test(s) || /[\\:]/.test(s))) return null;
    const title = bits.at(-1);
    if (bits.length > 1) {
      const target = bits.join('/');
      return vault.has(target) ? vault.get(target) : paths.get(noteKey(from, target)) || null;
    }
    const dir = clean(sourceFile.slice(0, sourceFile.lastIndexOf('/') + 1));
    return paths.get(noteKey(from, dir + title)) || local.get(noteKey(from, title)) || titles.get(title) || null;
  }
  function outgoing(n) {
    const found = new Set(), missing = [];
    for (const link of n.links || []) {
      const target = resolve(link, n.id, fileOf(n));
      if (!target) missing.push(link);
      else if (keyOf(target) !== keyOf(n)) found.add(target);
    }
    return { outbound: [...found], missing };
  }
  // Ne construire le graphe qu'à la première consultation. Chaque arc est résolu une fois.
  const arcs = new Map(), inbound = new Map();
  function around(n) {
    if (!arcs.size) {
      for (const source of notes) {
        const edges = outgoing(source);
        arcs.set(keyOf(source), edges);
        for (const target of edges.outbound) {
          const key = keyOf(target);
          if (!inbound.has(key)) inbound.set(key, []);
          inbound.get(key).push(source);
        }
      }
    }
    const key = keyOf(n), row = byKey.get(key);
    const same = row === n || (row && n.version && row.version === n.version);
    return { ...(same ? arcs.get(key) : outgoing(n)), inbound: inbound.get(key) || [] };
  }
  return { byKey, resolve, neighbours: around };
}
// Les appels ponctuels acceptent toujours un tableau. Le carnet réutilise son index.
export function resolveLink(link, from, folders, all, sourceFile = '') {
  const index = Array.isArray(all) ? createNoteIndex(folders, all) : all;
  return index.resolve(link, from, sourceFile);
}
export function neighbours(current, folders, notes) {
  const index = Array.isArray(notes) ? createNoteIndex(folders, notes) : notes;
  return index.neighbours(current);
}
export function draftDiff(original, next) {
  const a = original.split('\n'),
    b = next.split('\n');
  let i = 0,
    j = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  while (j < a.length - i && j < b.length - i && a.at(-j - 1) === b.at(-j - 1)) j++;
  return { line: i + 1, removed: a.slice(i, a.length - j), added: b.slice(i, b.length - j) };
}
