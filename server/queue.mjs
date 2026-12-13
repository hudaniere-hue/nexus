/**
 * File d'attente des IA (vague 4 de l'audit, fiche A6b).
 *
 * Décision de l'utilisateur (09/12/2026) : par Antigravity le quota part vite, donc deux Gemini à la fois
 * au plus, dont un seul « long » (effort Profond ou plus, ou modèle qui règle son effort lui-même).
 * Une demande courte peut donc partir pendant qu'une longue tourne. Claude : deux à la fois.
 * Sur une erreur de quota (429) avec heure de remise à zéro, la voie Gemini se met en pause jusqu'à cette
 * heure plus une minute ; les demandes en attente y restent et repartent seules.
 *
 * La file est en mémoire : au redémarrage de NEXUS, les demandes en attente sont marquées « interrompues »
 * comme les demandes en cours (server/store.mjs). Gemini Drive et les images ne passent pas par ici.
 */

export const DEFAULT_QUEUE = { agy: 2, agyLong: 1, claude: 2 };
/** IA locale (version 1.9.0) : une seule réponse à la fois, la carte graphique ne fait qu'un travail. Pas réglable. */
export const LOCAL_LANE_LIMIT = 1;
export const QUEUE_MAX = 6;
/** Marge après l'heure de remise à zéro annoncée par Antigravity. */
export const PAUSE_MARGIN_MS = 60 * 1000;
const LONG_EFFORTS = new Set(['high', 'xhigh', 'max']);
const LANE_KEYS = ['agy', 'claude', 'local'];

let nowFn = () => Date.now();
let limits = { ...DEFAULT_QUEUE };
let seq = 0;
const lanes = new Map(LANE_KEYS.map((key) => [key, { running: [], waiting: [], pausedUntil: 0, pauseReason: '', timer: null }]));

/** Voie d'une IA : tous les `agy` partagent le même quota, quel que soit le PC. Les autres agents ne sont pas limités. */
export function laneOf(agent) {
  return LANE_KEYS.includes(agent) ? agent : '';
}

/** « long » : effort Profond ou plus. Pour Gemini, un modèle sans effort (Orchestrator) compte comme long. */
export function kindOf(agent, effort) {
  if (LONG_EFFORTS.has(effort)) return 'long';
  return agent === 'agy' && !effort ? 'long' : 'short';
}

/** Réglage `queue` lu et borné (valeurs absentes ou invalides : celles par défaut). */
export function cleanQueueSettings(raw) {
  const int = (v, def) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && n >= 1 && n <= QUEUE_MAX ? n : def;
  };
  const agy = int(raw?.agy, DEFAULT_QUEUE.agy);
  return { agy, agyLong: Math.min(agy, int(raw?.agyLong, DEFAULT_QUEUE.agyLong)), claude: int(raw?.claude, DEFAULT_QUEUE.claude) };
}

export function applyQueueSettings(raw) {
  limits = cleanQueueSettings(raw);
  for (const key of LANE_KEYS) schedule(key);
  return { ...limits };
}

function isPaused(lane) {
  if (lane.pausedUntil && lane.pausedUntil <= nowFn()) clearPause(lane);
  return Boolean(lane.pausedUntil);
}

function clearPause(lane) {
  lane.pausedUntil = 0;
  lane.pauseReason = '';
  if (lane.timer) clearTimeout(lane.timer);
  lane.timer = null;
}

function fits(key, lane, ticket) {
  if (isPaused(lane)) return false;
  if (key === 'agy') {
    if (lane.running.length >= limits.agy) return false;
    return ticket.kind !== 'long' || lane.running.filter((t) => t.kind === 'long').length < limits.agyLong;
  }
  return lane.running.length < (key === 'local' ? LOCAL_LANE_LIMIT : limits[key]);
}

/** Fait partir, dans l'ordre d'arrivée, toutes les demandes en attente qui ont une place. */
function schedule(key) {
  const lane = lanes.get(key);
  for (const ticket of [...lane.waiting]) {
    if (!fits(key, lane, ticket)) continue;
    lane.waiting.splice(lane.waiting.indexOf(ticket), 1);
    ticket.startedAt = nowFn();
    lane.running.push(ticket);
    ticket.resolve(grant(key, ticket, false));
  }
}

function grant(key, ticket, cancelled) {
  let released = false;
  return {
    cancelled,
    waited: ticket.waited,
    waitedMs: Math.max(0, (ticket.startedAt || nowFn()) - ticket.enqueuedAt),
    release: () => {
      if (released) return;
      released = true;
      const lane = lanes.get(key);
      const i = lane.running.indexOf(ticket);
      if (i >= 0) lane.running.splice(i, 1);
      schedule(key);
    },
  };
}

/**
 * Demande une place. La promesse se résout quand la demande peut partir : `{ cancelled, waited, waitedMs, release }`.
 * `release()` est à appeler à la fin de l'exécution, quoi qu'il arrive. `onWait(position)` est appelé une fois
 * si la demande doit attendre. Une demande retirée de la file se résout avec `cancelled: true`.
 */
export function acquire({ runId = '', slot = 'A', agent, effort = '', onWait = null }) {
  const key = laneOf(agent);
  if (!key) return Promise.resolve({ cancelled: false, waited: false, waitedMs: 0, release: () => {} });
  const lane = lanes.get(key);
  const ticket = { n: ++seq, runId, slot, agent, effort, kind: kindOf(agent, effort), enqueuedAt: nowFn(), startedAt: 0, waited: false, resolve: null };
  return new Promise((resolve) => {
    ticket.resolve = resolve;
    lane.waiting.push(ticket);
    schedule(key);
    const position = lane.waiting.indexOf(ticket);
    if (position >= 0) {
      ticket.waited = true;
      if (onWait) onWait(position + 1);
    }
  });
}

/** Retire de la file les entrées en attente d'une demande (toutes, ou celle d'un seul emplacement). Renvoie leur nombre. */
export function cancelWaiting(runId, slot = '') {
  let count = 0;
  for (const key of LANE_KEYS) {
    const lane = lanes.get(key);
    for (const ticket of [...lane.waiting]) {
      if (ticket.runId !== runId || (slot && ticket.slot !== slot)) continue;
      lane.waiting.splice(lane.waiting.indexOf(ticket), 1);
      ticket.resolve(grant(key, ticket, true));
      count += 1;
    }
  }
  return count;
}

/** « Passer devant » : la demande en attente prend la tête de sa voie. */
export function moveFirst(runId) {
  let moved = false;
  for (const key of LANE_KEYS) {
    const lane = lanes.get(key);
    const mine = lane.waiting.filter((t) => t.runId === runId);
    if (!mine.length) continue;
    lane.waiting = [...mine, ...lane.waiting.filter((t) => t.runId !== runId)];
    moved = true;
    schedule(key);
  }
  return moved;
}

/** Met une voie en pause jusqu'à une heure donnée (millisecondes). Ce qui tourne continue ; rien de nouveau ne part. */
export function pauseLane(key, untilMs, reason = '') {
  const lane = lanes.get(key);
  const until = Number(untilMs);
  if (!lane || !Number.isFinite(until) || until <= nowFn()) return false;
  clearPause(lane);
  lane.pausedUntil = until;
  lane.pauseReason = reason;
  lane.timer = setTimeout(() => tickQueue(), Math.min(until - nowFn() + 50, 2 ** 31 - 1));
  lane.timer.unref?.();
  return true;
}

/** Erreur de quota de Gemini vue par le lanceur : pause jusqu'à la remise à zéro annoncée, plus une minute. */
export function pauseAgyForQuota(resetAt) {
  const at = resetAt ? new Date(resetAt).getTime() : NaN;
  return pauseLane('agy', at + PAUSE_MARGIN_MS, 'quota');
}

/** « Réessayer maintenant » : lève la pause d'une voie (ou de toutes). */
export function resumeLane(key = '') {
  for (const k of key ? [key] : LANE_KEYS) {
    const lane = lanes.get(k);
    if (!lane) continue;
    clearPause(lane);
    schedule(k);
  }
}

/** Relit les pauses arrivées à leur heure et fait repartir ce qui peut l'être. */
export function tickQueue() {
  for (const key of LANE_KEYS) schedule(key);
}

export function isWaiting(runId) {
  return LANE_KEYS.some((key) => lanes.get(key).waiting.some((t) => t.runId === runId));
}

/** Nombre de demandes devant celle-ci dans sa voie (0 : la prochaine), ou -1 si elle n'attend pas. */
export function waitingPosition(runId) {
  for (const key of LANE_KEYS) {
    const i = lanes.get(key).waiting.findIndex((t) => t.runId === runId);
    if (i >= 0) return i;
  }
  return -1;
}

/** Photo de la file : limites, pauses, ce qui tourne et ce qui attend, dans l'ordre. */
export function queueState() {
  const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
  const item = (t, i) => ({ runId: t.runId, slot: t.slot, agent: t.agent, effort: t.effort, lane: t.kind, enqueuedAt: iso(t.enqueuedAt), startedAt: iso(t.startedAt), position: i + 1 });
  const out = { limits: { ...limits }, lanes: {} };
  for (const key of LANE_KEYS) {
    const lane = lanes.get(key);
    const paused = isPaused(lane);
    out.lanes[key] = {
      pausedUntil: paused ? iso(lane.pausedUntil) : null,
      pauseReason: paused ? lane.pauseReason : '',
      running: lane.running.map(item),
      waiting: lane.waiting.map(item),
    };
  }
  return out;
}

/** Dirait-on « part tout de suite » pour une nouvelle demande de cette IA à cet effort ? Ne réserve rien. */
export function wouldWait(agent, effort) {
  const key = laneOf(agent);
  if (!key) return { wait: false, ahead: 0, pausedUntil: null };
  const lane = lanes.get(key);
  const paused = isPaused(lane);
  const free = fits(key, lane, { kind: kindOf(agent, effort) });
  return { wait: !free, ahead: lane.waiting.length, pausedUntil: paused ? new Date(lane.pausedUntil).toISOString() : null };
}

/** Tests seulement : file vidée, limites et horloge au choix. */
export function resetQueueForTests({ settings = null, now = null } = {}) {
  for (const key of LANE_KEYS) {
    const lane = lanes.get(key);
    clearPause(lane);
    lane.running = [];
    lane.waiting = [];
  }
  limits = cleanQueueSettings(settings || DEFAULT_QUEUE);
  nowFn = now || (() => Date.now());
}
