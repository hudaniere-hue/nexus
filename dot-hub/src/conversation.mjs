import { check, fail, field, frDate, iso, modelSpec, norm, online, trim, uid } from './core.mjs';
import { addReminder, addWatch, command } from './commitments.mjs';
import { visibleMemory } from './store.mjs';
import { resolveScope } from './sources/index.mjs';
import { interpret, judgments, relevant, report, targetGrants } from './judgment.mjs';
import { buildPacket, checkCitations } from './prompt.mjs';
import { remaining, enforce } from './providers/cli.mjs';

export const getChat = (data, id) =>
  check(
    data.chats.find((x) => x.id === id),
    'Discussion introuvable.',
    404,
  );
const localStats = { memory: 0, evidence: 0, history: 0, chars: 0, estimated: 0 };

export function appendReply(dot, chat, question, answer, options = {}) {
  const at = iso(dot.clock());
  const message = {
    id: uid(),
    at,
    question,
    text: answer.text,
    model: options.model || 'local',
    refs: answer.refs || [],
    warnings: answer.warnings || [],
    links: answer.links || [],
    steps: answer.steps || [],
    stats: answer.stats || localStats,
    usage: answer.usage || null,
    shareable: !!options.shareable,
    signal: answer.signal || '',
    elapsed: answer.elapsed,
    web: !!options.web,
  };
  dot.store.change((d) => {
    const c = getChat(d, chat.id);
    c.messages.push(message);
    c.at = at;
    if (c.messages.length === 1) c.title = trim(question, 55);
    c.focus = answer.focus || options.intent?.focus || '';
    if (!options.intent?.follow) {
      c.lastQuestion = question;
      const { channel, agent, day, outcome, terms } = options.intent || {};
      c.topic = { channel, agent, day, outcome, terms };
    }
    if (options.intent?.since === 'read') for (const key of options.ok || []) d.lastRead[key] = at;
    d.chats = [c, ...d.chats.filter((x) => x !== c)];
  });
  return { chat: chat.id, message };
}
function memoryQuestion(q) {
  return /^(?:(?:que|qu est ce que) (?:tu sais|sais tu|as tu retenu|tu as retenu)|souviens toi|te rappelles tu|tu te rappelles|de quoi te souviens tu|mes souvenirs|rappelle moi ce que tu sais|rappelle moi (?:mes|tes) souvenirs|(?:tu peux|peux tu) me rappeler ce que tu sais)\b/.test(
    q,
  );
}
function formatTask(t) {
  return t.type === 'reminder'
    ? t.title + ' · ' + frDate(t.due)
    : t.title + (t.observed ? ' · suivi à consulter' : ' · en suivi');
}

// Les intentions de service sont déterministes. Aucune sortie de modèle,
// note importée ou page Web ne peut prendre cette voie d’écriture.
async function localCommand(dot, chat, question, action, signal) {
  const data = dot.store.data,
    now = dot.clock(),
    q = norm(question);
  const local = (text, refs = [], warnings = []) => appendReply(dot, chat, question, { text, refs, warnings });
  if (action?.type === 'leave') {
    dot.store.change((d) => {
      d.departure = iso(now);
    });
    return local(
      'Départ enregistré à ' +
        new Date(now).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) +
        '. Demande « Quoi de neuf depuis mon départ ? » à ton retour. ' +
        (data.config.observe === 'off' ? 'La veille est désactivée.' : 'Les alertes restent sur ce PC.'),
    );
  }
  if (action?.type === 'clarify')
    return local(
      'Je n’ai pas identifié une heure future précise. Essaie « Rappelle-moi de tester Dot demain à huit heures ». Aucun rappel enregistré.',
    );
  if (action?.type === 'reminder')
    return local(dot.store.change((d) => addReminder(d, action.title, action.due, now, chat.scope)));
  if (action?.type === 'tasks')
    return local(
      data.tasks.length ? data.tasks.map(formatTask).join('\n') : 'Tu n’as pas de rappel ni de suivi en cours.',
    );
  if (action?.type === 'watch') {
    let watchScope = chat.scope;
    if (action.project) {
      const matches = resolveScope(data, watchScope).filter(
        (g) =>
          g.kind === 'project' &&
          norm(g.name.split(/\s+[—–-]\s+/)[0]) === action.project.replace(/^le projet /, ''),
      );
      check(matches.length === 1, 'Sélectionne le projet précis dans les sources de la discussion.');
      watchScope = [matches[0].key];
    }
    const watchProjects = resolveScope(data, watchScope)
      .filter((g) => g.kind === 'project' && g.sessions)
      .map((g) => g.key);
    const snapshot = await dot.read(watchProjects, { signal, track: true, watchOnly: true });
    signal.throwIfAborted();
    check(
      !snapshot.unavailable.length,
      'Impossible de vérifier tous les fils. Choisis une seule source disponible.',
    );
    return local(
      dot.store.change((d) => addWatch(d, action.target, snapshot.items, now)),
      [],
      snapshot.warnings,
    );
  }
  if (
    /^(?:quels sont tes acces|a quoi as tu acces|as tu acces a mes projets|tu as acces a quoi|que peux tu lire)$/.test(
      q,
    )
  ) {
    const list = resolveScope(data, chat.scope);
    return local(
      list.length
        ? 'Cette discussion utilise ' +
            list.map((g) => g.name + (g.share ? ' (envoi sur accord)' : ' (local)')).join(', ') +
            '.'
        : 'Aucune source sélectionnée dans cette discussion. Ouvre les sources pour autoriser ou choisir un projet.',
    );
  }
  if (
    /^(?:mes quotas|quelle consommation|combien de requetes|combien de quota|que reste t il comme quota)/.test(
      q,
    )
  ) {
    const u = dot.store.usage();
    return local(
      u.daily.length
        ? u.daily
            .map(
              (x) =>
                x.model +
                ' · ' +
                x.calls +
                (x.calls > 1 ? ' départs, ' : ' départ, ') +
                x.tokens +
                ' jetons mesurés sur ' +
                x.measured +
                (x.measured > 1 ? ' réponses.' : ' réponse.'),
            )
            .join('\n') + '\nLes jauges se vérifient séparément dans Réglages.'
        : 'Aucun appel de modèle dans cette installation aujourd’hui.',
    );
  }
  if (/^(?:retiens|memorise|souviens toi que)\b/.test(q))
    return local(
      'Ouvre « Mémoriser » pour relire le souvenir, choisir son périmètre et confirmer. Rien n’a été enregistré automatiquement.',
    );
  if (memoryQuestion(q)) {
    const all =
      /^(?:(?:rappelle moi )?(?:mes|tes) souvenirs|(?:rappelle moi )?ce que tu sais(?: de moi)?|de quoi te souviens tu|que sais tu de moi|qu est ce que tu sais de moi)$/.test(
        q,
      );
    const list =
      all && data.config.memory
        ? data.memories.filter((m) => visibleMemory(m, chat.scope)).slice(0, 6)
        : dot.store.memories(question, chat.scope, { limit: 6 });
    return local(
      list.length
        ? list.map((x) => '• ' + x.text).join('\n')
        : 'Aucun souvenir pertinent n’est accessible ici. Retrouve les souvenirs enregistrés dans Mémoire.',
    );
  }
  return null;
}
function ensureOnline(data, web, model) {
  const spec = modelSpec(model, 'low');
  if (online(model))
    check(data.config.online, 'Active les modèles en ligne dans Réglages. Aucun envoi effectué.', 403);
  if (model === 'qwen') check(data.config.qwen, 'Autorise Qwen sur ce PC dans Réglages.', 403);
  if (web)
    check(
      data.config.web && spec.family === 'codex',
      'Le Web public est désactivé ou ce modèle ne le propose pas. Choisis Luna, Sol ou Astra et active le Web.',
      403,
    );
}
export function asksWeb(input) {
  const q = norm(input);
  if (/\b(?:ne pas|pas de|sans|n utilise pas|ne cherche pas)\b.*\b(?:web|internet|ligne)\b/.test(q))
    return false;
  return /^(?:(?:stp|s il te plait|peux tu|tu peux|j aimerais que tu) )?(?:(?:cherche|chercher|recherche|rechercher|verifie|verifier|va voir|regarde|trouve|consulte|fais une recherche)\b.*\b(?:sur (?:le )?(?:web|net|internet)|en ligne)\b|recherche web\b|web )/.test(
    q,
  );
}
export async function begin(dot, request, signal) {
  const { store } = dot;
  const data = store.data;
  const chat = getChat(data, request.chat);
  const question = field(request.question, 3400);
  const now = dot.clock();
  const transfer = request.transfer === true;
  const suggested = !transfer && asksWeb(question);
  const model = request.local === true ? 'local' : chat.model;
  if (suggested && (!data.config.online || !data.config.web || modelSpec(model, 'low').family !== 'codex')) {
    return appendReply(dot, chat, question, {
      text: dot.demo
        ? 'Le Web est coupé dans cette démonstration. Aucune recherche effectuée.'
        : 'Pour vérifier cette question sur le Web public, active les modèles en ligne et le Web dans Réglages, puis choisis Luna, Sol ou Astra. Je te montrerai la question isolée avant l’envoi. Aucune recherche effectuée.',
    });
  }
  const web = request.web === true || suggested;
  check(!web || !transfer, 'Un partage vocal ne peut pas lancer une recherche Web.');
  check(!dot.demo || !transfer, 'Le partage de données est désactivé dans la démonstration.', 403);
  if (!web && !transfer) {
    const q = norm(question);
    if (
      model === 'local' &&
      /^(?:(?:salut|bonjour|hey|coucou|hello|bonsoir|merci|ok|ca va|comment vas tu|tu es la|t es la)(?: dot)? ?){1,2}$/.test(
        q,
      )
    )
      return appendReply(dot, chat, question, {
        text: 'Je suis là. En mode local, je peux faire le point sur tes sources, repérer qui attend ta réponse ou noter un rappel. Pour discuter librement, choisis un modèle sous le message.',
      });
    if (
      !dot.demo &&
      /\b(?:outlook|via nexus|de dot v5)\b/.test(q) &&
      /\b(?:agenda|calendrier|mails?|messages?|courrier|courriels?|rendez vous)\b/.test(q)
    )
      return { inboxKind: /\b(?:agenda|calendrier|rendez vous)\b/.test(q) ? 'agenda' : 'courrier' };
    const commandResult = await localCommand(dot, chat, question, command(question, now), signal);
    if (commandResult) return commandResult;
  }
  const cloud = online(model) || transfer;
  if (!transfer) ensureOnline(data, web, model);
  const grants = resolveScope(data, web ? [] : chat.scope);
  const intent = interpret(question, chat, grants);
  check(!intent.ambiguous, 'Plusieurs projets sont possibles. Précise le nom ou sélectionne une seule source.');
  const used = targetGrants(grants, intent);
  const scope = used.map((g) => g.key);
  if (!web && intent.unknown)
    return appendReply(dot, chat, question, {
      text: 'Je ne reconnais pas ce projet dans les sources de la discussion. Choisis-le dans les sources pour que je puisse vérifier ses preuves.',
    });
  if (!web && grants.length && !used.length) {
    const missing = report({ items: [], intent, chat, data, now });
    return appendReply(
      dot,
      chat,
      question,
      { ...missing, warnings: ['La source demandée n’est pas sélectionnée dans cette discussion.'] },
      { intent },
    );
  }
  if (cloud && !web && used.some((g) => !g.share)) {
    throw fail(
      'Ce contexte reste sur le PC. Utilise le bilan local, Qwen ou une discussion sans cette source.',
      403,
    );
  }
  if (transfer)
    check(
      used.length > 0 && used.every((g) => g.share),
      'Sélectionne un projet dont le partage est autorisé.',
      403,
    );
  if (model === 'local' && !transfer && !scope.length) {
    const m = store.memories(question, []);
    const text = m.length
      ? 'Je retrouve ces souvenirs sur le PC.\n' + m.map((x) => '• ' + x.text).join('\n')
      : 'Le bilan local fonctionne sans modèle. Sélectionne un projet ou un connecteur pour que je puisse vérifier ses preuves. Pour une conversation libre, choisis un modèle sous le message.';
    return appendReply(dot, chat, question, { text });
  }
  const snapshot = await dot.read(scope, {
    signal,
    query: intent.documents ? intent.query : '',
    force: request.refresh === true,
  });
  signal.throwIfAborted();
  let items = relevant(snapshot.items, intent, data, now);
  // Pour une analyse explicite par un modèle, l'absence de correspondance
  // littérale n'écarte pas les synonymes présents dans les preuves du projet.
  if (!items.length && (model !== 'local' || transfer) && intent.terms?.length)
    items = relevant(snapshot.items, { ...intent, terms: [] }, data, now);
  let selected;
  if (request.anchor) {
    check(model === 'local' && !transfer && !web, 'Discussion d’un signal en mode local uniquement.', 403);
    const proposal = dot.state().observation.proposals.find((p) => p.id === request.anchor);
    const valid =
      proposal &&
      proposal.refs.length &&
      proposal.refs.every((x) => snapshot.items.some((y) => y.id === x.id && y.version === x.version));
    check(
      valid,
      'Ce point a changé ou n’est plus disponible. Actualise les preuves avant de le discuter.',
      409,
    );
    items = snapshot.items.filter((x) => proposal.evidence.includes(x.id));
    selected = [proposal];
    Object.assign(intent, { channel: '', documents: false, wait: false, since: '', follow: true, next: false });
  }
  const local = report({ items, intent, chat, data, now, signals: selected });
  if (
    intent.wait &&
    !intent.combined &&
    !items.length &&
    used.some((g) => g.kind === 'project') &&
    !snapshot.items.some((x) => x.kind === 'session') &&
    (!used.some((g) => g.kind === 'project' && g.sessions) ||
      snapshot.warnings.some((w) => /session|fil|t3/i.test(w)))
  ) {
    local.text =
      'Je ne peux pas confirmer qui attend ta réponse. Vérifie la lecture des sessions dans Sources et la pause de Dot V5.';
  }
  if (model === 'local' && !transfer) {
    return appendReply(
      dot,
      chat,
      question,
      { ...local, warnings: snapshot.warnings },
      { intent, ok: snapshot.ok },
    );
  }
  if (scope.length) {
    check(snapshot.ok.length, 'Impossible de lire les sources. Aucune demande envoyée.', 503);
    if (cloud) await dot.sources.verify(used, { signal, send: true });
  }
  const includeMemory = !web && !transfer && request.memory !== false;
  const packet = buildPacket({
    question,
    query: intent.query,
    now,
    web,
    cloud,
    items,
    history:
      !transfer && !web && request.history !== false && scope.length === chat.scope.length ? chat.messages : [],
    memories: includeMemory
      ? store.memories(question + ' ' + intent.query, scope, { cloud, limit: request.deep ? 8 : 3 })
      : [],
    preferred: local.refs.map((x) => x.id),
    overview:
      transfer ||
      (['report', 'advice'].includes(intent.kind) &&
        !intent.channel &&
        !intent.agent &&
        !intent.terms?.length &&
        !intent.outcome),
    deep: request.deep === true,
    warnings: snapshot.warnings,
  });
  if (used.length && !packet.refs.length) {
    throw fail(
      cloud
        ? 'Aucune preuve transmissible pour cette question. Utilise le bilan local.'
        : 'Aucun extrait accessible à analyser. Utilise le bilan local pour les détails.',
      409,
    );
  }
  const spec = modelSpec(model, model === 'local' ? 'low' : chat.effort);
  // Avertissement réservé à la personne. Ne pas joindre indirectement au
  // modèle la teneur des preuves privées qu'il n'a pas le droit de consulter.
  const omissions = judgments(items, now).find(
    (s) => s.priority >= 70 && s.evidence.some((id) => !packet.refs.some((x) => x.id === id)),
  );
  const warnings = [...snapshot.warnings];
  if (omissions)
    warnings.unshift(
      'Sur ce PC uniquement · ' +
        omissions.title +
        '. Des preuves importantes manquent dans la sélection. Consulte le bilan local avant de décider.',
    );
  const profile = transfer ? null : dot.engines.profile?.(model);
  const action = {
    type: transfer ? 'transfer' : 'turn',
    model,
    effort: chat.effort,
    question,
    packet,
    grants: used,
    profile: profile?.id,
    intent,
    chatId: chat.id,
    ok: snapshot.ok,
    warnings,
    revision: dot.generation,
  };
  signal.throwIfAborted();
  if (!cloud) return finish(dot, action, signal);
  const label = transfer ? 'Antigravity · bilan à usage unique' : spec.name + (web ? ' · Web public' : '');
  return dot.consents.prepare(action, {
    type: action.type,
    model,
    effort: chat.effort,
    label,
    text: packet.input,
    instructions: transfer ? '' : packet.instructions,
    stats: packet.stats,
    filtered: packet.filtered,
    web,
    warnings: [...warnings, profile?.notice].filter(Boolean),
    unshared: packet.filtered > 0,
    note: transfer
      ? 'Seul ce texte sera accessible avec le code pendant trois minutes, pour une lecture.'
      : web
        ? 'Cette recherche est indépendante. Rien de la discussion, des projets ni de la mémoire n’est joint.'
        : model === 'astra'
          ? 'Astra consomme le forfait Codex. Ton accord vaut uniquement pour cette question.'
          : 'Tu autorises ce seul envoi au fournisseur. Les extraits affichés seront inclus.',
  });
}
export async function confirm(dot, request, signal) {
  const action = dot.consents.take(request.token);
  check(
    request.explicit === true && action.revision === dot.generation,
    'Le contexte ou les droits ont changé. Recommence.',
    409,
  );
  const chat = getChat(dot.store.data, action.chatId);
  check(chat.model === action.model && chat.effort === action.effort, 'Le modèle a changé. Recommence.', 409);
  check(!dot.demo, 'Confirmation interdite en démonstration.', 403);
  await dot.sources.verify(action.grants, { signal, send: true });
  signal.throwIfAborted();
  if (action.type === 'transfer') return { handoff: dot.consents.offer(action.packet.input, action.grants) };
  check(action.type === 'turn', 'Action inconnue.');
  return finish(dot, action, signal);
}
export async function runProvider(dot, action, signal, background = false) {
  const { packet, model, effort, grants } = action;
  ensureOnline(dot.store.data, packet.web, model);
  check(!dot.demo, 'Les modèles sont coupés dans la démonstration.', 403);
  const start = Date.now();
  let record = null;
  dot.progress('Vérification de ' + modelSpec(model, effort).name);
  try {
    const response = await dot.engines.run({
      model,
      effort,
      input: packet.input,
      instructions: packet.instructions,
      web: packet.web,
      background,
      initiative:
        background &&
        dot.store.data.config.observe === model &&
        grants.length === 1 &&
        dot.store.data.config.backgroundSource === grants[0].key &&
        grants[0].share === true,
      signal,
      profile: action.profile,
      onStep: (s) => dot.progress(s),
      onStart: async (quota) => {
        check(!record, 'Un tour est déjà parti.', 409);
        if (online(model)) enforce(quota, background);
        if (grants.length) await dot.sources.verify(grants, { signal, send: online(model) });
        signal.throwIfAborted();
        check(!dot.store.data.config.paused, 'Dot est en pause.', 409);
        record = dot.store.startCall({
          model,
          effort,
          auto: background,
          chars: packet.stats.chars,
          percent: remaining(quota),
          web: packet.web,
        });
        dot.progress('Réponse de ' + modelSpec(model, effort).name);
      },
    });
    signal.throwIfAborted();
    check(record && response?.text, 'Le modèle n’a pas confirmé le départ.', 502);
    dot.store.endCall(record, 'done', response.usage);
    return { ...response, elapsed: Date.now() - start };
  } catch (e) {
    dot.store.endCall(record, signal.aborted ? 'stopped' : 'error');
    throw e;
  }
}
async function finish(dot, action, signal) {
  const { model, packet, question, chatId, warnings } = action;
  const r = await runProvider(dot, action, signal);
  signal.throwIfAborted();
  const chat = getChat(dot.store.data, chatId);
  const notes = [...warnings, r.warning, checkCitations(r.text, packet.refs)].filter(Boolean);
  return appendReply(
    dot,
    chat,
    question,
    {
      text: r.text,
      warnings: notes,
      steps: r.web || [],
      links: r.links || [],
      refs: packet.refs,
      stats: packet.stats,
      usage: r.usage,
      elapsed: r.elapsed,
      focus: action.intent.focus,
    },
    {
      intent: action.intent,
      ok: action.ok,
      model,
      web: packet.web,
      shareable:
        online(model) &&
        !packet.web &&
        !packet.memories.length &&
        action.grants.length === chat.scope.length &&
        packet.filtered === 0,
    },
  );
}
