// Contrat réduit des compagnons. Seulement la discussion générale, aucun réglage d'autorisation.
import { fail } from './codex.mjs';
import { scope, line, validate } from './policy.mjs';
import { commandIntent } from '../../public/js/dot/commands.mjs';
import { firstSentence, speechChunks, addressed } from '../../public/js/dot/voice.mjs';

export async function companion(dot, request, remote = false) {
  dot.access(remote, '');
  const { op, id } = request;
  const s = dot.store.state.settings;
  const status = async () => {
    const info = await dot.status(remote, request.known);
    dot.access(remote, '');
    const current = dot.store.state.settings;
    return {
      version: 4,
      name: current.name,
      mode: current.mode,
      paused: current.paused || !current.enabled,
      voice: !!info.voice,
      notice: info.notice && !info.notice.private ? info.notice.id : '',
      quiet: !!info.quiet,
      economy: !remote && ['hybrid', 'auto', 'eco'].includes(current.mode) && !scope(current, '').localOnly,
    };
  };
  if (op === 'status') return status();
  if (!s.enabled || s.paused) throw fail('Dot est en pause.', 409);
  if (op === 'reminders') {
    const now = Date.now();
    const reminders = dot.store.state.tasks
      .filter((t) => {
        if (
          t.kind !== 'reminder' ||
          t.projectId ||
          t.private ||
          t.status !== 'pending' ||
          !['once', 'daily', 'weekly'].includes(t.when) ||
          !Number.isFinite(t.next) ||
          t.next <= now ||
          t.next > now + 7 * 86400000 ||
          t.next <= s.quietUntil
        )
          return false;
        const r = scope(s, '', new Date(t.next));
        return !r.localOnly && !['gaming', 'night'].includes(r.profile);
      })
      .sort((a, b) => a.next - b.next)
      .slice(0, 32)
      .map((t) => ({ id: t.id, at: t.next }));
    return { reminders };
  }
  if (op === 'engine') {
    if (remote || scope(s, '').localOnly || !['hybrid', 'auto', 'eco'].includes(s.mode))
      throw fail('Mode réservé au PC ou verrouillé.', 403);
    validate(['hybrid', 'eco'].includes(request.mode));
    await dot.configure({ mode: request.mode }, dot.store.state.rev);
    return {
      handled: true,
      mode: request.mode,
      reply: request.mode === 'eco' ? 'Économie activée.' : 'Retour à GPT.',
    };
  }
  validate(
    typeof id === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id),
    'Identifiant de dialogue invalide.',
  );
  if (op === 'ask') {
    const text = line(request.text, 3500);
    const intent = commandIntent(addressed(text, s.name) || text);
    if (intent?.type === 'engine' && !remote)
      return companion(dot, { op: 'engine', mode: intent.mode }, remote);
    if (intent?.type === 'call') return { handled: true, action: intent.action, reply: '' };
    if (intent && (intent.type !== 'quick' || (remote && !['quota', 'brief'].includes(intent.action))))
      return { handled: true, reply: 'Cette opération se prépare dans la page Dot sur le PC.' };
    const result = await dot.start({
      id,
      text,
      voice: request.voice === true,
      projectId: '',
      companion: true,
      quick: intent?.action,
      remote,
    });
    if (result.handled) return result;
    return { id: result.id, duplicate: !!result.duplicate };
  }
  const current = dot.active(remote),
    turn = current?.id === id ? current : dot.store.get(id);
  if (!turn || turn.projectId !== '' || !!turn.remote !== remote || !dot.visible(turn, remote))
    throw fail('Échange indisponible sur cet appareil.', 404);
  if (op === 'stop') return dot.stop(id);
  if (op !== 'poll') throw fail('Fonction du compagnon inconnue.', 404);
  const done = turn.status === 'done';
  const reply = String(turn.reply || '').trimStart();
  const prefix = turn.voice ? firstSentence(reply) : '';
  return {
    id,
    status: turn.status,
    model: turn.model || '',
    reply: reply.slice(0, 32000),
    lead: prefix,
    speech: done && turn.voice ? speechChunks(reply) : [],
    tail: done && prefix ? speechChunks(reply.slice(prefix.length)) : [],
    problem: done || turn.status === 'running' ? '' : 'La demande a été interrompue. Vérifie Dot sur le PC.',
  };
}
