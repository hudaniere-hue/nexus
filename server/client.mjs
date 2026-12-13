import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Qui a lancé la demande en cours de traitement (vague 4 de l'audit, fiche D6).
 * Les outils de Claude Code (`outils\nexus.mjs`, `demander.mjs`, `fil-gemini.mjs`) envoient l'en-tête
 * `X-Nexus-Client: claude-code` ; la page n'envoie rien. La valeur suit la requête jusqu'au lanceur,
 * qui la note dans l'historique : la page peut alors écrire « lancé par Claude Code ».
 */
const store = new AsyncLocalStorage();
const KNOWN = new Set(['claude-code']);

export function clientFromHeader(value) {
  const v = String(value || '').trim().toLowerCase();
  return KNOWN.has(v) ? v : '';
}

export function runWithClient(by, fn) {
  return store.run({ by: by || '' }, fn);
}

export function currentBy() {
  return store.getStore()?.by || '';
}
