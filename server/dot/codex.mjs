// Une conversation éphémère, sans réutilisation de session entre projets, modèles ou modes.
// Seul l'exécutable officiel possède la connexion. Dot ne lit aucun fichier de connexion.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { codexCommand, parseCodexQuota } from '../codex-quota.mjs';
import { killTree } from '../proc.mjs';

export const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
export function subscriptionEnv(env = process.env) {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([k]) =>
        !/^(?:OPENAI_|OPENROUTER_|CODEX_API_|AZURE_|ANTHROPIC_|GEMINI_|GOOGLE_|CLOUDSDK_|CLAUDE_CODE_|AWS_|ANTIGRAVITY_|AGY_API_|VERTEX_|BEDROCK_|CODEX_THREAD_ID|CODEX_SHELL|CODEX_SANDBOX|CLAUDECODE)/i.test(
          k,
        ) && !/(?:^|_)(?:API_KEY|API_TOKEN|ACCESS_TOKEN|AUTH_TOKEN)$/i.test(k),
    ),
  );
}

export function remaining(quota) {
  if (quota?.known === false || quota?.stale || quota?.exhaustedUntil) return null;
  const values = [quota?.fiveHour?.remainingPct, quota?.weekly?.remainingPct].filter(Number.isFinite);
  return values.length && values.every((v) => v >= 0 && v <= 100) ? Math.min(...values) : null;
}

export function checkSubscription(type, quota, reserve) {
  if (type !== 'chatgpt')
    throw fail('Connecte Codex avec ChatGPT. Dot refuse les clés API et les autres fournisseurs.', 403);
  const left = remaining(quota);
  if (left === null)
    throw Object.assign(fail('Quota Codex illisible. Aucun message envoyé.', 503), { quotaBeforeSend: true });
  if (left <= Math.max(1, reserve))
    throw Object.assign(fail(`Seuil Codex atteint (${left} % restants).`, 409), { quotaBeforeSend: true });
}

const flags = [
  'shell_tool',
  'unified_exec',
  'apps',
  'plugins',
  'browser_use',
  'in_app_browser',
  'multi_agent',
  'memories',
];
// Seul le processus peut rester prêt entre deux phrases. Aucun fil, historique ou
// résultat de contrôle ne passe au tour suivant. Un autre appel ferme la place.
export function voiceProcess({ idleMs = 45000, maxTurns = 8 } = {}) {
  let slot = null,
    generation = 0,
    owner = null;
  function clear(callId, remote) {
    if (callId && (!owner || owner.callId !== callId || owner.remote !== remote)) return;
    generation++;
    owner = null;
    if (slot) {
      clearTimeout(slot.timer);
      slot.connection.end();
      slot = null;
    }
  }
  function take({ callId, remote, key }) {
    if (!callId || !key) throw fail('Appel non identifié.');
    let taken = null;
    if (
      slot &&
      owner?.key === key &&
      owner.callId === callId &&
      owner.remote === remote &&
      !slot.connection.closed
    ) {
      taken = slot;
      clearTimeout(slot.timer);
      slot = null;
    } else clear();
    const ticket = ++generation;
    owner = { callId, remote, key };
    return {
      connection: taken?.connection,
      keep(connection) {
        const turns = (taken?.turns || 0) + 1;
        if (generation !== ticket || connection.closed || turns >= maxTurns) return false;
        slot = {
          connection,
          turns,
          timer: setTimeout(() => {
            if (generation === ticket) clear();
          }, idleMs),
        };
        slot.timer.unref();
        return true;
      },
    };
  }
  return { take, clear };
}
function connect(cwd, launch) {
  const [file, ...prefix] = codexCommand();
  const child = launch(
    file,
    [
      ...prefix,
      'app-server',
      '--listen',
      'stdio://',
      ...flags.flatMap((name) => ['--disable', name]),
      '-c',
      'web_search="disabled"',
      '-c',
      'project_doc_max_bytes=0',
      '-c',
      'mcp_servers={}',
      '-c',
      'model_provider="openai"',
      '-c',
      'service_tier="default"',
    ],
    { cwd, env: subscriptionEnv(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true },
  );
  const reader = createInterface({ input: child.stdout });
  let counter = 0,
    closed = false,
    finish,
    failTurn,
    signal,
    threadId,
    notify;
  const waiters = new Map();
  function end(error) {
    if (closed) return;
    closed = true;
    signal?.removeEventListener('abort', abort);
    reader.close();
    for (const w of waiters.values()) w.reject(error);
    waiters.clear();
    failTurn?.(error);
    child.stdin.end();
    if (error) killTree(child);
    else setTimeout(() => killTree(child), 2500).unref();
  }
  const abort = () => end(fail('Demande Codex interrompue.', 409));
  const disconnected = () =>
    end(fail('Codex ne répond pas. Vérifie son installation et la connexion ChatGPT.', 503));
  const send = (msg) => child.stdin.write(JSON.stringify(msg) + '\n');
  child.once('error', disconnected);
  child.once('close', () => {
    disconnected();
    // Sous Windows, le processus peut retenir son répertoire jusqu’à sa fermeture.
    rmdir(cwd).catch(() => {});
  });
  child.stdin.on('error', disconnected);
  reader.on('line', (line) => {
    if (closed) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.method && msg.id != null) {
      // Ne jamais approuver une demande d'outil présentée par le modèle.
      send({ id: msg.id, error: { code: -32601, message: 'Action non disponible dans Dot.' } });
      return;
    }
    const w = waiters.get(msg.id);
    if (w) {
      waiters.delete(msg.id);
      if (msg.error)
        w.reject(fail(`Codex a refusé ${w.method} (${Number(msg.error.code) || 'erreur'}).`, 503));
      else w.resolve(msg.result);
    } else if (!threadId || msg.params?.threadId !== threadId) {
      // Ignore les événements asynchrones d’un tour déjà fermé.
      return;
    } else if (msg.method === 'turn/completed') {
      if (msg.params?.turn?.status === 'completed') finish?.();
      else failTurn?.(fail('Codex a interrompu sa réponse. Vérifie la connexion et les quotas.', 503));
    } else if (
      msg.method === 'item/started' &&
      !['agentMessage', 'userMessage', 'reasoning', 'plan', 'contextCompaction'].includes(
        msg.params?.item?.type,
      )
    ) {
      end(fail('Dot a arrêté une tentative d’utilisation d’outil hors conversation.', 403));
    } else notify(msg.method, msg.params || {});
  });
  return {
    end,
    send,
    cwd,
    get closed() {
      return closed;
    },
    attach(nextSignal, listener) {
      nextSignal.throwIfAborted();
      signal = nextSignal;
      notify = listener;
      signal.addEventListener('abort', abort, { once: true });
    },
    select(id) {
      threadId = id;
    },
    detach() {
      signal?.removeEventListener('abort', abort);
      signal = notify = finish = failTurn = threadId = undefined;
    },
    wait() {
      return new Promise((resolve, reject) => {
        finish = resolve;
        failTurn = reject;
      });
    },
    rpc(method, params) {
      if (closed || signal?.aborted) return Promise.reject(fail('Connexion Codex interrompue.', 503));
      const id = ++counter;
      return new Promise((resolve, reject) => {
        waiters.set(id, { resolve, reject, method });
        send({ id, method, params });
      });
    },
  };
}

export async function codexChat({
  model,
  effort,
  messages,
  signal,
  delta = () => {},
  reserve = 20,
  catalog = false,
  verifyOnly = false,
  measured,
  voiceSession,
  launch = spawn,
}) {
  signal = AbortSignal.any([
    signal || new AbortController().signal,
    AbortSignal.timeout(catalog ? 18000 : 240000),
  ]);
  signal.throwIfAborted();
  const lease =
    !catalog && !verifyOnly && model === 'gpt-6-luna' && voiceSession
      ? voiceSession.pool.take(voiceSession)
      : null;
  const cwd = lease?.connection?.cwd ?? (await mkdtemp(path.join(tmpdir(), 'nexus-dot-')));
  let c,
    kept = false;
  let text = '',
    final = '',
    tokens = null;
  try {
    c = lease?.connection ?? connect(cwd, launch);
    c.attach(signal, (method, p) => {
      if (method === 'item/agentMessage/delta') {
        text += p.delta;
        delta(p.delta);
      }
      if (method === 'item/completed' && p.item?.type === 'agentMessage') final = p.item.text;
      if (method === 'thread/tokenUsage/updated') tokens = p.tokenUsage?.total?.totalTokens;
    });
    if (!lease?.connection) {
      await c.rpc('initialize', { clientInfo: { name: 'nexus_dot', version: '1.0' } });
      c.send({ method: 'initialized' });
    }
    const account = await c.rpc('account/read', { refreshToken: false });
    if (account?.account?.type !== 'chatgpt')
      throw fail('Dot exige une connexion Codex par ChatGPT, sans clé API.', 403);
    // Deux contrôles indépendants une fois le compte ChatGPT confirmé.
    const [available, limits] = await Promise.all([
      c.rpc('model/list', { limit: 100 }),
      catalog ? null : c.rpc('account/rateLimits/read', null),
    ]);
    const models = available.data
      .filter((m) => /^gpt-[\w.-]+$/.test(m.model))
      .map((m) => ({
        name: m.model,
        efforts: m.supportedReasoningEfforts
          .map((e) => e.reasoningEffort)
          .filter((e) => ['low', 'medium', 'high', 'xhigh', 'max'].includes(e)),
      }));
    if (catalog) return models;
    const quota = parseCodexQuota(limits);
    measured?.({ quota });
    checkSubscription(account.account.type, quota, reserve);
    if (!models.some((m) => m.name === model && m.efforts.includes(effort)))
      throw fail('Modèle ou effort indisponible sur ce compte Codex.');
    if (verifyOnly) return true;
    const {
      thread,
      modelProvider,
      model: chosen,
      sandbox,
    } = await c.rpc('thread/start', {
      model,
      modelProvider: 'openai',
      cwd,
      approvalPolicy: 'never',
      sandbox: 'read-only',
      ephemeral: true,
      baseInstructions:
        'Assistant conversationnel en français. Aucune commande, aucun accès disque ou réseau. Utilise exclusivement le texte fourni.',
      developerInstructions: messages[0].content,
    });
    if (
      !thread?.id ||
      modelProvider !== 'openai' ||
      chosen !== model ||
      sandbox?.type !== 'readOnly' ||
      sandbox.networkAccess
    ) {
      throw fail('Environnement Codex inattendu. Demande suspendue.', 403);
    }
    c.select(thread.id);
    const input = messages
      .slice(1)
      .map((m) => (m.role === 'assistant' ? 'Assistant' : 'Utilisateur') + ' : ' + m.content)
      .join('\n\n');
    await Promise.all([
      c.wait(),
      c.rpc('turn/start', {
        threadId: thread.id,
        effort,
        serviceTierForTurn: 'default',
        input: [{ type: 'text', text: input, text_elements: [] }],
      }),
    ]);
    if (!(final || text).trim()) throw fail('Réponse vide de Codex.', 503);
    c.select(null);
    if (lease && !signal.aborted) {
      // Si cette version de Codex ne sait pas détacher un fil, fermer le
      // processus. Ne jamais rejouer une question pour regagner du temps.
      let timer;
      const reply = await Promise.race([
        c.rpc('thread/unsubscribe', { threadId: thread.id }).catch(() => null),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(null), 300);
        }),
      ]);
      clearTimeout(timer);
      if (!signal.aborted && ['unsubscribed', 'notLoaded', 'notSubscribed'].includes(reply?.status)) {
        c.detach();
        kept = lease.keep(c);
      }
    }
    signal.throwIfAborted();
    return { text: (final || text).trim(), tokens };
  } finally {
    if (!kept) {
      c?.end();
      await rmdir(cwd).catch(() => {});
    }
  }
}
