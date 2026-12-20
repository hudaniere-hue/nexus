import { freemem } from 'node:os';
import { check, getJSON, boundedText, fail, modelSpec, trim } from '../core.mjs';
import { base } from '../sources/nexus.mjs';
import { tokens } from './cli.mjs';

const ollama = 'http://127.0.0.1:11434';
const gib = 1024 ** 3;
export function checkGraphics(g, size, available = freemem(), running = false) {
  check(
    available > 4 * gib &&
      g?.unknown === false &&
      typeof g.jeu === 'boolean' &&
      Array.isArray(g.users) &&
      Array.isArray(g.textBlockers) &&
      Number.isFinite(g.dedicatedBytes) &&
      g.dedicatedBytes > 0 &&
      Number.isFinite(g.libreBytes) &&
      Number.isFinite(g.sharedBytes) &&
      g.sharedBytes >= 0,
    'État matériel inconnu ou mémoire du PC insuffisante.',
    409,
  );
  check(
    !g.jeu &&
      !g.textBlockers.length &&
      (running || !g.reasons?.length) &&
      g.sharedBytes < gib &&
      !g.users?.some(
        (u) =>
          ['nexus', 'nexus-lot'].includes(u.famille) || (!running && u.famille === 'ollama' && u.go >= 0.5),
      ),
    'Jeu, entraînement ou autre calcul détecté. Qwen reste à l’arrêt.',
    409,
  );
  check(g.libreBytes >= (running ? 1.5 * gib : size + 2 * gib), 'Mémoire vidéo libre insuffisante.', 409);
}
export async function qwen({
  input,
  instructions,
  signal,
  onStart = () => {},
  fetcher = fetch,
  available = freemem,
}) {
  const force = new AbortController();
  const bound = AbortSignal.any([force.signal, AbortSignal.timeout(105000), ...(signal ? [signal] : [])]);
  const model = modelSpec('qwen', 'low').id;
  const get = (url) => getJSON(url, { signal: bound, fetcher, timeout: 8500 });
  let tags;
  try {
    tags = await get(ollama + '/api/tags');
  } catch {
    throw fail('Ollama doit déjà être lancé sur le PC. Dot ne démarre aucun service.', 503);
  }
  const m = tags.models?.find((x) => x.name === model);
  check(
    m &&
      !m.remote_host &&
      !m.remote_model &&
      Number.isFinite(m.size) &&
      m.size > gib &&
      typeof m.digest === 'string' &&
      /^(?:sha256:)?[a-f0-9]{64}$/i.test(m.digest),
    'Le modèle Qwen 9B local n’est pas installé ou identifiable.',
    409,
  );
  const checkNow = async (running) =>
    checkGraphics(await get(base + '/api/images/carte?force=1'), m.size, available(), running);
  await checkNow(false);
  const active = await get(ollama + '/api/ps');
  check(Array.isArray(active.models) && !active.models.length, 'Ollama est occupé.', 409);
  bound.throwIfAborted();
  await onStart(null);
  bound.throwIfAborted();
  let checking = false;
  const monitor = setInterval(async () => {
    if (checking) return;
    checking = true;
    try {
      await checkNow(true);
    } catch {
      force.abort(fail('Qwen interrompu pour libérer les ressources du PC.', 409));
    } finally {
      checking = false;
    }
  }, 12500);
  try {
    const res = await fetcher(ollama + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: bound,
      redirect: 'error',
      body: JSON.stringify({
        model,
        stream: false,
        think: false,
        keep_alive: 0,
        messages: [
          { role: 'system', content: instructions },
          { role: 'user', content: input },
        ],
        options: { temperature: 0.25, num_ctx: 8192, num_predict: 690 },
      }),
    });
    const r = JSON.parse(await boundedText(res, 220000));
    bound.throwIfAborted();
    check(
      r.model === model && r.done === true && !r.message?.tool_calls?.length && r.message?.content,
      'Réponse locale incomplète.',
      502,
    );
    const n = tokens(r.prompt_eval_count),
      out = tokens(r.eval_count);
    return {
      text: r.message.content.trim().slice(0, 20000),
      usage: { input: n, output: out, total: n == null || out == null ? null : n + out },
      web: [],
    };
  } finally {
    clearInterval(monitor);
  }
}

export async function voiceStatus(signal, fetcher = fetch) {
  const state = await getJSON(base + '/api/dot/status', { signal, fetcher });
  return {
    ready: !!(
      state.configured &&
      state.enabled &&
      state.allowed &&
      !state.paused &&
      !state.remote &&
      state.voice === true
    ),
  };
}
export async function voice(op, b, { signal, fetcher = fetch } = {}) {
  check(['speak', 'listen'].includes(op), 'Fonction vocale inconnue.');
  const state = await getJSON(base + '/api/dot/status', { signal, fetcher });
  check(
    state.configured &&
      state.enabled &&
      state.allowed &&
      !state.paused &&
      !state.remote &&
      state.voice === true,
    'Le moteur vocal de NEXUS est en pause ou indisponible. Aucun son transmis.',
    409,
  );
  const payload = { op, voice: 'tom', rate: 1 };
  if (op === 'listen') {
    check(
      typeof b.pcm === 'string' &&
        b.pcm.length >= 8 &&
        b.pcm.length <= 1365340 &&
        /^[a-zA-Z0-9+/]+={0,2}$/.test(b.pcm) &&
        Buffer.byteLength(b.pcm, 'base64') % 2 === 0,
      'Extrait audio invalide.',
    );
    payload.pcm = b.pcm;
    payload.fast = false;
  } else {
    payload.text = trim(b.text, 500);
    check(payload.text, 'Il manque le texte à lire.');
  }
  const response = await fetcher(base + '/api/dot/voice', {
    method: 'POST',
    signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(60000)]),
    headers: { 'X-Nexus-Client': 'dot-v6', 'Content-Type': 'application/json' },
    redirect: 'error',
    body: JSON.stringify(payload),
  });
  const result = JSON.parse(await boundedText(response, 6500000));
  if (op === 'listen') {
    check(
      typeof result.text === 'string' && trim(result.text),
      'Aucune phrase reconnue. Aucun message envoyé.',
      409,
    );
    return { text: trim(result.text, 2000) };
  }
  check(typeof result.wav === 'string' && /^[\w+/]+=*$/.test(result.wav), 'Son invalide.', 502);
  return { wav: result.wav };
}
