import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { acquire, cancelWaiting, wouldWait } from '../queue.mjs';
import { markLocalText, localTextRunning, fondCarteRunning } from '../gpu-lock.mjs';
import { gpuStatus, imageJobRunning } from '../images.mjs';
import { localModels, ollamaBase, ollamaExe, startOllama } from '../local-ai.mjs';
import { killTree } from '../proc.mjs';
import { getCodexQuota } from '../codex-quota.mjs';
import { getAgyQuota, agyQuietEnv } from '../quota.mjs';
import { codexChat, subscriptionEnv, fail, remaining } from './codex.mjs';
import { gpuReason, cpuWorkload, LOCAL, scope, onDevice } from './policy.mjs';
import { cpuStatus, cpuChat } from './cpu.mjs';

export const modelsHere = async () => {
  const local = await localModels();
  return {
    available: local.available,
    models: local.models.filter((m) => LOCAL.test(m.name) && !/cloud|:remote/i.test(m.name) && m.sizeGo > 0),
  };
};

const busy = () => imageJobRunning() || Boolean(fondCarteRunning());
const gib = 1024 ** 3;
export function resourceReader(dataDir) {
  let gameUntil = 0,
    lastGame = 0;
  let pending = null;
  async function gpu(s, { running = false, ownSlot = false, force = false, size = 0 } = {}) {
    // Une réservation connue suffit à fermer la voie locale. Ne pas lancer
    // plusieurs sondes PowerShell en parallèle pour les appels et la veille.
    if (!busy()) {
      if (force && pending && !pending.force) await pending.read;
      if (!pending) {
        const token = { force };
        pending = token;
        token.read = gpuStatus({ force })
          .catch(() => null)
          .finally(() => {
            if (pending === token) pending = null;
          });
      }
    }
    const g = busy() ? null : await pending?.read;
    const now = Date.now();
    if (g?.jeu) lastGame = now;
    gameUntil = lastGame + s.cooldown * 1000;
    const block = gpuReason(
      g,
      busy(),
      !running && (localTextRunning() || (!ownSlot && wouldWait('local', 'low').wait)),
      running ? 0 : size + 1,
      running,
    );
    const reason = !running && gameUntil > now && !block ? 'Après le jeu · carte au repos' : block;
    return {
      block: reason,
      workload: cpuWorkload(g, busy(), localTextRunning()),
      batch: busy() || !!g?.textBlockers?.length,
      game: Boolean(g?.jeu),
      until: gameUntil > now ? gameUntil : 0,
      free: g?.libreBytes ? Math.round((g.libreBytes / gib) * 10) / 10 : null,
      total: g?.totalBytes ? Math.round(g.totalBytes / gib) : null,
    };
  }
  async function read(
    s,
    { remote = false, projectId = '', force = false, private: priv = false, mode, withGemini = false } = {},
  ) {
    const localOnly = scope(s, projectId).localOnly || priv || mode === 'private' || onDevice(mode);
    const cpu = cpuStatus(dataDir);
    if (mode === 'cpu' || s.mode === 'cpu') {
      const status = await gpu(s, { force });
      return {
        ...cpu,
        workload: status.workload,
        game: status.game,
        cpuReady: cpu.cpuReady && !status.workload,
        cpuBlock: status.workload || cpu.cpuBlock,
        quota: null,
        localReady: false,
        ollama: false,
        models: [],
        block: 'Processeur uniquement',
      };
    }
    const [list, quota, gemini, canStart] = await Promise.all([
      modelsHere(),
      localOnly ? null : getCodexQuota({ force }).catch(() => null),
      localOnly || !withGemini || remote ? null : getAgyQuota({ force }).catch(() => null),
      remote
        ? false
        : ollamaExe()
            .then(Boolean)
            .catch(() => false),
    ]);
    const installed = list.models.find((m) => m.name === s.local);
    const gpuInfo = await gpu(s, { force, size: installed?.sizeGo || 0 });
    return {
      ...cpu,
      ...gpuInfo,
      quota,
      gemini,
      localReady: list.available ? Boolean(installed) : canStart,
      models: list.models,
      ollama: list.available,
      canStart,
    };
  }
  const quotas = async () => {
    const [quota, gemini] = await Promise.all([
      getCodexQuota().catch(() => null),
      getAgyQuota().catch(() => null),
    ]);
    return { quota, gemini };
  };
  return { gpu, read, quotas, codexQuota: () => getCodexQuota().catch(() => null), imageBusy: busy };
}

async function localFetch(route, body, signal) {
  const res = await fetch(ollamaBase() + route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
    redirect: 'error',
  }).catch(() => {
    throw fail('Ollama ne répond plus sur ce PC.', 503);
  });
  if (!res.ok) throw fail('Ollama a refusé la demande. Vérifie le modèle local.', 503);
  return res;
}

export async function localChat({ model, messages, signal, delta, remote, id, checkGpu, short = false }) {
  // La voie locale est partagée avec les missions de NEXUS, même si deux demandes arrivent ensemble.
  const ticket = await slot('local', id, signal);
  let marked = false,
    sent = false;
  try {
    signal.throwIfAborted();
    if (busy() || localTextRunning()) throw fail('La carte vient d’être réservée.', 409);
    const before = await checkGpu(0);
    signal.throwIfAborted();
    if (before.block || before.game || busy() || localTextRunning())
      throw fail(before.block || 'Carte réservée.', 409);
    let list = await modelsHere();
    if (!list.available && !remote) {
      await startOllama();
      list = await modelsHere();
    }
    const installed = list.models.find((m) => m.name === model);
    if (!installed) throw fail('Modèle non installé localement. Vérifie Ollama dans les réglages.', 503);
    // Certains noms locaux sont des alias de modèles hébergés. Interdire ces renvois, même en mode auto.
    const info = await (await localFetch('/api/show', { model }, signal)).json();
    if (
      info.remote_host ||
      info.remote_model ||
      !info.details?.format ||
      /^cloud/i.test(info.details.format)
    ) {
      throw fail('Dot accepte seulement les modèles réellement installés sur le PC.', 403);
    }
    const gpu = await checkGpu(installed.sizeGo);
    signal.throwIfAborted();
    if (gpu.block || gpu.game || busy() || localTextRunning())
      throw fail(gpu.block || 'Carte graphique occupée.', 409);
    markLocalText(1);
    marked = true;
    sent = true;
    const res = await localFetch(
      '/api/chat',
      {
        model,
        messages,
        stream: true,
        think: false,
        keep_alive: 0,
        options: { num_ctx: 8192, num_predict: short ? 170 : 1800, temperature: 0.35 },
      },
      signal,
    );
    let buffer = '',
      text = '',
      last;
    function consume(raw) {
      if (!raw.trim()) return;
      const row = JSON.parse(raw);
      if (row.error) throw fail('Erreur du moteur de texte local.', 503);
      const part = row.message?.content;
      if (part) {
        text += part;
        delta(part);
      }
      if (row.done) last = row;
    }
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const raw of lines) consume(raw);
    }
    consume(buffer);
    if (!last || !text.trim()) throw fail('Réponse locale interrompue ou vide.', 503);
    return { text: text.trim(), tokens: (last.prompt_eval_count || 0) + (last.eval_count || 0) };
  } finally {
    if (sent && signal.aborted) {
      // Ne jamais décharger tous les modèles de l'utilisateur.
      await localFetch('/api/generate', { model, keep_alive: 0 }, AbortSignal.timeout(3000)).catch(() => {});
    }
    if (marked) markLocalText(-1);
    ticket.release();
  }
}

async function slot(agent, runId, signal) {
  signal.throwIfAborted();
  runId = 'dot-' + runId;
  const cancel = () => cancelWaiting(runId);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const ticket = await acquire({ agent, runId, effort: 'low' });
    if (ticket.cancelled) throw fail('Demande retirée de la file.', 409);
    return ticket;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

// Avis sur du texte transmis explicitement. Les deux CLI sont lancées hors du projet, en lecture seule.
async function accountCheck({ claude, opts, signal, reserve, measured }) {
  if (claude) {
    const status = await promisify(execFile)('claude', ['auth', 'status', '--json'], {
      ...opts,
      timeout: 10000,
      signal,
    })
      .then((res) => JSON.parse(res.stdout))
      .catch(() => null);
    if (
      status?.authMethod !== 'claude.ai' ||
      !status.loggedIn ||
      !status.subscriptionType ||
      status.apiProvider !== 'firstParty'
    ) {
      throw fail('Avis Claude indisponible. Un compte Claude connecté par abonnement est requis.', 403);
    }
  } else {
    const quota = await getAgyQuota({ force: true });
    measured?.({ gemini: quota });
    if ((remaining(quota) ?? 0) <= reserve || quota.exhaustedUntil)
      throw Object.assign(fail('Quota Gemini insuffisant ou inconnu.', 409), { quotaBeforeSend: true });
  }
}
export async function verifyAccount(args) {
  if (args.provider === 'codex') return codexChat({ ...args, verifyOnly: true });
  if (!['claude', 'agy'].includes(args.provider)) throw fail('Compte non autorisé.', 403);
  return accountCheck({
    ...args,
    claude: args.provider === 'claude',
    opts: { cwd: tmpdir(), env: agyQuietEnv(subscriptionEnv()), windowsHide: true, shell: false },
  });
}
async function opinion({ provider, messages, signal, id, delta, reserve, measured }) {
  const claude = provider === 'claude';
  const env = agyQuietEnv(subscriptionEnv());
  const ticket = await slot(provider, id, signal);
  let cwd;
  try {
    signal.throwIfAborted();
    cwd = await mkdtemp(path.join(tmpdir(), 'nexus-avis-'));
    const prompt = messages
      .map((m) => m.content)
      .join('\n\n')
      .slice(-20000);
    const opts = { cwd, env, windowsHide: true, shell: false };
    await accountCheck({ claude, opts, signal, reserve, measured });
    signal.throwIfAborted();
    const args = claude
      ? [
          '-p',
          '--model',
          'claude-sonnet-5-5',
          '--effort',
          'low',
          '--restricted',
          '--tools',
          '',
          '--strict-mcp-config',
          '--disable-slash-commands',
          '--no-session-persistence',
          '--permission-mode',
          'plan',
          '--output-format',
          'text',
        ]
      : [
          '--mode',
          'plan',
          '--sandbox',
          '--disable-slash-commands',
          '--model',
          'gemini-4-neon-low',
          '--print-timeout',
          '180s',
          '--output-format',
          'text',
          '--print=' + prompt,
        ];
    const text = await new Promise((resolve, reject) => {
      const child = spawn(claude ? 'claude' : 'agy', args, { ...opts, stdio: ['pipe', 'pipe', 'ignore'] });
      const stop = () => killTree(child);
      signal.addEventListener('abort', stop, { once: true });
      let result = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        if (result.length + chunk.length > 50000) {
          stop();
          return;
        }
        result += chunk;
        delta(chunk);
      });
      child.stdin.on('error', () => {});
      child.stdin.end(claude ? prompt : '');
      child.once('error', () => reject(fail('Assistant non installé.', 503)));
      child.once('close', (code) => {
        signal.removeEventListener('abort', stop);
        if (code === 0 && result.trim()) resolve(result.trim());
        else reject(fail('Avis non obtenu. Vérifie la connexion du logiciel ou son quota.', 503));
      });
    });
    return { text };
  } finally {
    ticket.release();
    if (cwd) await rmdir(cwd).catch(() => {});
  }
}

export function answer(args) {
  if (args.provider === 'cpu') return cpuChat(args);
  if (args.provider === 'local') return localChat(args);
  if (args.provider === 'codex') return codexChat(args);
  if (['claude', 'agy'].includes(args.provider)) return opinion(args);
  throw fail('Moteur non reconnu.');
}
