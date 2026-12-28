/**
 * Quelles IA (agy, claude) sont utilisables sur une machine de la flotte.
 * Partagé par le serveur (refus clair au lancement) et la page (Claude grisé / masqué).
 *
 * Une IA est absente si la fiche de la machine ne la déclare pas (champ `agents`),
 * ou si le dernier test réussi de la machine ne l'a pas trouvée (lastCheck.tools[agent] === false).
 * Un test en échec (machine injoignable) ne dit rien sur les outils : il n'exclut rien.
 */
export const AGENT_LABELS = { agy: 'Antigravity (agy)', claude: 'Claude Code', local: 'IA locale (Ollama)' };

/** Même relevé que celui de la barre latérale. Aucun diagnostic local n’est mémorisé sur disque. */
export function localToolsCheck(env) {
  const agy = Boolean(env?.tools?.agy?.available);
  const claude = Boolean(env?.tools?.claude?.available);
  return {
    ok: true, latencyMs: 0, remoteHost: env?.host || 'local', tools: { agy, claude },
    message: agy && claude ? 'Les deux outils sont disponibles sur ce PC.'
      : agy || claude ? 'Un outil disponible sur deux.' : 'Aucun des deux outils détecté sur ce PC.',
  };
}

export function nodeHasAgent(node, agent) {
  if (!node) return true;
  // IA locale (version 1.9.0) : la carte graphique de CE PC seulement, jamais sur une autre machine.
  if (agent === 'local') return node.type !== 'ssh';
  if (Array.isArray(node.agents) && node.agents.length && !node.agents.includes(agent)) return false;
  const check = node.lastCheck;
  if (check && check.ok && check.tools && check.tools[agent] === false) return false;
  return true;
}

/** Première IA disponible sur la machine, en préférant `preferred`. */
export function pickAvailableAgent(node, preferred) {
  if (nodeHasAgent(node, preferred)) return preferred;
  return ['agy', 'claude'].find((a) => nodeHasAgent(node, a)) || preferred;
}

export function agentMissingMessage(node, agent) {
  if (agent === 'local' && node?.type === 'ssh') return 'L’IA locale tourne seulement sur ce PC (sa carte graphique) : choisis la machine « ce PC ».';
  return `${AGENT_LABELS[agent] || agent} n’est pas installé sur « ${node?.name || node?.id || 'cette machine'} » : choisis une autre IA ou une autre machine.`;
}
