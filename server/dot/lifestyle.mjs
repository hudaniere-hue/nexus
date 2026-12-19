// Reconnaissance locale de phrases complètes. Aucune sortie de modèle n’est évaluée ici.
import { midnight } from './budget.mjs';
import { fail } from './codex.mjs';
import { flexible, scope } from './policy.mjs';

export const normal = (text) =>
  String(text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const hour = 3600000;
const phrases = [
  [
    'home',
    /^(?:je suis (?:bien )?rentree?|me (?:re)?voila|je suis (?:de retour|a la maison)|je viens de rentrer|j ai (?:fini|termine) de jouer|j arrete de jouer|(?:re)?passe en mode (?:normal|maison))$/,
  ],
  [
    'gaming',
    /^(?:je (?:vais jouer|joue|lance (?:un|mon) jeu|commence a jouer|vais faire une partie)|(?:active (?:le )?|passe en )?mode (?:gaming|jeu))$/,
  ],
  [
    'work',
    /^(?:je (?:suis|pars|vais|m en vais) (?:au (?:boulot|travail|bureau)|bosser|travailler)|je suis (?:arrive|arrivee) au (?:travail|boulot|bureau)|(?:active (?:le )?|passe en )?mode travail)$/,
  ],
  ['night', /^(?:je vais (?:me coucher|dormir)|(?:active (?:le )?|passe en )?mode nuit)$/],
  ['quiet', /^(?:je suis en (?:reunion|conference|visio)|(?:active (?:le )?|passe en )?mode discret)$/],
  [
    'focus',
    /^(?:je (?:vais )?(?:travaille|travailler) sur (?:mon|le) (?:pc|ordinateur)|(?:active (?:le )?|passe en )?mode productivite)$/,
  ],
  ['saving', /^(?:economise (?:mes|les) quotas(?: aujourd hui)?|mode economie (?:pour )?aujourd hui)$/],
  ['reset', /^(?:annule (?:le |mon )?(?:profil|mode) temporaire|reprends (?:le |mon )?planning habituel)$/],
];
export function lifestyle(text) {
  const part = normal(text)
    .replace(/^(?:bon |ok |allez |salut )?(?:dot )?/, '')
    .replace(/ s il te plait$/, '');
  const duration = part.match(/ (?:pour|pendant) (une|deux|quatre|huit|1|2|4|8|12) (?:heures?|h)$/);
  const key = duration ? part.slice(0, -duration[0].length) : part;
  const name = phrases.find(([, pattern]) => pattern.test(key))?.[0];
  if (!name) return null;
  const hours = duration && ({ une: 1, deux: 2, quatre: 4, huit: 8 }[duration[1]] || Number(duration[1]));
  return { name, hours };
}
export function lifestylePatch(s, intent, remote, at) {
  if (remote && !s.mobileProfiles) throw fail('Changement de profil à distance désactivé sur le PC.', 403);
  const { name, hours } = intent;
  const rights = scope(s, '', at);
  if (!flexible(s.mode) || rights.localOnly)
    throw fail('Ton mode verrouillé reste prioritaire. Vérifie les réglages sur le PC.', 403);
  const end = (n) => +at + (hours || n) * hour;
  const patch = {};
  const labels = {
    home: 'Maison',
    work: 'Travail',
    gaming: 'Gaming',
    night: 'Nuit',
    focus: 'Productivité',
    quiet: 'Discret',
    saving: 'Économie',
    reset: 'Planning habituel',
  };
  let note = '';
  if (name === 'quiet') {
    patch.quietUntil = Math.max(s.quietUntil, end(1));
    note = 'Annonces coupées.';
  } else if (name === 'saving') {
    patch.savingUntil = Math.max(s.savingUntil || 0, hours ? end(hours) : midnight(at));
    note = 'Aucun passage automatique à GPT.';
  } else {
    patch.overrideProfile = name === 'reset' ? '' : name;
    patch.overrideUntil = name === 'reset' ? 0 : end(name === 'work' ? 12 : name === 'night' ? 10 : 8);
    if (name === 'reset' && !remote) {
      patch.savingUntil = 0;
      patch.quietUntil = 0;
    }
    if (name === 'work' || name === 'night')
      note = 'Je privilégie le PC et laisse la priorité aux images et entraînements.';
    if (name === 'gaming') note = 'Je suspends mes calculs sur carte graphique et les annonces.';
    if (name === 'home') note = 'Je mets mes travaux GPU en pause. Dis « quoi de neuf » pour le bilan.';
  }
  const until = patch.overrideUntil || patch.savingUntil || patch.quietUntil;
  const time = until
    ? ' jusqu’à ' + new Date(until).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
    : '';
  return { patch, reply: (labels[name] + time + '. ' + note).trim() };
}
export const deviceQuestion = (text) => {
  const k = normal(text).replace(/^dot /, '');
  if (
    /^(?:quel (?:mode|profil|modele)(?: est actif| utilises tu| tu utilises)?|(?:tu es|on est) (?:en|sur) quel (?:mode|profil|modele)|pourquoi (?:tu utilises|utilises tu) (?:gpt|qwen|le cpu|le gpu)(?: .*)?)$/.test(
      k,
    )
  )
    return 'route';
  if (
    /^(?:(?:est ce que )?(?:je peux|puis je) (?:lancer un jeu|jouer)|(?:etat|statut|charge) (?:du pc|du gpu|de la carte graphique)|qu est ce qui (?:utilise|occupe|tourne sur) (?:le gpu|ma carte graphique|la carte graphique|mon pc)|(?:est ce qu )?(?:il y a )?un entrainement (?:est en cours|tourne(?: toujours| encore)?)|(?:est ce que )?(?:le gpu|la carte graphique) est (?:libre|disponible))$/.test(
      k,
    )
  )
    return 'gpu';
  if (
    /^(?:combien (?:tu (?:m as |as )?consomme|as tu consomme|de jetons as tu utilises)(?: aujourd hui)?|(?:ta|ma) consommation(?: aujourd hui)?|bilan (?:des |de mes )?quotas)$/.test(
      k,
    )
  )
    return 'usage';
  return '';
};
export function consumption(bucket) {
  const rows = Object.values(bucket?.models || {});
  const local = rows.filter((r) => ['local', 'cpu'].includes(r.provider));
  const sum = (items, key) => items.reduce((acc, r) => acc + (r[key] || 0), 0);
  const distance = rows.filter((r) => !local.includes(r));
  const calls = sum(distance, 'calls');
  return (
    'Aujourd’hui, Dot a compté ' +
    calls +
    ' appel' +
    (calls !== 1 ? 's' : '') +
    ' à distance et ' +
    sum(local, 'calls') +
    ' sur le PC. ' +
    sum(distance, 'tokens').toLocaleString('fr-FR') +
    ' jetons distants relevés sur ' +
    sum(distance, 'timed') +
    ' appel(s). Le quota du compte est partagé.'
  );
}
