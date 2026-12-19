// Une demande Astra ne devient exécutable qu'après sélection explicite sur le client demandeur.
// Ni le texte ni une décision antérieure ne sont enregistrés pour fabriquer un accord.
import { randomUUID, createHash } from 'node:crypto';
import { fail, remaining } from './codex.mjs';

export const ASTRA = 'gpt-6.3-astra';
export const isAstra = (model) => /astra/i.test(String(model));
export function astraConsent(now) {
  const waiting = new Map();
  const clear = () => waiting.clear();
  function check({ request: req, settings: s, choice, task, rights, quota, models }) {
    const at = +now();
    for (const [key, v] of waiting) if (v.until <= at) waiting.delete(key);
    const explicit = req.astra === 'ask';
    const forced = isAstra(choice.model);
    const possible =
      !task &&
      !req.auto &&
      !req.delegate &&
      !req.private &&
      !req.referenceId &&
      !rights.localOnly &&
      rights.share &&
      choice.provider === 'codex' &&
      !choice.private &&
      s.mode !== 'eco' &&
      !(s.savingUntil > at) &&
      remaining(quota) > s.reserve &&
      (!req.remote || (s.remote && s.mobileAstra));
    if (!forced && !explicit && !req.authorization) return null;
    const available = models?.some(
      (m) => m.name === ASTRA && (!m.efforts?.length || m.efforts.includes(choice.effort)),
    );
    if (!possible || !available || !explicit || !req.id || !/^[a-f0-9-]{36}$/i.test(req.client || '')) {
      throw fail('Astra indisponible pour ce modèle, cet appareil, ce profil ou ce quota. Aucun envoi.', 403);
    }
    const hash = createHash('sha256')
      .update(
        JSON.stringify([
          req.id,
          req.client,
          req.astra,
          req.text,
          req.projectId,
          req.threadId,
          !!req.voice,
          !!req.remote,
          req.mode,
          req.effort,
          choice.model,
          choice.effort,
          rights.profile,
          rights.share,
        ]),
      )
      .digest('hex');
    if (req.authorization) {
      const { ticket, decision } = req.authorization;
      const item = waiting.get(ticket);
      waiting.delete(ticket);
      if (!item || item.hash !== hash || item.until <= at || !['astra', 'cancel'].includes(decision))
        throw fail('Accord expiré ou demande modifiée. Aucun envoi.', 409);
      if (decision === 'cancel') return { handled: true, reply: 'Demande annulée.' };

      Object.assign(choice, { model: ASTRA, reason: 'Astra · accord pour cette question' });
      return { accepted: true };
    }
    for (const [key, item] of waiting) if (item.client === req.client) waiting.delete(key);
    if (waiting.size >= 16) waiting.delete(waiting.keys().next().value);
    const ticket = randomUUID();
    waiting.set(ticket, { hash, until: at + 120000, client: req.client });
    return {
      handled: true,
      reply: 'Utiliser Astra pour cette question ? Confirme à l’écran.',
      proposal: {
        ticket,
        effort: choice.effort,
        expiresIn: 120,
        left: remaining(quota),
        reserve: s.reserve,
        profile: choice.profile,
      },
    };
  }
  return { check, clear, cancel: (ticket) => waiting.delete(ticket) };
}
