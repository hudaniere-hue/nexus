// Les dossiers reliés sont choisis côté serveur. Un lien ne donne jamais le droit de lire un chemin.
export const fold = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
export const noteKey = (id, file) => id + '/' + file;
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
export function resolveLink(link, from, folders, all, sourceFile = '') {
  const clean = (s) => s.normalize('NFC').toLowerCase();
  const bits = link.split(/[|#]/)[0].trim().replace(/\.md$/i, '').split('/');
  if (bits.length > 10 || bits.some((s) => !s || /^\./.test(s) || /[\\:]/.test(s))) return null;
  const title = clean(bits.at(-1)),
    localFolder = sourceFile.split('/').slice(0, -1).join('/');
  const matches = all.filter((n) => clean(n.title) === title);
  const take = (names) => (names.length === 1 ? names[0] : null);
  const file = (n) => clean((n.file || n.title + '.md').replace(/\.md$/i, ''));
  if (bits.length > 1) {
    const target = clean(bits.join('/'));
    const exact = matches.filter((n) => clean(folders[n.id] + '/' + file(n)) === target);
    if (exact.length) return take(exact);
    return take(matches.filter((n) => n.id === from && file(n) === target));
  }
  const nearby = matches.filter((n) => n.id === from);
  return (
    take(nearby.filter((n) => clean(n.folder || '') === clean(localFolder))) || take(nearby) || take(matches)
  );
}
export function neighbours(current, folders, notes) {
  const outbound = [],
    inbound = [],
    missing = [];
  for (const link of current.links || []) {
    const target = resolveLink(link, current.id, folders, notes, current.file);
    if (!target) missing.push(link);
    else if (target.key !== current.key && !outbound.includes(target)) outbound.push(target);
  }
  for (const n of notes) {
    if (
      n.key !== current.key &&
      n.links.some((link) => resolveLink(link, n.id, folders, notes, n.file)?.key === current.key)
    )
      inbound.push(n);
  }
  return { outbound, inbound, missing };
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
