/**
 * Préréglages de l'Arène : remplissent en un clic le mode (duel / relais), les IA, les machines,
 * l'effort et la consigne de relecture. Tout reste modifiable ensuite.
 */
export const ARENA_PRESETS = [
  {
    id: 'relais-relecture',
    label: 'Relecture : Gemini prépare → Claude relit',
    title: 'Gemini prépare (avec tes fichiers joints), puis Claude relit en comparant aux mêmes fichiers.',
    kind: 'relay',
    agentA: 'agy',
    nodeA: 'local',
    effortA: 'medium',
    agentB: 'claude',
    nodeB: 'local',
    effortB: 'high',
    mode: 'plan',
    direct: true,
    reviewInstruction: 'Relis la production de l’étape 1, préparée par Gemini à partir de mes documents (les mêmes fichiers te sont joints). '
      + 'Vérifie chaque affirmation dans ces documents : n’invente rien, et marque [À vérifier] ce que les documents ne permettent pas de confirmer. '
      + 'Signale les erreurs, approximations et oublis. '
      + 'Puis livre une version finale corrigée, en français.',
  },
];

/** Valeurs d'interface (ui.arena*) d'un préréglage ; une machine absente de la flotte retombe sur « local ». */
export function presetUiValues(preset, nodes) {
  const nodeOr = (id) => (nodes.some((n) => n.id === id) ? id : 'local');
  return {
    arenaKind: preset.kind,
    arenaAgentA: preset.agentA,
    arenaNodeAId: nodeOr(preset.nodeA),
    arenaModelA: undefined,
    arenaEffortA: preset.effortA,
    arenaAgentB: preset.agentB,
    arenaNodeBId: nodeOr(preset.nodeB),
    arenaModelB: undefined,
    arenaEffortB: preset.effortB,
    arenaMode: preset.mode,
    arenaDirect: preset.direct,
    arenaReviewInst: preset.reviewInstruction,
  };
}
