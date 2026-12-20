import { createHash, randomUUID } from 'node:crypto';

export function fail(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  err.expose = true;
  return err;
}
export function check(value, message, status = 400) {
  if (!value) throw fail(message, status);
  return value;
}
export function userError(err) {
  if (err?.expose) return err.message;
  if (err?.name === 'AbortError') return 'Opération interrompue.';
  if (err?.name === 'TimeoutError') return 'Le délai est dépassé. La demande n’a pas été rejouée.';
  return 'Lecture impossible pour le moment. Vérifie la source et sa disponibilité.';
}
export function field(str, max = 500) {
  check(
    typeof str === 'string' && str.trim() && str.length <= max && !str.includes('\0'),
    'Texte manquant ou trop long.',
  );
  return str.trim();
}
export const unique = (a) => [...new Set(a)];
export const uid = () => randomUUID();
export const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 28);
export const iso = (time) => new Date(time).toISOString();
export const timeOf = (t) => Date.parse(t) || 0;
export function dayKey(now) {
  const d = new Date(now);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
}
export const frDate = (t) => new Date(t).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
export function clean(s) {
  return String(s ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
export function trim(s, n = 500) {
  const t = clean(s);
  if (n <= 0) return '';
  return t.length <= n
    ? t
    : t
        .slice(0, n - 1)
        .replace(/[\ud800-\udbff]$/, '')
        .trimEnd() + '…';
}
export const norm = (s) =>
  clean(s)
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/œ/g, 'oe')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const stop = new Set(
  'les une dans des meme pour par depuis plus mon ton sans sur avec que quoi est fais fait dis moi leur aux sont aussi peux comment sait sais projet projets point entre celle quel quels quelle quelles donne montre cette mes tes tous dernier derniere mes nous toi se passer peux faire suivre ou aller besoin avis alors pour cela maintenant sujet vers quoi cela par donc compte vraiment avance quoi comme faire veux juste'.split(
    ' ',
  ),
);
export function words(s) {
  return unique(
    norm(s)
      .split(' ')
      .filter((x) => x.length > 2 && !stop.has(x))
      .map((x) => (x.length > 4 ? x.replace(/s$/, '') : x)),
  );
}
export function score(query, candidate) {
  const keys = Array.isArray(query) ? query : words(query);
  const hits = new Set(words(candidate));
  return keys.reduce((n, k) => n + (hits.has(k) ? (k.length > 6 ? 2 : 1) : 0), 0);
}
export function excerpt(str, query, length = 500) {
  const text = clean(str);
  if (text.length <= length) return text;
  const keys = words(query);
  let best = -1,
    pos = 0;
  for (let i = 0; i < text.length; i += Math.max(32, Math.floor(length / 2))) {
    const n = score(keys, text.slice(i, i + length));
    if (n > best) {
      best = n;
      pos = i;
    }
  }
  return trim((pos ? '…' : '') + text.slice(pos), length);
}
export const sizes = { quick: 900, deep: 4500 };
export function estimate(text) {
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 3.5);
}
export function redact(text) {
  return String(text ?? '')
    .replace(/-----BEGIN [^-]+-----[\s\S]*?(?:-----END [^-]+-----|$)/gi, '[clé masquée]')
    .replace(
      /(?:authorization|bearer|password|mot de passe|api[_ -]?key|secret|access[_ -]?token|token)\s*(?:[:=]\s*|\s+)["']?[^\s"',;]{3,}/gi,
      '[secret masqué]',
    )
    .replace(
      /\b(?:sk-[\w-]{12,}|gh[pousr]_\w{12,}|github_pat_\w{15,}|AKIA[A-Z\d]{16}|eyJ[\w-]{15,}\.[\w.-]+)\b/g,
      '[clé masquée]',
    )
    .replace(/\b[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b/gi, '[adresse masquée]')
    .replace(/\b[a-z]:[\\/][^\s"<>]+|(?:^|\s)\/(?:Users|home)\/[^\s"<>]+/gi, ' [chemin local]')
    .replace(/https?:\/\/[^\s?<>]+\?[^\s<>]+/gi, '[lien à paramètres masqué]');
}
export function safeLink(input) {
  try {
    const u = new URL(input);
    if (
      u.protocol !== 'https:' ||
      u.port ||
      u.username ||
      u.password ||
      !/^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/i.test(u.hostname) ||
      /\.(?:local|lan|internal|localdomain|test|localhost|home|invalid)$/i.test(u.hostname)
    )
      return '';
    return u.href;
  } catch {
    return '';
  }
}
export async function boundedText(response, max = 1_000_000) {
  check(response.ok && !response.redirected, 'Source indisponible (' + response.status + ').', 502);
  const limit = () => fail('La réponse de la source dépasse la limite de lecture.', 413);
  if (Number(response.headers.get('content-length')) > max) {
    await response.body?.cancel();
    throw limit();
  }
  const bytes = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > max) throw limit();
    bytes.push(chunk);
  }
  return Buffer.concat(bytes).toString('utf8');
}
export async function getJSON(url, { signal, headers, max, timeout = 6500, fetcher = fetch } = {}) {
  const timeoutSignal = AbortSignal.timeout(timeout);
  const res = await fetcher(url, {
    method: 'GET',
    redirect: 'error',
    credentials: 'omit',
    signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
    headers: { Accept: 'application/json', ...headers },
  });
  return JSON.parse(await boundedText(res, max));
}
export const MODELS = Object.freeze({
  local: { name: 'Bilan local', family: 'local', efforts: ['low'] },
  luna: { name: 'Luna', id: 'gpt-6-luna', family: 'codex', efforts: ['low', 'medium', 'high'] },
  sol: { name: 'Sol', id: 'gpt-6.2-sol', family: 'codex', efforts: ['low', 'medium', 'high', 'xhigh'] },
  astra: { name: 'Astra', id: 'gpt-6.3-astra', family: 'codex', efforts: ['low', 'medium', 'high', 'xhigh'] },
  helium: {
    name: 'Helium',
    id: 'gemini-helium',
    family: 'gemini',
    efforts: ['low', 'medium', 'high', 'xhigh'],
  },
  qwen: { name: 'Qwen 9B', id: 'qwen3.5:9b', family: 'ollama', efforts: ['low'] },
});
export function modelSpec(key, effort) {
  check(Object.hasOwn(MODELS, key) && MODELS[key].efforts.includes(effort), 'Modèle ou effort non disponible.');
  return MODELS[key];
}
export const online = (key) => ['codex', 'gemini'].includes(MODELS[key]?.family);
