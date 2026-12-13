/**
 * Catalogue des modèles et niveaux d'effort, partagé par le serveur (validation, commande)
 * et la page (menus). Vérifié le 04/12/2026 avec claude 2.x et agy 1.5.15 :
 *  - Claude : `--model <nom complet>` + `--effort` (low..max acceptés par les 3 modèles).
 *    L'alias « haiku » renvoyait en réalité vers Sonnet : on utilise les noms complets.
 *    Fable 5.2 exige des crédits payants en plus de l'abonnement : non proposé.
 *  - Gemini (agy) : l'effort fait partie du nom du modèle (ex. gemini-4-carbon-low) ;
 *    on passe donc `--model <famille>-<effort>` sans `--effort` (que certains modèles refusent).
 */

export const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'];

export const EFFORT_LABELS = {
  low: 'Rapide (low)',
  medium: 'Équilibré (medium)',
  high: 'Profond (high)',
  xhigh: 'Très profond (xhigh)',
  max: 'Maximum (max)',
};

/** Libellés courts, pour les boutons d'effort toujours visibles (vague 3 de l'audit). */
export const EFFORT_SHORT = { low: 'Rapide', medium: 'Équilibré', high: 'Profond', xhigh: 'Très profond', max: 'Maximum' };

/**
 * Délai par défaut (secondes) selon l'effort, quand la demande n'en fixe pas (09/12/2026). Mesuré sur
 * l'historique : Gemini « Équilibré » 144 s en médiane (347 s pour 9 tours sur 10), « Très profond » 803 s
 * (1 326 s). L'ancien défaut de 180 s coupait des réponses en cours et gaspillait du quota.
 */
export const EFFORT_TIMEOUT_SEC = { low: 300, medium: 600, high: 1200, xhigh: 2400, max: 3600 };

export const MODEL_CATALOG = {
  claude: [
    { id: '', label: 'Par défaut (réglage de Claude Code)', efforts: EFFORT_ORDER },
    { id: 'claude-opus-5-5', label: 'Opus 5.5 — le plus fort, le plus gourmand', efforts: EFFORT_ORDER },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5 — équilibré', efforts: EFFORT_ORDER },
    { id: 'claude-haiku-5-5', label: 'Haiku 5.5 — rapide et économe', efforts: EFFORT_ORDER },
  ],
  agy: [
    { id: '', label: 'Par défaut (réglage d’Antigravity)', efforts: EFFORT_ORDER },
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'], effortInName: true },
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', efforts: ['low', 'medium', 'high'], effortInName: true },
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', efforts: ['low', 'medium', 'high', 'xhigh'], effortInName: true },
    // Orchestrator : effort refusé par agy (« --effort is not supported »), géré par le modèle lui-même.
    { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', efforts: ['medium'], noEffort: true },
    { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)', efforts: ['medium'], noEffort: true },
    { id: 'gemini-pro-orchestrator-argon', label: 'Orchestrator (Argon)', efforts: ['medium'], noEffort: true },
    // Claude proposé par Antigravity (quota Google, faible) : liste vue avec `agy models` le 04/12/2026.
    // GPT retiré d'Antigravity (confirmé par l'utilisateur le 04/12/2026).
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 — via Antigravity, quota faible', efforts: ['low', 'medium', 'high'], effortInName: true },
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 — via Antigravity, quota faible', efforts: ['low', 'medium', 'high'], effortInName: true },
  ],
};

/**
 * IA locale (Ollama, carte graphique de ce PC, version 1.9.0, fiche B4b) : aucun quota. L'effort y règle la
 * réflexion : Rapide = sans réflexion, Équilibré = avec (si le modèle sait réfléchir). La liste suit les modèles
 * réellement installés dans Ollama : le serveur la donne par `setLocalModels`, la page la reçoit avec l'état.
 */
MODEL_CATALOG.local = [
  { id: '', label: 'Par défaut (modèle installé dans Ollama)', efforts: ['low', 'medium'], localModel: 'auto' },
];

const LOCAL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/;
let localKnown = false;
/** Modèles installés dans Ollama : [{ name, sizeGo, think }] ; `suggested` = celui pris par défaut. */
export function setLocalModels({ models = [], suggested = '' } = {}) {
  const ok = models.filter((m) => LOCAL_NAME_RE.test(m?.name || ''));
  const effortsOf = (m) => (m && m.think === false ? ['low'] : ['low', 'medium']);
  const def = ok.find((m) => m.name === suggested) || ok[0];
  MODEL_CATALOG.local.splice(0, MODEL_CATALOG.local.length,
    { id: '', label: def ? `Par défaut (${def.name})` : 'Par défaut (modèle installé dans Ollama)', efforts: effortsOf(def), localModel: def ? def.name : 'auto' },
    ...ok.map((m) => ({ id: m.name, label: m.sizeGo ? `${m.name} — ${String(m.sizeGo).replace('.', ',')} Go` : m.name, efforts: effortsOf(m) })));
  localKnown = ok.length > 0;
}

/** Modèle proposé d'abord : le plus petit généraliste (pas un lecteur d'images, au moins 5 Go s'il y en a un). */
export function suggestLocalModel(models) {
  const general = models.filter((m) => !/ocr|vl\b|vision/i.test(m.name));
  return (general.find((m) => m.sizeGo >= 5) || general[general.length - 1] || models[0])?.name || '';
}

/** Libellés de l'effort pour l'IA locale (il règle la réflexion). */
export const LOCAL_EFFORT_LABELS = { low: 'Sans réflexion (rapide)', medium: 'Avec réflexion (plus lent)' };

/** Catalogue d'une IA : 'claude', 'local' ou, par défaut, 'agy'. */
export function catalogKey(agent) {
  return agent === 'claude' ? 'claude' : agent === 'local' ? 'local' : 'agy';
}

export function findModel(agent, modelId) {
  const list = MODEL_CATALOG[catalogKey(agent)];
  const found = list.find((m) => m.id === (modelId || ''));
  if (found) return found;
  // Liste d'Ollama pas encore lue (Ollama arrêté) : un nom bien formé est admis, l'IA locale vérifie au lancement.
  if (catalogKey(agent) === 'local' && !localKnown && LOCAL_NAME_RE.test(modelId || '')) return { id: modelId, label: modelId, efforts: ['low', 'medium'] };
  return null;
}

/** Ramène l'effort au plus proche niveau disponible pour ce modèle (sans jamais monter). */
export function clampEffort(model, effort) {
  const allowed = model?.efforts || EFFORT_ORDER;
  if (allowed.includes(effort)) return effort;
  const idx = EFFORT_ORDER.indexOf(effort);
  for (let i = idx; i >= 0; i--) {
    if (allowed.includes(EFFORT_ORDER[i])) return EFFORT_ORDER[i];
  }
  return allowed.includes('medium') ? 'medium' : allowed[0];
}

/**
 * Résout le choix (agent, modèle, effort) en options de ligne de commande.
 * Lève une erreur si le modèle n'est pas au catalogue.
 * @returns {{ model: object, modelArg: string, effort: string, passEffort: boolean, label: string }}
 */
export function resolveModelChoice(agent, modelId, effort) {
  const model = findModel(agent, modelId);
  if (!model) {
    throw new Error(`Modèle refusé : "${modelId}" n’est pas au catalogue de NEXUS.`);
  }
  if (model.noEffort) {
    return { model, modelArg: model.id, effort: 'medium', passEffort: false, label: model.label.split(' — ')[0] };
  }
  if (catalogKey(agent) === 'local') {
    const safe = clampEffort(model, EFFORT_ORDER.includes(effort) ? effort : 'low');
    const name = model.localModel || model.id;
    return { model, modelArg: name, effort: safe, passEffort: false, think: safe !== 'low', label: `${name}${safe !== 'low' ? ' (réflexion)' : ''}` };
  }
  const safeEffort = clampEffort(model, EFFORT_ORDER.includes(effort) ? effort : 'medium');
  if (model.effortInName) {
    return { model, modelArg: `${model.id}-${safeEffort}`, effort: safeEffort, passEffort: false, label: `${model.label.split(' — ')[0]} (${safeEffort})` };
  }
  const shortLabel = model.id ? model.label.split(' — ')[0] : 'modèle par défaut';
  return { model, modelArg: model.id, effort: safeEffort, passEffort: true, label: `${shortLabel} (${safeEffort})` };
}

/** Options HTML du menu des modèles (les libellés sont sûrs : constantes ci-dessus). */
export function modelOptionsHtml(agent, selectedId) {
  return MODEL_CATALOG[catalogKey(agent)]
    .map((m) => `<option value="${m.id}" ${m.id === (selectedId || '') ? 'selected' : ''}>${m.label}</option>`)
    .join('');
}

/** Options HTML du menu d'effort, limitées à ce que le modèle accepte. */
export function effortOptionsHtml(agent, modelId, selectedEffort) {
  const model = findModel(agent, modelId) || MODEL_CATALOG[catalogKey(agent)][0];
  if (model.noEffort) {
    return '<option value="medium" selected>Réglé par le modèle lui-même</option>';
  }
  const current = clampEffort(model, selectedEffort || 'medium');
  return model.efforts
    .map((e) => `<option value="${e}" ${e === current ? 'selected' : ''}>${(catalogKey(agent) === 'local' ? LOCAL_EFFORT_LABELS[e] : '') || EFFORT_LABELS[e]}</option>`)
    .join('');
}
