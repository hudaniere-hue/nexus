import { check, clean, norm } from './core.mjs';

const lexemes = (phrase) =>
  [...phrase.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    word: norm(m[0]),
  }));
// Aucune expression régulière fournie par la personne. Le modèle vocal
// n'apprend pas les correspondances et elles ne sont jamais des commandes.
export function vocabulary(value = '') {
  check(typeof value === 'string' && value.length <= 4500, 'Vocabulaire trop long.');
  const raw = value
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);
  check(raw.length <= 40, 'Conserve au plus 40 variantes de dictée.');
  const seen = new Set(),
    rules = [];
  for (const [i, row] of raw.entries()) {
    const pair = row.split(/\s*(?:→|=>|=)\s*/u).map(clean);
    const [from, to] = pair;
    const valid = (s) => s && s.length <= 60 && /^[\p{L}\p{N}][\p{L}\p{N} '.’+-]*$/u.test(s);
    check(
      pair.length === 2 &&
        valid(from) &&
        valid(to) &&
        norm(from) &&
        norm(to) &&
        from !== to &&
        lexemes(from).length <= 8,
      'Vérifie la ligne ' + (i + 1) + '. Utilise par exemple « t trois = T3 ».',
    );
    check(!seen.has(norm(from)), 'La même variante apparaît plusieurs fois à la ligne ' + (i + 1) + '.');
    seen.add(norm(from));
    rules.push({ from, to });
  }
  return rules;
}
export function suggestWords(raw, rules = []) {
  const text = clean(raw);
  if (!rules.length) return { text };
  const items = lexemes(text),
    hits = [];
  const dictionary = rules
    .map((r) => ({ ...r, words: lexemes(r.from).map((t) => t.word) }))
    .sort((a, b) => b.words.length - a.words.length);
  const links = [...text.matchAll(/(?:\S+:\/\/\S+|\S+@\S+|www\.\S+)/gi)].map((x) => [
    x.index,
    x.index + x[0].length,
  ]);
  for (let i = 0; i < items.length && hits.length < 40; i++) {
    const start = items[i].start;
    for (const rule of dictionary) {
      if (!rule.words.every((w, j) => items[i + j]?.word === w)) continue;
      const index = i + rule.words.length - 1,
        end = items[index].end;
      const from = text.slice(start, end);
      if (
        links.some(([a, b]) => start < b && end > a) ||
        /[!?;:,]/.test(from) ||
        norm(from) !== norm(rule.from)
      )
        continue;
      if (from !== rule.to) hits.push({ start, end, from, to: rule.to });
      i = index;
      break;
    }
  }
  if (!hits.length) return { text };
  let suggestion = text;
  for (const match of hits.slice().reverse())
    suggestion = suggestion.slice(0, match.start) + match.to + suggestion.slice(match.end);
  if (suggestion.length > 3400) return { text };
  return { text, suggestion, changes: hits.map(({ from, to }) => ({ from, to })) };
}
