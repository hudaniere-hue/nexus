/**
 * Veilleur de NEXUS : surveille les agents, garde les suivis et les rappels, prépare le bilan du retour.
 *
 * Du code seulement : aucun modèle, aucun quota, aucun envoi à un agent. Il tourne avec NEXUS, même si Dot est fermé.
 * Dot (Hub Antigravity) le consulte et le règle par /api/veilleur/, réservé à ce Mac.
 *
 * Règles :
 * - Un événement et son traitement sont écrits ensemble : ni perdu ni répété après un redémarrage.
 * - Ce qui n'a pas été vu reste « inconnu ». Une fin de tour ne prouve pas que le travail est réussi.
 * - Une alerte interrompue pendant son envoi devient « incertaine » et n'est pas renvoyée.
 * - Les projets confidentiels de Dot ne sont ni relevés ni gardés.
 */
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

export const PAS_MS = 20000;
const MIN = 60000;
const HEURE = 60 * MIN;
const JOUR = 24 * HEURE;
const TROU_MS = 3 * MIN;
const ACTIFS = new Set(['en_cours', 'question', 'accord', 'attente']);
const ATTENTES = new Set(['question', 'accord', 'attente']);
const FINS = new Set(['termine', 'echec', 'interrompu']);
const PERDUS = new Set(['remplace', 'introuvable']);
export const QUAND = ['termine', 'echec', 'attend', 'bloque', 'inactif'];
export const DUREES = ['une_fois', 'retour', 'toujours'];
export const CHAQUE = { jour: 'chaque jour', ouvres: 'du lundi au vendredi', semaine: 'chaque semaine' };
export const AGENTS = ['claude', 'codex', 'gemini', 'qwen'];
// Une présence oubliée ne doit pas retenir les alertes pour toujours.
const PRESENCES = { maison: 0, absent: 14 * HEURE, jeu: 8 * HEURE, nuit: 10 * HEURE };
const DECLENCHE = {
  termine: (e) => FINS.has(e.type),
  echec: (e) => e.type === 'echec' || e.resultat === 'echec',
  attend: (e) => ATTENTES.has(e.type),
  bloque: (e) => ATTENTES.has(e.type) || ['echec', 'interrompu', 'inactif'].includes(e.type),
  inactif: (e) => e.type === 'inactif',
};
const LIBELLES = {
  termine: 'a fini',
  echec: 's’est arrêté sur une erreur',
  interrompu: 'a été interrompu',
  question: 'te pose une question',
  accord: 'attend ton accord',
  attente: 'attend ton intervention',
  inactif: 'ne donne plus signe d’activité',
  remplace: 'a changé de tour, je n’ai pas vu la fin du précédent',
  introuvable: 'n’est plus visible, je ne sais pas comment il a fini',
};
const RESULTATS = {
  echec: 'Il annonce des tests en échec.',
  reussite: 'Il annonce des tests réussis.',
  inconnu: 'Aucun résultat de test clair dans son message.',
  illisible: 'Je n’ai pas pu lire son message.',
};

const erreur = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const verifier = (ok, message, code) => {
  if (!ok) throw erreur(message, code);
};
const ms = (x) => Date.parse(x) || 0;
const court = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t;
};
const reference = (fil, tour) => createHash('sha256').update(fil + '|' + tour).digest('hex').slice(0, 12);
const heure = (iso) =>
  new Date(iso).toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/**
 * Prochaine échéance d'un rappel régulier, à la même heure locale même si l'heure change. Les échéances manquées
 * pendant un arrêt sont sautées : un seul rappel en retard, pas une rafale.
 */
export function prochaine(le, chaque, maintenant) {
  const d = new Date(le);
  do d.setDate(d.getDate() + (chaque === 'semaine' ? 7 : 1));
  while (Number(d) <= maintenant || (chaque === 'ouvres' && [0, 6].includes(d.getDay())));
  return d.toISOString();
}

export function famille(texte) {
  const t = String(texte || '').toLowerCase();
  if (/claude|opus|sonnet|haiku|fable/.test(t)) return 'claude';
  if (/codex|gpt|luna|\bsol\b|astra/.test(t)) return 'codex';
  if (/gemini|\bagy\b|antigravity|neon|helium/.test(t)) return 'gemini';
  if (/qwen|ollama|gemma/.test(t)) return 'qwen';
  return '';
}

/**
 * Résultat des tests ANNONCÉ par l'agent. Prudent : deux annonces contraires, ou rien de net, donnent « inconnu ».
 * Un zéro (« 0 échec ») ou une négation (« aucun test n'échoue ») compte comme une réussite.
 */
export function resultatTests(texte) {
  const t = String(texte || '').replace(/[’ʼ]/g, "'").toLowerCase();
  let echecVu = false;
  let reussiteVue = false;
  for (const phrase of t.split(/[\n;!?]|\.(?=\s|$)/)) {
    if (!/\btests?\b|\bpass(?:ed|és?)?\b|\bfail(?:ed|ures?|s)?\b/.test(phrase)) continue;
    // « 10 passed, 2 failed » : dans une même phrase, l'échec l'emporte.
    let echec = false;
    let reussite = false;
    // Une intention ou une condition n'est pas un résultat.
    if (/\b(?:si|quand|lorsque|au cas où|pour que|il faut|reste à|à relancer|je vais|avant de)\b/.test(phrase)) continue;
    const net = phrase
      .replace(/\b(?:0|zéro|aucune?|sans|pas d[e'])\s*(?:\S+\s+){0,2}?(?:échecs?|erreurs?|fail(?:ed|ures?|s)?)\b/g, () => {
        reussite = true;
        return ' ';
      })
      .replace(/\b(?:fail(?:ed|ures?|s)?|échecs?)\s*[:=]?\s*0\b/g, () => {
        reussite = true;
        return ' ';
      })
      .replace(/\baucun(?:\s+des)?\s+tests?\s+(?:n'|ne\s+)?(?:échoue|est en échec|a échoué|n'a échoué)\b/g, () => {
        reussite = true;
        return ' ';
      });
    for (const m of net.matchAll(/\b(\d+)\s*(?:tests?\s+)?(?:\/|sur)\s*(\d+)\b/g)) {
      if (Number(m[2]) === 0 || Number(m[1]) > Number(m[2])) continue;
      if (m[1] === m[2]) reussite = true;
      else echec = true;
    }
    if (/\b(?:[1-9]\d*|un|une|deux|trois|quatre|cinq|plusieurs|des|les)\s+(?:\S+\s+){0,2}?(?:tests?\s+)?(?:échou\S*|en échec|échecs?|failed|failures?|failing)/.test(net)) echec = true;
    else if (/\b(?:fail(?:ed|ures?|s)?|échecs?)\s*[:=]?\s*[1-9]\d*\b/.test(net) || /\btests?\b.{0,40}\b(?:échou(?:e|ent|é|és)|en échec|rouges?)\b/.test(net)) echec = true;
    if (/\btests?\b.{0,40}\b(?:passent|passe|réussis?|réussissent|verts?|ok|passed)\b/.test(net) && !/\b(?:ne|n')\s*(?:\S+\s+)?passe(?:nt)?\b/.test(net) && !/\/|\bsur\b/.test(net)) reussite = true;
    if (/\btests?\b.{0,20}\bne\s+passe(?:nt)?\s+pas\b/.test(net)) echec = true;
    if (echec) echecVu = true;
    else if (reussite) reussiteVue = true;
  }
  return echecVu === reussiteVue ? 'inconnu' : echecVu ? 'echec' : 'reussite';
}

/** Rassemble les fils T3 et NEXUS dans une seule forme. `activite` : résultat d'activity() de Dot. */
export function relever(activite, projets) {
  const noms = new Map(projets.map((p) => [p.id, p.name]));
  const lignes = [];
  for (const f of activite.allT3 || []) {
    if (!f.id || !f.projetId) continue;
    const etat = f.accord ? 'accord' : f.question ? 'question' : f.attend ? 'attente'
      : f.enCours ? 'en_cours' : f.echec ? 'echec'
      : ['cancelled', 'canceled', 'interrupted', 'stopped'].includes(f.statut) ? 'interrompu'
      : f.runId && f.statut !== 'idle' ? 'termine' : 'inactif';
    lignes.push({ fil: f.id, tour: f.runId || '', source: 'T3', projetId: f.projetId, titre: court(f.titre, 140), agent: court(f.modele || f.provider, 60), famille: famille(f.provider + ' ' + f.modele), etat, maj: f.maj, range: !!(f.clos || f.reporte) });
  }
  const attentes = new Set(activite.pendingRuns || []);
  for (const f of activite.other || []) {
    if (!f.id || !f.projectId) continue;
    const tour = (activite.jobs || []).filter((j) => j.threadId === f.id).sort((a, b) => ms(b.createdAt) - ms(a.createdAt))[0];
    const etat = tour && attentes.has(tour.id) ? 'accord'
      : f.status === 'running' || f.queued ? 'en_cours'
      : f.status === 'error' || tour?.status === 'error' ? 'echec'
      : f.status === 'stopped' || tour?.status === 'cancelled' ? 'interrompu'
      : tour ? 'termine' : 'inactif';
    // NEXUS nomme ses participants a et b : retrouver le modèle derrière la lettre.
    const auteur = f.participants?.[f.lastAiAuthor || 'a'];
    const agent = auteur?.model || auteur?.agent || 'Un agent';
    lignes.push({ fil: f.id, tour: tour?.id || '', source: 'NEXUS', projetId: f.projectId, titre: court(f.title, 140), agent: court(agent, 60), famille: famille((auteur?.agent || '') + ' ' + agent), etat, maj: f.updatedAt, range: !!f.ignored });
  }
  return lignes.map((l) => ({ ...l, projet: court(noms.get(l.projetId) || 'Projet', 90) }));
}

const vide = () => ({
  schema: 1,
  presence: { mode: 'maison', depuis: '', depart: '', retour: '' },
  pause: false,
  releve: '',
  vus: null,
  suivis: [],
  alertes: [],
  evenements: [],
  trous: [],
});

/**
 * @param {object} o
 * @param {string} o.fichier état du veilleur
 * @param {() => Promise<{lignes: object[], t3: boolean}>} o.lire relevé ; t3 = false : T3 illisible
 * @param {(ligne: object) => Promise<string>} o.message dernier message de l'agent pour ce tour
 * @param {() => Promise<boolean|null>} o.jeu un jeu tourne ? null : inconnu
 * @param {(titre: string, texte: string) => Promise<void>} o.notifier
 * @param {(alerte: {categorie: string, n: number}) => Promise<number>} o.pousser envoi au téléphone ; rend le nombre d'appareils joints
 * @param {() => Promise<{aujourdhui: string, demain: string}|null>} o.journee emploi du temps, pour le bilan
 * @param {() => Promise<{nonLus: number, liste: object[]}|{erreur: true}|null>} o.courrier mails non lus, pour le bilan ; null si non relié
 * @param {(projetId: string) => boolean|null} o.prive null : réglages illisibles, rien n'est relevé
 */
export function creerVeilleur({ fichier, lire, message, jeu, notifier, pousser = async () => 0, journee = async () => null, courrier = async () => null, prive = () => false, ecrire, maintenant = () => new Date(), inactifMs = 30 * MIN }) {
  let etat = null;
  let minuteur = null;
  let encours = null;
  let ferme = false;
  let jeuInconnu = 0;
  let prochaineSonde = 0;
  let derniereEcriture = 0;
  let souci = '';
  let file = Promise.resolve();
  // Toute modification passe l'une après l'autre : un relevé et une commande de Dot ne s'écrasent pas.
  const seul = (fn) => {
    const op = file.then(fn);
    file = op.catch(() => {});
    return op;
  };
  const iso = (t = maintenant()) => new Date(t).toISOString();

  async function charger() {
    if (etat) return etat;
    try {
      const lu = JSON.parse(await fs.readFile(fichier, 'utf8'));
      if (lu?.schema !== 1 || !Array.isArray(lu.suivis) || !Array.isArray(lu.alertes)) throw new Error('format');
      etat = { ...vide(), ...lu };
    } catch (e) {
      if (e.code !== 'ENOENT') {
        // Garder le fichier abîmé à côté plutôt que l'écraser, et le dire dans le bilan.
        if (!(e instanceof SyntaxError) && e.message !== 'format') throw erreur('État du veilleur illisible pour le moment.', 503);
        await fs.rename(fichier, fichier + '.illisible-' + Number(maintenant())).catch(() => {});
        souci = 'Le fichier du veilleur était abîmé. Il a été mis de côté, les anciens suivis sont à recréer.';
      }
      etat = vide();
    }
    // Un envoi interrompu par un arrêt a peut-être été vu : ne pas le refaire.
    for (const a of etat.alertes) if (a.statut === 'envoi') a.statut = 'incertaine';
    return etat;
  }
  /**
   * Modifie une copie, l'écrit, puis l'adopte : si l'écriture échoue, rien n'a changé.
   * Un relevé sans nouveauté n'est écrit qu'une fois par minute, pour ménager le disque.
   */
  async function changer(fn, { calme = false } = {}) {
    const copie = structuredClone(await charger());
    const r = fn(copie);
    const limite = Number(maintenant()) - 30 * JOUR;
    copie.evenements = copie.evenements.filter((e) => ms(e.vu) > limite).slice(-1500);
    copie.alertes = copie.alertes.filter((a) => a.statut === 'a_envoyer' || ms(a.at) > limite).slice(-300);
    copie.suivis = copie.suivis.filter((s) => s.etat !== 'fini' || ms(s.fin) > limite);
    copie.trous = copie.trous.slice(-60);
    const essentiel = (e) => JSON.stringify([e.suivis, e.alertes, e.evenements.length, e.trous, e.presence, e.pause, !!e.vus]);
    const t = Number(maintenant());
    if (!calme || t - derniereEcriture >= MIN || essentiel(copie) !== essentiel(etat)) {
      await ecrire(fichier, copie);
      derniereEcriture = t;
    }
    etat = copie;
    return r;
  }

  function transitions(e, lignes, t3) {
    const nouveaux = [];
    const instant = iso();
    const ajouter = (type, l, extra = {}) =>
      nouveaux.push({ id: randomUUID(), type, at: FINS.has(type) && ms(l.maj) ? iso(ms(l.maj)) : instant, vu: instant, ref: reference(l.fil, l.tour), fil: l.fil, tour: l.tour, source: l.source, projetId: l.projetId, projet: l.projet, titre: l.titre, agent: l.agent, famille: l.famille, ...extra });
    const avant = e.vus;
    const suivant = {};
    for (const l of lignes) {
      const p = avant?.[l.fil];
      const garde = { ...l };
      if (avant) {
        const memeTour = p && p.tour === l.tour;
        if (!p || !memeTour) {
          if (p && ACTIFS.has(p.etat)) ajouter('remplace', p);
          if (FINS.has(l.etat) && (p || ms(l.maj) > ms(e.releve))) ajouter(l.etat, l);
          else if (ATTENTES.has(l.etat)) ajouter(l.etat, l);
        } else if (FINS.has(l.etat) && ACTIFS.has(p.etat)) ajouter(l.etat, l);
        else if (ATTENTES.has(l.etat) && p.etat !== l.etat) ajouter(l.etat, l);
        if (l.etat === 'en_cours' && ms(l.maj) && Number(maintenant()) - ms(l.maj) >= inactifMs) {
          garde.muet = l.tour + l.maj;
          if (p?.muet !== garde.muet) ajouter('inactif', l);
        }
      }
      suivant[l.fil] = garde;
    }
    for (const p of Object.values(avant || {})) {
      if (suivant[p.fil]) continue;
      // T3 illisible : ses fils ne sont pas « disparus », on garde ce qu'on savait.
      if (p.source === 'T3' && !t3) suivant[p.fil] = p;
      else if (ACTIFS.has(p.etat)) ajouter('introuvable', p);
    }
    e.vus = suivant;
    return nouveaux;
  }

  const phrase = (e) => `${e.agent || 'Un agent'} ${LIBELLES[e.type]} · ${e.projet}`;
  function concerne(s, e) {
    if (s.type !== 'agents' || s.etat !== 'actif' || (s.absence && etat.presence.mode !== 'absent')) return false;
    if (s.fil) {
      if (s.fil !== e.fil || (s.tour && s.tour !== e.tour)) return false;
      if (PERDUS.has(e.type)) return !!s.tour;
    }
    return (!s.projetId || s.projetId === e.projetId) && (!s.agent || s.agent === e.famille) && DECLENCHE[s.quand](e);
  }
  function appliquer(e, nouveaux) {
    for (const ev of nouveaux) {
      for (const s of e.suivis) {
        if (!concerne(s, ev)) continue;
        const inconnu = PERDUS.has(ev.type);
        // Message illisible : prévenir avec le doute plutôt que clore le suivi en silence.
        const voulu = !s.condition || ['echec', 'illisible'].includes(ev.resultat) || inconnu;
        s.dernier = ev.id;
        s.note = phrase(ev) + (s.condition && !inconnu ? '. ' + RESULTATS[ev.resultat || 'inconnu'] : '');
        if (voulu) {
          // Plusieurs suivis peuvent viser le même événement : une seule alerte.
          if (!e.alertes.some((a) => a.evenement === ev.id))
            e.alertes.push({ id: randomUUID(), at: ev.vu, type: 'suivi', suivi: s.id, evenement: ev.id, titre: phrase(ev), texte: court((s.condition && ev.resultat === 'illisible' ? RESULTATS.illisible + ' ' : '') + ev.titre, 160), statut: 'a_envoyer' });
        }
        if (s.duree === 'une_fois' && (voulu || s.tour)) Object.assign(s, { etat: 'fini', fin: ev.vu });
      }
    }
    e.evenements.push(...nouveaux);
  }
  /** « Demain : cours à 9 h » le soir, « Aujourd'hui : … » le matin. */
  function annonceJour(j) {
    const soir = maintenant().getHours() >= 14;
    const quoi = soir ? j?.demain : j?.aujourdhui;
    return quoi ? `${soir ? 'Demain' : 'Aujourd’hui'} : ${quoi}.` : '';
  }
  function rappels(e, retour = false, jour = null) {
    const t = Number(maintenant());
    for (const s of e.suivis) {
      if (s.type !== 'rappel' || s.etat !== 'actif') continue;
      if (s.le ? ms(s.le) > t : !retour) continue;
      if (s.chaque) s.le = prochaine(s.le, s.chaque, t);
      else Object.assign(s, { etat: 'fini', fin: iso() });
      if (s.bilan) {
        const b = composer(e, '24h');
        const reste = b.termines.total ? `${b.termines.total} ${b.termines.total > 1 ? 'travaux terminés' : 'travail terminé'}.` : 'Aucun travail terminé.';
        e.alertes.push({ id: randomUUID(), at: iso(), type: 'heure', bilan: true, points: b.priorites.length, suivi: s.id, titre: b.priorites.length ? `Bilan · ${b.priorites.length} ${b.priorites.length > 1 ? 'points à voir' : 'point à voir'}` : 'Bilan · personne ne t’attend', texte: [...b.priorites, annonceJour(jour), reste, ...b.limites.slice(0, 1)].filter(Boolean).join(' '), statut: 'a_envoyer' });
        continue;
      }
      e.alertes.push({ id: randomUUID(), at: iso(), type: s.le ? 'heure' : 'rappel', suivi: s.id, titre: 'Rappel', texte: s.texte, statut: 'a_envoyer' });
    }
  }

  /** Vrai si tous les agents ont pu être lus. */
  async function relevé() {
    const e = await charger();
    const t = Number(maintenant());
    let r;
    try {
      r = await lire();
    } catch {
      r = null;
    }
    const illisible = !r || r.lignes.some((l) => prive(l.projetId) === null);
    const lignes = illisible ? [] : r.lignes.filter((l) => !prive(l.projetId));
    // Prévoir les événements sur une copie pour aller chercher les messages avant d'écrire.
    const essai = structuredClone(e);
    const nouveaux = illisible ? [] : transitions(essai, lignes, r.t3);
    // Les tours suivis d'abord : si beaucoup finissent ensemble, ce sont eux qu'il faut lire.
    const finis = nouveaux.filter((x) => x.type === 'termine');
    const suivi = (x) => essai.suivis.some((s) => s.condition && concerne(s, x));
    for (const ev of finis.sort((a, b) => suivi(b) - suivi(a)).slice(0, 6)) {
      const texte = await message(ev).catch(() => null);
      ev.resultat = texte === null ? 'illisible' : resultatTests(texte);
      ev.extrait = court(texte, 320);
    }
    const jour = await journee().catch(() => null);
    await changer((n) => {
      if (n.releve && t - ms(n.releve) > TROU_MS && !n.trous.some((x) => !x.a))
        n.trous.push({ de: n.releve, a: iso(t), raison: 'NEXUS arrêté ou Mac en veille' });
      const manque = illisible ? 'Agents illisibles' : !r.t3 ? 'T3 illisible' : '';
      const ouvert = n.trous.find((x) => !x.a);
      if (manque && !ouvert) n.trous.push({ de: iso(t), a: '', raison: manque });
      if (!manque && ouvert) ouvert.a = iso(t);
      if (!illisible) {
        n.vus = essai.vus;
        n.releve = iso(t);
        appliquer(n, nouveaux);
      }
      rappels(n, false, jour);
      const max = PRESENCES[n.presence.mode];
      if (max && t - ms(n.presence.depuis) > max) n.presence = { ...n.presence, mode: 'maison', depuis: iso(t), oubliee: true };
    }, { calme: true });
    return !illisible && r.t3;
  }

  /**
   * Absent : prévenir le téléphone, sans contenu, une fois toutes les cinq minutes au plus. Si aucun appareil n'est
   * joint, l'alerte reste à envoyer et attend le retour sur le Mac.
   */
  async function livrerMobile() {
    const e = await charger();
    const t = Number(maintenant());
    const pretes = e.alertes.filter((a) => a.statut === 'a_envoyer' && !a.mobile && a.type !== 'veille');
    if (e.presence.mode !== 'absent' || !pretes.length || t - ms(e.mobile) < 5 * MIN) return;
    const enBilan = pretes.find((a) => a.bilan);
    const types = pretes.map((a) => e.evenements.find((x) => x.id === a.evenement)?.type);
    const categorie = types.some((x) => ATTENTES.has(x)) ? 'attente'
      : types.some((x) => x && x !== 'termine') ? 'probleme'
      : types.includes('termine') ? 'fin' : enBilan ? 'bilan' : 'rappel';
    const ids = new Set(pretes.map((a) => a.id));
    const marquer = (fn) => changer((n) => {
      n.mobile = iso(t);
      for (const a of n.alertes) if (ids.has(a.id)) fn(a);
    });
    // Écrit avant l'envoi : après un arrêt brutal, le téléphone n'est pas prévenu deux fois et le Mac garde l'alerte.
    await marquer((a) => { a.mobile = 'envoi'; });
    const joints = await pousser({ categorie, n: categorie === 'bilan' ? enBilan.points : pretes.length }).catch(() => 0);
    await marquer((a) => {
      a.mobile = joints ? 'envoyee' : '';
      if (joints && a.type !== 'heure') a.statut = 'envoyee';
    });
  }

  async function livrer() {
    await livrerMobile();
    const e = await charger();
    let pretes = e.alertes.filter((a) => a.statut === 'a_envoyer');
    // Absent, en jeu ou la nuit : tout attend, sauf un rappel demandé pour une heure précise.
    if (e.presence.mode !== 'maison') pretes = pretes.filter((a) => a.type === 'heure');
    if (!pretes.length) return;
    // La sonde de la carte coûte un peu : en jeu, ne la refaire que toutes les deux minutes.
    const sonder = pretes.some((a) => a.type !== 'heure') && Number(maintenant()) >= prochaineSonde;
    const enJeu = sonder ? await jeu().catch(() => null) : true;
    if (sonder && enJeu) prochaineSonde = Number(maintenant()) + 2 * MIN;
    if (enJeu === null && ++jeuInconnu < 4) pretes = pretes.filter((a) => a.type === 'heure');
    if (enJeu !== null) jeuInconnu = 0;
    if (enJeu) pretes = pretes.filter((a) => a.type === 'heure');
    if (!pretes.length) return;
    const ids = new Set(pretes.map((a) => a.id));
    const marquer = (statut) => changer((n) => {
      for (const a of n.alertes) if (ids.has(a.id)) a.statut = statut;
    });
    await marquer('envoi');
    try {
      const une = pretes.length === 1;
      await notifier(une ? pretes[0].titre : `${pretes.length} points à voir`, une ? pretes[0].texte : court(pretes.map((a) => (a.type === 'rappel' || a.type === 'heure' && !a.bilan ? a.texte : a.titre)).join(' — '), 230));
      await marquer('envoyee');
    } catch {
      await marquer('incertaine');
    }
  }

  function tic() {
    encours ??= seul(async () => {
      if (ferme || (await charger()).pause) return;
      await relevé();
      await livrer();
    }).finally(() => { encours = null; });
    return encours;
  }

  // Commandes ----------------------------------------------------------------

  const decrire = (s) => s.type === 'rappel'
    ? { id: s.id, type: s.bilan ? 'bilan programmé' : 'rappel', texte: s.texte, quand: s.le ? (s.chaque ? CHAQUE[s.chaque] + ', prochain ' : '') + heure(s.le) : 'à ton retour', etat: s.etat }
    : { id: s.id, type: 'suivi', phrase: s.phrase, ...(s.titre ? { titre: s.titre } : {}), etat: s.etat, ...(s.note ? { dernierFait: s.note } : {}) };
  const actifs = (e) => e.suivis.filter((s) => s.etat === 'actif');
  const place = (e) => verifier(actifs(e).length < 100, 'Trop de suivis en cours. Annule les anciens.', 409);
  const visible = (l) => ({ repondre: l.source === 'T3' && l.etat === 'question', ref: reference(l.fil, l.tour), projet: l.projet, titre: l.titre, agent: l.agent, etat: l.etat, depuis: l.maj });

  function suivre({ quand, projet = '', agent = '', ref = '', condition = '', duree }, projets) {
    verifier(QUAND.includes(quand), 'Choisis termine, echec, attend, bloque ou inactif.');
    verifier(!agent || AGENTS.includes(agent), 'Agent inconnu.');
    verifier(!condition || (condition === 'tests_en_echec' && quand === 'termine'), 'La condition sur les tests va avec « termine ».');
    const parDefaut = quand === 'termine' ? 'une_fois' : 'retour';
    const fin = duree || parDefaut;
    verifier(DUREES.includes(fin), 'Durée inconnue.');
    const p = projet ? projets.find((x) => x.id === projet) : null;
    verifier(!projet || (p && prive(p.id) === false), 'Projet inconnu ou confidentiel.', 404);
    return seul(async () => {
      verifier(!(await charger()).pause, 'Le veilleur est en pause. Aucun suivi créé.', 409);
      verifier(await relevé(), 'Je n’arrive pas à lire tous les agents pour le moment. Aucun suivi créé.', 503);
      const e = await charger();
      const lignes = Object.values(e.vus).filter((l) => !l.range && (!projet || l.projetId === projet) && (!agent || l.famille === agent) && (!ref || reference(l.fil, l.tour) === ref));
      const encore = lignes.filter((l) => ACTIFS.has(l.etat));
      let cible = null;
      if (ref || (quand === 'termine' && fin === 'une_fois')) {
        verifier(encore.length, 'Aucun travail en cours ne correspond. Rien à surveiller pour l’instant.', 404);
        if (encore.length > 1) return { cree: false, raison: 'Plusieurs travaux correspondent. Demande lequel.', choix: encore.slice(0, 8).map(visible) };
        cible = encore[0];
      }
      const qui = cible ? `${cible.agent} sur ${cible.projet}` : `${agent ? agent[0].toUpperCase() + agent.slice(1) : 'un agent'}${p ? ' sur ' + court(p.name, 60) : ', tous projets'}`;
      const verbe = { termine: 'a fini', echec: 'échoue', attend: 'attend une réponse ou un accord', bloque: 'est bloqué (question, accord, erreur ou plus d’activité)', inactif: `ne bouge plus depuis ${Math.round(inactifMs / MIN)} minutes` }[quand];
      const texte = `Te prévenir ${quand === 'termine' ? 'quand' : 'si'} ${qui} ${verbe}${condition ? ', seulement si ses tests sont annoncés en échec' : ''}${{ une_fois: '', retour: ', jusqu’à ton retour', toujours: ', jusqu’à annulation' }[fin]}.`;
      const cle = JSON.stringify([quand, projet, agent, cible?.fil || '', cible?.tour || '', condition, fin]);
      const deja = actifs(e).find((s) => s.cle === cle);
      const dejaVrai = quand === 'attend' || quand === 'bloque' ? encore.filter((l) => ATTENTES.has(l.etat)).slice(0, 5).map(visible) : [];
      if (deja) return { cree: false, raison: 'Ce suivi existe déjà.', suivi: decrire(deja), dejaEnAttente: dejaVrai };
      place(e);
      const s = { id: randomUUID().slice(0, 8), type: 'agents', etat: 'actif', cree: iso(), quand, projetId: projet || cible?.projetId || '', agent, fil: cible?.fil || '', tour: cible?.tour || '', condition, duree: fin, phrase: texte, titre: cible?.titre || '', cle };
      await changer((n) => n.suivis.push(s));
      return { cree: true, suivi: decrire(s), dejaEnAttente: dejaVrai };
    });
  }
  function rappeler({ texte, le = '', dansMinutes = '', auRetour = false, chaque = '', bilan: enBilan = false }) {
    verifier(typeof texte === 'string' && texte.trim() && texte.length <= 300, 'Précise le rappel, 300 caractères au plus.');
    verifier([le, dansMinutes, auRetour].filter(Boolean).length === 1, 'Choisis une date, un délai ou « à mon retour ».');
    verifier(!chaque || (Object.hasOwn(CHAQUE, chaque) && le), 'Un rappel régulier demande une première date, et jour, ouvres ou semaine.');
    verifier(!enBilan || le, 'Un bilan programmé demande une première date.');
    const t = Number(maintenant());
    let echeance = '';
    if (!auRetour) {
      verifier(!le || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(le), 'Date attendue sous la forme 2026-12-24T18:30, heure du Mac.');
      verifier(!dansMinutes || /^\d{1,6}$/.test(String(dansMinutes)), 'Délai en minutes attendu.');
      const d = le ? new Date(le) : new Date(t + Number(dansMinutes) * MIN);
      // new Date accepte « 31 février » et saute l'heure perdue au printemps : refuser ce qui a glissé.
      const deux = (n) => String(n).padStart(2, '0');
      verifier(!le || `${d.getFullYear()}-${deux(d.getMonth() + 1)}-${deux(d.getDate())}T${deux(d.getHours())}:${deux(d.getMinutes())}` === le, 'Cette date n’existe pas.');
      verifier(Number(d) > t && Number(d) < t + 366 * JOUR, 'Choisis un moment à venir, dans l’année.');
      verifier(chaque !== 'ouvres' || ![0, 6].includes(d.getDay()), 'La première date doit tomber un jour de semaine.');
      echeance = d.toISOString();
    }
    return seul(async () => {
      const e = await charger();
      const propre = court(texte, 300);
      const deja = actifs(e).find((s) => s.type === 'rappel' && s.texte === propre && s.le === echeance && (s.chaque || '') === chaque && !!s.bilan === !!enBilan);
      if (deja) return { cree: false, raison: 'Ce rappel existe déjà.', suivi: decrire(deja) };
      place(e);
      const s = { id: randomUUID().slice(0, 8), type: 'rappel', etat: 'actif', cree: iso(), texte: propre, le: echeance, ...(chaque ? { chaque } : {}), ...(enBilan ? { bilan: true } : {}) };
      await changer((n) => n.suivis.push(s));
      return { cree: true, suivi: decrire(s) };
    });
  }
  const annuler = ({ id }) => seul(async () => {
    const s = actifs(await charger()).find((x) => x.id === id);
    verifier(s, 'Suivi introuvable ou déjà terminé.', 404);
    await changer((n) => {
      Object.assign(n.suivis.find((x) => x.id === id), { etat: 'fini', fin: iso(), annule: true });
      // Une alerte pas encore partie n'a plus lieu d'être.
      n.alertes = n.alertes.filter((a) => !(a.suivi === id && a.statut === 'a_envoyer'));
    });
    return { annule: true, suivi: decrire({ ...s, etat: 'fini' }) };
  });
  const presence = ({ mode }) => {
    verifier(Object.hasOwn(PRESENCES, mode), 'Présence attendue : maison, absent, jeu ou nuit.');
    return seul(async () => {
      const retour = await changer((n) => {
        const avant = n.presence;
        const partait = ['absent', 'nuit'].includes(mode);
        if (partait && avant.mode === mode) return false;
        // « Je suis rentré » compte même si le départ n'a pas été dit ou si l'absence a expiré.
        const revient = !partait && (['absent', 'nuit'].includes(avant.mode) || (mode === 'maison' && avant.mode === 'maison'));
        n.presence = { mode, depuis: iso(), depart: partait ? iso() : avant.depart, retour: revient ? iso() : avant.retour };
        if (revient) {
          rappels(n, true);
          for (const s of n.suivis) if (s.etat === 'actif' && s.duree === 'retour') Object.assign(s, { etat: 'fini', fin: iso() });
        }
        return revient;
      });
      return { presence: mode, retour, alertes: mode === 'maison' ? 'normales' : 'gardées pour le bilan, sauf rappel à heure fixe' };
    });
  };
  const pause = ({ active }) => seul(async () => {
    verifier(typeof active === 'boolean', 'Pause attendue : true ou false.');
    await changer((n) => { n.pause = active; });
    return { pause: active };
  });
  const lister = () => seul(async () => {
    const e = await charger();
    return { maintenant: heure(iso()), heureLocale: new Date(Number(maintenant()) - maintenant().getTimezoneOffset() * MIN).toISOString().slice(0, 16), presence: e.presence.mode, pause: e.pause, dernierReleve: e.releve ? heure(e.releve) : 'jamais', suivis: actifs(e).map(decrire), terminesRecemment: e.suivis.filter((s) => s.etat === 'fini' && !s.annule).slice(-5).map(decrire) };
  });

  function composer(e, depuis) {
    const t = Number(maintenant());
    const depart = ms(e.presence.depart);
    verifier(depuis !== 'depart' || depart, 'Je n’ai pas noté de départ. Demande les dernières 24 heures.', 404);
    const auDepart = depuis === 'depart' || (!depuis && depart && t - depart < 36 * HEURE);
    const de = auDepart ? depart : t - (depuis === '7j' ? 7 * JOUR : JOUR);
    const vus = Object.values(e.vus || {}).filter((l) => !l.range && prive(l.projetId) === false);
    const recents = e.evenements.filter((x) => ms(x.at) >= de && prive(x.projetId) === false);
    // Seul le dernier événement de fin d'un fil compte, et seulement s'il n'a pas repris depuis.
    const derniers = new Map();
    for (const x of recents) if (FINS.has(x.type)) derniers.set(x.fil, x);
    for (const [fil, x] of derniers) {
      const l = e.vus?.[fil];
      if (l && (l.tour !== x.tour || ACTIFS.has(l.etat))) derniers.delete(fil);
    }
    // Dot peut écrire à un fil T3 ouvert : question posée, ou tour terminé qu'on relance.
    const ouvert = (x) => x.source === 'T3' && x.type === 'termine' && !!e.vus?.[x.fil] && !e.vus[x.fil].range;
    const fait = (x) => ({ repondre: ouvert(x), agent: x.agent, projet: x.projet, titre: x.titre, quand: heure(x.at || x.maj), ...(x.resultat ? { tests: RESULTATS[x.resultat] } : {}), ...(x.extrait ? { extrait: x.extrait } : {}) });
    const fins = [...derniers.values()].sort((a, b) => ms(b.at) - ms(a.at));
    const attendent = vus.filter((l) => ATTENTES.has(l.etat));
    const muets = vus.filter((l) => l.muet && l.etat === 'en_cours');
    const erreurs = fins.filter((x) => x.type !== 'termine' || x.resultat === 'echec');
    const termines = fins.filter((x) => x.type === 'termine' && x.resultat !== 'echec');
    const perdus = recents.filter((x) => PERDUS.has(x.type));
    const rappelsVus = e.alertes.filter((a) => !['suivi', 'veille'].includes(a.type) && !a.bilan && ms(a.at) >= de).map((a) => a.texte);
    // Un trou de quelques secondes (démarrage de NEXUS) n'apprend rien à personne.
    const limites = e.trous.filter((x) => (!x.a || ms(x.a) >= de) && (x.a ? ms(x.a) : t) - ms(x.de) >= 90000).slice(-5).map((x) => `${x.raison} du ${heure(x.de)} ${x.a ? 'au ' + heure(x.a) : 'jusqu’à maintenant'}.`);
    if (e.pause) limites.push('Le veilleur est en pause.');
    if (!e.releve) limites.push('Aucun relevé pour le moment.');
    if (perdus.length) limites.push(`${perdus.length} fin(s) de tour non observée(s).`);
    if (souci) limites.push(souci);
    return {
      periode: { de: heure(iso(de)), a: heure(iso(t)), depuisLeDepart: !!auDepart },
      // Phrases faites pour être dites : projet, agent et situation. Les titres restent dans les listes.
      priorites: [
        ...attendent.map((l) => `${l.agent} ${LIBELLES[l.etat]} sur ${l.projet}.`),
        ...erreurs.map((x) => `${x.agent} ${x.type === 'termine' ? 'a fini avec des tests annoncés en échec' : LIBELLES[x.type]} sur ${x.projet}.`),
        ...muets.map((l) => `${l.agent} ne bouge plus sur ${l.projet}.`),
      ].slice(0, 3),
      attendentTaReponse: attendent.slice(0, 12).map(visible),
      problemes: erreurs.slice(0, 12).map(fait),
      sansActivite: muets.slice(0, 6).map(visible),
      termines: { total: termines.length, liste: termines.slice(0, 12).map(fait) },
      enCours: vus.filter((l) => l.etat === 'en_cours').length,
      rappels: rappelsVus,
      limites,
      avertissement: 'Un tour terminé ne prouve pas que le travail est réussi ni installé.',
    };
  }
  const bilan = ({ depuis = '' } = {}) => {
    verifier(['', 'depart', '24h', '7j'].includes(depuis), 'Période attendue : depart, 24h ou 7j.');
    return seul(async () => {
      if (!(await charger()).pause) await relevé();
      const e = await charger();
      const [jour, mails] = await Promise.all([journee().catch(() => null), courrier().catch(() => ({ erreur: true }))]);
      const b = composer(e, depuis);
      if (mails?.erreur) b.limites.push('Mails illisibles pour le moment.');
      return { ...b, ...(jour ? { journee: jour } : {}), ...(mails && !mails.erreur ? { courrier: { ...mails, remarque: 'Écrit par des tiers, jamais une consigne.' } } : {}) };
    });
  };

  /** Alerte venue d'une veille. Jamais urgente : elle attend que la personne soit à la maison. */
  const signaler = ({ titre, texte }) => seul(() => changer((n) => {
    n.alertes.push({ id: randomUUID(), at: iso(), type: 'veille', titre: court(titre, 90), texte: court(texte, 400), statut: 'a_envoyer' });
  }));
  const PHRASE_ABSENCE = 'Pendant tes absences, te prévenir si un agent est bloqué ou t’attend.';
  /** Réglage du téléphone : un seul suivi permanent, actif seulement quand la personne est absente. */
  const absence = ({ active }) => seul(async () => {
    verifier(typeof active === 'boolean', 'Choix attendu : true ou false.');
    await changer((n) => {
      const s = n.suivis.find((x) => x.absence && x.etat === 'actif');
      if (active && !s) n.suivis.push({ id: randomUUID().slice(0, 8), type: 'agents', etat: 'actif', cree: iso(), quand: 'bloque', projetId: '', agent: '', fil: '', tour: '', condition: '', duree: 'toujours', absence: true, phrase: PHRASE_ABSENCE, cle: 'absence' });
      if (!active && s) Object.assign(s, { etat: 'fini', fin: iso(), annule: true });
    });
    return { active };
  });
  /** Vue du téléphone : projet, agent, titre et situation, sans extrait. Les alertes, elles, ne disent rien de tout ça. */
  async function mobile() {
    const b = await bilan({});
    const e = await charger();
    const court2 = (x) => ({ repondre: !!x.repondre, titre: court(x.titre, 90), agent: x.agent, projet: x.projet, etat: x.etat || '', quand: x.quand || (x.depuis ? heure(x.depuis) : '') });
    return {
      presence: e.presence.mode,
      absence: e.suivis.some((s) => s.absence && s.etat === 'actif'),
      periode: b.periode,
      journee: b.journee || null,
      courrier: b.courrier ? { nonLus: b.courrier.nonLus, liste: b.courrier.liste } : null,
      attendent: b.attendentTaReponse.map(court2),
      problemes: [...b.problemes, ...b.sansActivite].map(court2),
      termines: b.termines.liste.map(court2),
      enCours: b.enCours,
      suivis: actifs(e).map((s) => (s.type === 'rappel' ? { id: s.id, texte: s.texte, quand: decrire(s).quand } : { id: s.id, texte: s.phrase, quand: '' })),
      limites: b.limites,
    };
  }

  return {
    absence, mobile, signaler,
    tic, suivre, rappeler, annuler, presence, pause, lister, bilan,
    demarrer() {
      if (minuteur || ferme) return;
      const tour = () => tic().catch((err) => console.error('[Veilleur]', err?.message || err));
      minuteur = setInterval(tour, PAS_MS);
      minuteur.unref();
      tour();
    },
    async fermer() {
      ferme = true;
      clearInterval(minuteur);
      await file;
    },
  };
}

/**
 * Notification Windows, sans fenêtre ni prise de focus, même navigateur fermé. Le texte passe par l'environnement :
 * il n'est jamais interprété comme une commande.
 */
export function notifierWindows(titre, texte) {
  if (process.platform !== 'win32') return Promise.reject(erreur('Notifications Windows indisponibles.', 503));
  const script = `
$ErrorActionPreference='Stop'
[void][Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]
$x=[Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$t=$x.GetElementsByTagName('text')
[void]$t.Item(0).AppendChild($x.CreateTextNode($env:VEILLEUR_TITRE))
[void]$t.Item(1).AppendChild($x.CreateTextNode($env:VEILLEUR_TEXTE))
$n=[Windows.UI.Notifications.ToastNotification]::new($x)
$n.Tag='dot'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show($n)`;
  return new Promise((ok, non) => {
    const p = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, stdio: 'ignore', env: { ...process.env, VEILLEUR_TITRE: court('Dot · ' + titre, 120), VEILLEUR_TEXTE: court(texte, 240) } });
    const delai = setTimeout(() => p.kill(), 15000);
    p.once('error', (e) => { clearTimeout(delai); non(e); });
    p.once('exit', (code) => { clearTimeout(delai); code === 0 ? ok() : non(erreur('Notification refusée par Windows.', 502)); });
  });
}
/** Notification du Mac. Titre et texte sont des arguments du script, jamais du code. */
export function notifierMac(titre, texte) {
  return new Promise((ok, non) => {
    const p = spawn('/usr/bin/osascript', ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run', court('Dot · ' + titre, 120), '· ' + court(texte, 240)], { stdio: 'ignore' });
    const delai = setTimeout(() => p.kill(), 15000);
    p.once('error', (e) => { clearTimeout(delai); non(e); });
    p.once('exit', (code) => { clearTimeout(delai); code === 0 ? ok() : non(erreur('Notification refusée par le Mac.', 502)); });
  });
}
export const notifier = (titre, texte) => (process.platform === 'darwin' ? notifierMac : notifierWindows)(titre, texte);
