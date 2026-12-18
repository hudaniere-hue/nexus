// Règles communes aux appels, au clavier et aux travaux planifiés. Le modèle n'accorde aucun droit.
import { fail } from './codex.mjs';
import { allowance, BANDS, classify, midnight } from './budget.mjs';

export const DEFAULTS = {
  enabled: true,
  paused: false,
  name: 'Dot',
  color: 'iris',
  style: '',
  mode: 'hybrid',
  support: true,
  agenda: 'off',
  courrier: 'off',
  profile: 'auto',
  schedule: [],
  overrideProfile: '',
  overrideUntil: 0,
  local: 'qwen3.5:9b',
  cloud: 'gpt-6-luna',
  power: 'gpt-6.2-sol',
  smart: true,
  expert: false,
  effort: 'medium',
  reserve: 20,
  cooldown: 300,
  maxAuto: 12,
  maxAutoCloud: 12,
  bands: BANDS,
  monitor: false,
  waitMinutes: 0,
  watchResources: false,
  quietUntil: 0,
  spokenEvents: false,
  memory: true,
  summaries: true,
  learning: false,
  remote: false,
  pushEnabled: false,
  pushContact: '',
  cpuBackup: true,
  autonomy: 0,
  projects: {},
};
export const MODES = ['hybrid', 'eco', 'auto', 'local', 'cpu', 'cloud', 'power', 'private'];
export const flexible = (mode) => ['hybrid', 'auto', 'eco'].includes(mode);
export const onDevice = (provider) => provider === 'local' || provider === 'cpu';
export const PROFILES = ['auto', 'work', 'gaming', 'night', 'focus', 'private'];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
export const LOCAL = /^[a-z0-9][a-z0-9_./:-]{0,99}$/i;
export const GPT = /^gpt-[a-z0-9._-]{1,60}$/;
export function validate(ok, message = 'Réglage de Dot invalide.') {
  if (!ok) throw fail(message);
}
export function line(s, max = 500) {
  validate(
    typeof s === 'string' && s.trim().length > 0 && s.length <= max && !s.includes('\0'),
    `Saisis un texte de 1 à ${max} caractères.`,
  );
  return s.trim();
}
function select(value, choices) {
  validate(choices.includes(value));
  return value;
}
function integer(v, low, high) {
  validate(Number.isSafeInteger(v) && v >= low && v <= high);
  return v;
}
function flag(v) {
  validate(typeof v === 'boolean');
  return v;
}
export function settingsPatch(patch, before, projects = []) {
  validate(patch && typeof patch === 'object' && !Array.isArray(patch));
  const result = structuredClone(before);
  for (const [k, v] of Object.entries(patch)) {
    switch (k) {
      case 'mode':
        result.mode = select(v, MODES);
        break;
      case 'agenda':
      case 'courrier':
        result[k] = select(v, ['off', 'files', 'outlook']);
        break;
      case 'profile':
        result.profile = select(v, PROFILES);
        break;
      case 'overrideProfile':
        result.overrideProfile = select(v, ['', ...PROFILES]);
        break;
      case 'color':
        result.color = select(v, ['iris', 'ocean', 'copper', 'rose', 'jade']);
        break;
      case 'effort':
        result.effort = select(v, EFFORTS);
        break;
      case 'name':
        result.name = line(v, 32).replace(/[\r\n]/g, ' ');
        break;
      case 'style':
        result.style = v ? line(v, 900) : '';
        break;
      case 'local':
        validate(
          LOCAL.test(line(v, 100)) && !/cloud|:remote/i.test(v) && !Object.hasOwn(Object.prototype, v),
        );
        result.local = v.trim();
        break;
      case 'cloud':
      case 'power':
        validate(GPT.test(line(v, 64)));
        result[k] = v.trim();
        break;
      case 'enabled':
      case 'pushEnabled':
      case 'paused':
      case 'memory':
      case 'summaries':
      case 'learning':
      case 'remote':
      case 'monitor':
      case 'watchResources':
      case 'spokenEvents':
      case 'cpuBackup':
      case 'support':
      case 'smart':
      case 'expert':
        result[k] = flag(v);
        break;
      case 'pushContact':
        result.pushContact = v ? line(v, 260) : '';
        break;
      case 'reserve':
        result.reserve = integer(v, 1, 100);
        break;
      case 'maxAuto':
      case 'maxAutoCloud':
        result[k] = integer(v, 0, 100);
        break;
      case 'bands': {
        validate(v && typeof v === 'object' && !Array.isArray(v));
        const bands = Object.fromEntries(Object.keys(BANDS).map((key) => [key, integer(v[key], 1, 99)]));
        validate(
          bands.economy >= bands.limited &&
            bands.limited > bands.priority + 1 &&
            bands.priority >= bands.stop &&
            bands.stop >= 2,
          'Vérifie les seuils de quota. Le seuil d’économie doit couvrir les missions secondaires. Laisse au moins un point entre les paliers secondaire et prioritaire. La suspension commence à 2 % au minimum.',
        );
        result.bands = bands;
        break;
      }
      case 'cooldown':
        result.cooldown = integer(v, 0, 1800);
        break;
      case 'autonomy':
        result.autonomy = integer(v, 0, 4);
        break;
      case 'overrideUntil':
        result.overrideUntil = integer(v, 0, Number.MAX_SAFE_INTEGER);
        break;
      case 'waitMinutes':
        result.waitMinutes = integer(v, 0, 1440);
        break;
      case 'quietUntil':
        result.quietUntil = integer(v, 0, Number.MAX_SAFE_INTEGER);
        break;
      case 'schedule':
        validate(Array.isArray(v) && v.length <= 16);
        result.schedule = v.map((p) => {
          validate(
            p &&
              typeof p.start === 'string' &&
              typeof p.end === 'string' &&
              CLOCK.test(p.start) &&
              CLOCK.test(p.end) &&
              p.start !== p.end &&
              Array.isArray(p.days) &&
              p.days.length,
          );
          return {
            profile: select(p.profile, PROFILES),
            days: [...new Set(p.days.map((d) => integer(d, 0, 6)))],
            start: p.start,
            end: p.end,
          };
        });
        break;
      case 'project': {
        validate(v && projects.some((p) => p.id === v.id) && !Object.hasOwn(Object.prototype, v.id));
        result.projects[v.id] = {
          share: flag(v.share),
          private: flag(v.private),
          t3: v.t3 === true && !v.private && v.share === true && v.level === 4,
          level: integer(v.level, 0, 4),
          actions: Array.isArray(v.actions) ? v.actions.slice(0, 12).map((id) => line(id, 80)) : [],
        };
        if (v.private) result.projects[v.id].share = false;
        break;
      }
      default:
        throw fail('Réglage inconnu.');
    }
  }
  return result;
}

export function profileAt(s, now = new Date()) {
  if (s.profile === 'private') return s.profile;
  if (s.overrideUntil > +now && s.overrideProfile) return s.overrideProfile;
  const time = now.toTimeString().slice(0, 5);
  for (const p of s.schedule) {
    const night = p.start > p.end;
    const day = (now.getDay() + (night && time < p.end ? 6 : 0)) % 7;
    if (p.days.includes(day) && (night ? time >= p.start || time < p.end : time >= p.start && time < p.end))
      return p.profile;
  }
  return s.profile;
}

export function scope(s, projectId, now = new Date()) {
  const profile = profileAt(s, now);
  const project = Object.hasOwn(s.projects, projectId) ? s.projects[projectId] : {};
  const confidential = s.mode === 'private' || profile === 'private' || !!project.private;
  return {
    profile,
    confidential,
    localOnly: confidential || onDevice(s.mode),
    share: !projectId || (!!project.share && !confidential),
    level: Math.min(s.autonomy, projectId ? (project.level ?? 1) : 1),
  };
}

// Ne pas exposer les titres des fenêtres, noms de processus ou lignes de commande.
export function gpuReason(g, activeImage, localBusy, margin = 0) {
  if (activeImage) return 'Création d’images en cours';
  if (!g || g.unknown || !g.dedicatedBytes) return 'État GPU inconnu';
  if (g.jeu) return 'Jeu ou appli 3D détecté';
  if (g.textBlockers?.length) return 'Travail GPU en cours';
  if (localBusy) return 'IA locale occupée';
  if (g.libreBytes != null && g.libreBytes < Math.max(3, margin) * 1024 ** 3)
    return 'Mémoire vidéo insuffisante';
  return '';
}

export function decide(s, r, request = {}, now = new Date()) {
  const rules = scope(s, request.projectId || '', now);
  const { profile, confidential } = rules;
  const override = request.mode || '';
  if (override) select(override, MODES);
  const mode = override === 'cpu' ? 'cpu' : rules.localOnly ? s.mode : override || s.mode;
  const localOnly = rules.localOnly || onDevice(mode) || mode === 'private' || !!request.private;
  const gaming = profile === 'gaming';
  const unavailable = gaming
    ? 'Profil Gaming'
    : r.block || (r.game ? 'Jeu détecté' : !r.localReady ? 'Ollama indisponible' : '');
  const budget = allowance(s, r.quota, request, now);
  const cautious = budget.tier !== 'normal';
  const autoCloudFull = request.auto && (r.autoCloudCount || 0) >= s.maxAutoCloud;
  const hybrid = mode === 'hybrid';
  const economy = mode === 'eco';
  const saving = budget.left !== null && budget.left <= (s.bands || BANDS).limited;
  const localWork = hybrid && request.auto && !request.delegate;
  const adaptive =
    (mode === 'auto' || (hybrid && !localWork)) &&
    s.smart &&
    !request.delegate &&
    !localOnly &&
    ['auto', 'focus'].includes(profile) &&
    !r.game &&
    !r.until;
  const difficulty = adaptive ? classify(request.text) : 'simple';
  const promote = difficulty !== 'simple' && !cautious && (!request.projectId || rules.share);
  const wantsCloud =
    ['cloud', 'power'].includes(mode) ||
    promote ||
    (mode === 'auto' && profile === 'focus' && !cautious) ||
    (hybrid &&
      !localWork &&
      !saving &&
      !['work', 'night'].includes(profile) &&
      (!request.projectId || rules.share));
  const noCloud =
    localOnly ||
    economy ||
    (request.remote && !s.remote) ||
    ((hybrid || request.requireProject) && !rules.share);
  const cloudProblem = noCloud
    ? 'Données réservées au local'
    : autoCloudFull
      ? 'Budget cloud quotidien atteint'
      : budget.reason || r.cloudError || '';
  const privateTurn = confidential || localOnly || (!!request.projectId && !rules.share);
  const blocked = (reason, reset = 0) => ({
    provider: '',
    model: '',
    reason,
    profile,
    confidential,
    private: privateTurn,
    reset,
  });
  if (!s.enabled) return blocked('Dot est désactivé');
  if (s.paused) return blocked('Dot est en pause');
  if (request.auto && r.autoCount >= s.maxAuto) return blocked('Budget quotidien atteint', midnight(now));
  const cpu = (reason) => ({
    provider: 'cpu',
    model: 'Qwen3 1,7 B',
    reason,
    profile,
    confidential,
    private: privateTurn,
  });
  if (mode === 'cpu')
    return r.cpuReady ? cpu('Processeur uniquement') : blocked(r.cpuBlock || 'Modèle CPU absent');
  if (request.auto && (['work', 'night'].includes(profile) || economy) && flexible(mode) && unavailable)
    return blocked(unavailable + ' · priorité locale');
  if (
    ((profile === 'work' && flexible(mode)) || economy || (hybrid && saving)) &&
    unavailable &&
    r.cpuReady &&
    s.cpuBackup &&
    !request.auto &&
    !request.delegate
  ) {
    return cpu(economy || saving ? 'Économie · priorité au local' : 'Travail · priorité au local');
  }
  if (!unavailable && (localOnly || !wantsCloud || (flexible(mode) && cloudProblem))) {
    return {
      provider: 'local',
      model: s.local,
      reason: localOnly
        ? 'Local uniquement'
        : economy
          ? 'Économie · priorité au local'
          : localWork
            ? 'Travail de fond · priorité au local'
            : autoCloudFull
              ? 'Budget cloud atteint · local'
              : cautious && budget.left !== null
                ? 'Économie de quota · local'
                : 'Carte disponible',
      profile,
      confidential,
      private: privateTurn,
    };
  }
  if (cloudProblem) {
    if (
      unavailable &&
      s.cpuBackup &&
      r.cpuReady &&
      !request.auto &&
      !request.delegate &&
      (flexible(mode) || localOnly)
    ) {
      return cpu('Secours sur processeur · ' + (localOnly ? unavailable : cloudProblem));
    }
    return blocked(
      [unavailable, cloudProblem].filter(Boolean).join(' · '),
      autoCloudFull ? midnight(now) : budget.reset,
    );
  }
  const power = mode === 'power' || promote;
  const expert = promote && difficulty === 'expert' && s.expert;
  const effort = select(request.effort || s.effort, EFFORTS);
  let model = expert ? 'gpt-6.3-astra' : power ? s.power : s.cloud;
  let reason = promote
    ? expert
      ? 'Expertise approfondie autorisée'
      : 'Demande complexe'
    : mode === 'power'
      ? 'Performance'
      : hybrid
        ? 'GPT principal · soutien local'
        : unavailable || 'Choix du profil';
  if (promote && r.catalog?.length) {
    const available = (name) =>
      r.catalog.some((m) => m.name === name && (!m.efforts || m.efforts.includes(effort)));
    if (!available(model)) {
      model = available(s.power) ? s.power : s.cloud;
      reason = 'Choix automatique · modèle supérieur indisponible';
    }
  }
  if (flexible(mode) && cautious) reason += ' · économie de quota';
  return {
    provider: 'codex',
    model,
    effort,
    reason,
    difficulty,
    profile,
    confidential,
    private: false,
  };
}
