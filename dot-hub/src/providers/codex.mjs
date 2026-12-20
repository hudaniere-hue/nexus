import { lstatSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { check, fail, hash, iso, modelSpec, safeLink, trim } from '../core.mjs';
import { channel, temporary, tokens, enforce } from './cli.mjs';

export const disabled = [
  'shell_tool',
  'unified_exec',
  'apps',
  'plugins',
  'browser_use',
  'in_app_browser',
  'multi_agent',
  'multi_agent_v2',
  'memories',
  'hooks',
  'image_generation',
  'view_image',
  'shell_snapshot',
  'code_mode',
  'code_mode_host',
  'computer_use',
  'browser_use_external',
  'in_app_local_automation',
  'goals',
  'skill_mcp_dependency_install',
  'tool_suggest',
  'sleep_tool',
  'unbounded_connection_retries',
];

// La CLI lit aussi les consignes globales. Le dossier de travail vide et la
// limite de lecture des instructions du projet ne suppriment pas ces règles.
export function codexProfile(home = join(homedir(), '.codex')) {
  for (const name of ['AGENTS.override.md', 'AGENTS.md']) {
    const path = join(home, name);
    try {
      const meta = lstatSync(path);
      check(
        meta.isFile() && !meta.isSymbolicLink() && meta.size <= 65000,
        'Vérifie les consignes globales Codex avant de continuer.',
        403,
      );
      const data = readFileSync(path, 'utf8');
      if (!data.trim()) continue;
      return {
        id: hash([path, data]),
        path,
        notice:
          'En plus du texte préparé par Dot, Codex charge les consignes globales de ton profil (' +
          name +
          ', ' +
          data.length +
          ' caractères). Assure-toi qu’elles conviennent à cet envoi.',
      };
    } catch (e) {
      if (e.code !== 'ENOENT') throw fail('Consignes globales Codex non vérifiables. Envoi interrompu.', 403);
    }
  }
  return { id: 'empty', notice: 'Codex ajoute ses propres instructions techniques à ce texte.' };
}
export function verifyCodexProfile(expected, info, servers, read = codexProfile) {
  const profile = read(),
    sources = info.instructionSources || [];
  const valid =
    Array.isArray(sources) &&
    sources.length === (profile.path ? 1 : 0) &&
    (!profile.path || resolve(profile.path) === resolve(sources[0]));
  check(
    valid && expected && profile.id === expected,
    'Les consignes Codex ont changé ou sont inattendues. Prépare un nouvel envoi.',
    403,
  );
  check(
    !servers?.nextCursor &&
      Array.isArray(servers?.data) &&
      servers.data.every(
        (x) =>
          x.name === 'node_repl' &&
          x.tools &&
          Object.keys(x.tools).length === 0 &&
          !x.resources?.length &&
          !x.resourceTemplates?.length,
      ),
    'Des outils externes sont encore disponibles dans Codex. Envoi interrompu.',
    403,
  );
}
export function codexArgs(web = false) {
  return [
    'app-server',
    '--listen',
    'stdio://',
    ...disabled.flatMap((key) => ['--disable', key]),
    ...[
      'web_search="' + (web ? 'live' : 'disabled') + '"',
      'project_doc_max_bytes=0',
      'mcp_servers={}',
      'mcp_servers.node_repl.enabled=false',
      'model_provider="openai"',
      'service_tier="default"',
      'notify=[]',
      'history.persistence="none"',
    ].flatMap((setting) => ['-c', setting]),
  ];
}
export function parseQuota(result) {
  const limits = result?.rateLimitsByLimitId?.codex ?? result?.rateLimits;
  const empty = { known: false, weekly: null, fiveHour: null },
    out = { ...empty };
  if (!limits || (limits.limitId && limits.limitId !== 'codex') || limits.rateLimitReachedType) return empty;
  for (const w of [limits.primary, limits.secondary]) {
    if (w == null) continue;
    const k = { 300: 'fiveHour', 10080: 'weekly' }[w.windowDurationMins];
    if (
      !['weekly', 'fiveHour'].includes(k) ||
      !Number.isFinite(w.usedPercent) ||
      w.usedPercent > 100 ||
      w.usedPercent < 0 ||
      (w.resetsAt != null &&
        (!Number.isSafeInteger(w.resetsAt) || w.resetsAt * 1000 <= Date.now() || w.resetsAt >= 8e12))
    )
      return empty;
    if (out[k] && out[k].remainingPct <= 100 - w.usedPercent) continue;
    out[k] = {
      remainingPct: 100 - w.usedPercent,
      resetAt:
        Number.isSafeInteger(w.resetsAt) && w.resetsAt > 0 && w.resetsAt < 8e12 ? iso(w.resetsAt * 1000) : null,
    };
    out.known = true;
  }
  // Certains abonnements Codex n’exposent qu’une fenêtre hebdomadaire.
  // Une fenêtre présente mais illisible ferme toujours l’ensemble du quota.
  return out;
}
export function reduceUsage(t) {
  return {
    total: tokens(t?.totalTokens),
    input: tokens(t?.inputTokens),
    cached: tokens(t?.cachedInputTokens),
    output: tokens(t?.outputTokens),
    reasoning: tokens(t?.reasoningOutputTokens),
  };
}
function mainItem(item, allowWeb) {
  check(
    ['agentMessage', 'userMessage', 'reasoning', 'plan', 'contextCompaction'].includes(item?.type) ||
      (item?.type === 'webSearch' && allowWeb),
    'Outil hors périmètre. Réponse interrompue.',
    403,
  );
}
export function webLinks(text, events) {
  const urls = new Map();
  for (const w of events) {
    const l = safeLink(w.url);
    if (l && ['openPage', 'open_page', 'findInPage', 'find_in_page'].includes(w.action))
      urls.set(l, { url: l, origin: 'opened', title: new URL(l).hostname });
  }
  for (const m of text.matchAll(/(?:\[([^\]\n]{1,140})\]\()?(https:\/\/[^\s<>()"\]]{4,900})/gi)) {
    const l = safeLink(m[2].replace(/[.,;:!?]+$/, ''));
    if (!l) continue;
    const prior = urls.get(l);
    urls.set(l, {
      url: l,
      origin: prior?.origin ?? 'cited',
      title: trim(m[1] || prior?.title || new URL(l).hostname, 140),
    });
  }
  return Array.from(urls.values()).slice(0, 10);
}
export async function codex(opts = {}) {
  const {
    web = false,
    signal: outer,
    model = 'luna',
    effort = 'low',
    probe = false,
    background = false,
    onStart = () => {},
    onStep = () => {},
    launch,
  } = opts;
  const spec = modelSpec(model, effort);
  const readProfile = opts.readProfile || codexProfile;
  const expected = probe ? readProfile().id : opts.profile;
  check(spec.family === 'codex' && (!background || (model === 'luna' && !web)), 'Mode Codex interdit.', 403);
  const timeout = AbortSignal.timeout(probe ? 26000 : web ? 210000 : 150000);
  const signal = outer ? AbortSignal.any([outer, timeout]) : timeout;
  return temporary(async (cwd) => {
    let seq = 0,
      threadId,
      turnId,
      final = '',
      delta = '',
      usage = reduceUsage(null),
      searches = 0;
    const pending = new Map(),
      finished = Promise.withResolvers(),
      events = [];
    const c = channel({
      kind: 'codex',
      args: codexArgs(web),
      launch,
      cwd,
      signal,
      onMessage(m, send) {
        if (m.method && m.id != null) {
          send({ id: m.id, error: { code: -32601, message: 'Fonction interdite.' } });
          throw fail('Une autorisation extérieure a été refusée.', 403);
        }
        if (pending.has(m.id)) {
          const { ticket, method } = pending.get(m.id);
          pending.delete(m.id);
          if (m.error)
            ticket.reject(
              fail('Codex n’a pas accepté ' + method + ' (' + (Number(m.error.code) || 'erreur') + ').', 502),
            );
          else ticket.resolve(m.result);
          return;
        }
        const p = m.params;
        if (!threadId || p?.threadId !== threadId || (turnId && p.turnId && p.turnId !== turnId)) return;
        if (m.method === 'thread/tokenUsage/updated')
          usage = reduceUsage(p.tokenUsage?.last ?? p.tokenUsage?.total);
        if (m.method === 'item/agentMessage/delta') delta = (delta + String(p.delta || '')).slice(0, 32000);
        if (m.method === 'item/started' || m.method === 'item/completed') {
          const item = p.item;
          mainItem(item, web);
          if (item.type === 'webSearch') {
            if (m.method === 'item/started') {
              check(++searches <= 12, 'Recherche trop longue, demande interrompue.', 429);
              onStep('Consultation du Web');
            } else {
              const a = item.action || {};
              events.push({
                action: a.type || 'search',
                url: safeLink(a.url),
                query: trim(a.query || a.queries?.join(' · ') || item.query, 180),
              });
            }
          }
          if (m.method === 'item/completed' && item.type === 'agentMessage') final = String(item.text || '');
        }
        if (m.method === 'turn/completed' && (!turnId || !p.turn?.id || turnId === p.turn.id)) {
          check(
            p.turn?.status === 'completed',
            'Codex a interrompu le tour. Aucun nouvel essai automatique.',
            502,
          );
          finished.resolve();
        }
      },
    });
    const rpc = (method, params) => {
      const ticket = Promise.withResolvers(),
        id = ++seq;
      pending.set(id, { ticket, method });
      c.send({ id, method, params });
      return c.wait(ticket.promise);
    };
    try {
      await rpc('initialize', { clientInfo: { name: 'dot_personnel', version: '6.0.0' } });
      c.send({ method: 'initialized' });
      const account = await rpc('account/read', { refreshToken: false });
      check(
        account?.account?.type === 'chatgpt',
        'Connexion Codex via ChatGPT requise. Clés API refusées.',
        403,
      );
      const [models, limits] = await Promise.all([
        rpc('model/list', { limit: 100 }),
        rpc('account/rateLimits/read', null),
      ]);
      const quota = parseQuota(limits);
      check(Array.isArray(models?.data), 'Catalogue de modèles Codex illisible.', 503);
      const catalog = models.data
        .filter((m) => ['gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.3-astra'].includes(m.model))
        .map((m) => ({
          model: m.model,
          efforts: (m.supportedReasoningEfforts || []).map((e) => e.reasoningEffort),
        }));
      if (probe === 'quota') return { provider: 'codex', quota, catalog };
      enforce(quota, background);
      check(
        catalog.some((m) => m.model === spec.id && m.efforts.includes(effort)),
        'Modèle ou effort indisponible sur ce compte.',
        409,
      );
      const info = await rpc('thread/start', {
        model: spec.id,
        modelProvider: 'openai',
        cwd,
        approvalPolicy: 'never',
        sandbox: 'read-only',
        ephemeral: true,
        baseInstructions:
          'Tu es Dot, assistant personnel francophone. Tu n’as aucun accès aux fichiers, plugins ni commandes. ' +
          (web
            ? 'Recherche uniquement le sujet public demandé avec l’outil Web.'
            : 'Aucune recherche externe. Utilise seulement les éléments fournis.'),
        developerInstructions: opts.instructions ?? 'Réponse concise, en français.',
        config: { web_search: web ? 'live' : 'disabled', project_doc_max_bytes: 0 },
      });
      check(
        info.thread?.id &&
          info.thread.ephemeral === true &&
          !info.thread.path &&
          info.modelProvider === 'openai' &&
          info.model === spec.id &&
          info.sandbox?.type === 'readOnly' &&
          info.sandbox.networkAccess === false &&
          info.approvalPolicy === 'never' &&
          (!info.serviceTier || info.serviceTier === 'default'),
        'Environnement Codex inattendu. Aucun texte envoyé.',
        403,
      );
      threadId = info.thread.id;
      const servers = await rpc('mcpServerStatus/list', { threadId, limit: 10, detail: 'full' });
      verifyCodexProfile(expected, info, servers, readProfile);
      if (probe) return { provider: 'codex', quota, catalog, readOnly: true, model: info.model };
      signal.throwIfAborted();
      await onStart(quota);
      signal.throwIfAborted();
      verifyCodexProfile(expected, info, servers, readProfile);
      const started = await rpc('turn/start', {
        threadId,
        effort,
        serviceTierForTurn: 'default',
        input: [{ type: 'text', text: opts.input, text_elements: [] }],
      });
      turnId = started?.turn?.id;
      await c.wait(finished.promise);
      const text = (final || delta).trim().slice(0, 24000);
      check(text, 'Réponse Codex vide.', 502);
      const links = web ? webLinks(text, events) : [];
      const warning = !web
        ? ''
        : !events.length
          ? 'Aucune consultation Web observée. Réponse non vérifiée.'
          : !links.length
            ? 'Recherche observée, sans lien exploitable. Sources insuffisantes.'
            : '';
      return { text, usage, quota, web: events, links, warning };
    } finally {
      await c.close();
    }
  });
}
