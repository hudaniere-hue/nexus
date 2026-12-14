import { api } from './api.mjs';

/**
 * Veille des tours (vague 5 de l'audit, fiche A5) : prévient quand une IA a fini de répondre, quelle que soit
 * la page affichée. La liste des conversations est relue toutes les 15 secondes.
 *
 * Limite : c'est la page qui veille. L'onglet NEXUS doit rester ouvert (même en arrière-plan, même fenêtre
 * réduite) ; un onglet fermé ne peut prévenir de rien.
 */

const KEY = 'nexus.alertes';
const PERIOD_MS = 15000;
let timer = null;
const known = new Map();
const knownT3 = new Map(); // fil T3 -> { attend, enCours, runId }
let t3Initialized = false;

export const alertsSupported = () => typeof Notification !== 'undefined';

/** Alertes actives : demandées ici ET permises par le navigateur. */
export function alertsOn() {
  try {
    return alertsSupported() && Notification.permission === 'granted' && localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/** Active ou coupe les alertes. À l'activation, le navigateur demande son accord une fois. */
export async function setAlerts(on) {
  try {
    if (!on) {
      localStorage.setItem(KEY, '0');
      return { on: false };
    }
    if (!alertsSupported()) return { on: false, reason: 'Ce navigateur ne sait pas afficher de notification.' };
    const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    if (permission !== 'granted') return { on: false, reason: 'Le navigateur a refusé les notifications pour NEXUS : autorise-les dans ses réglages (icône à gauche de l’adresse), puis réessaie.' };
    localStorage.setItem(KEY, '1');
    return { on: true };
  } catch (err) {
    return { on: false, reason: `Notifications indisponibles ici : ${err.message}` };
  }
}

/** Affiche une notification du navigateur. Rend false si elle n'a pas pu l'être. */
export function showAlert(title, body, onClick) {
  if (!alertsOn()) return false;
  try {
    const n = new Notification(title, { body, tag: `nexus-${body}`.slice(0, 60) });
    n.onclick = () => { try { window.focus(); } catch { /* sans importance */ } onClick?.(); n.close(); };
    return true;
  } catch {
    // Certains navigateurs de téléphone refusent ce type de notification.
    return false;
  }
}

/**
 * Ce qui vient d'arriver à un fil T3 depuis la lecture précédente : 'attend', 'fini' ou ''.
 * Une réponse courte peut commencer et finir entre deux lectures : le numéro du tour (runId) a alors changé.
 * Un fil interrompu par l'utilisateur n'est pas annoncé.
 */
export function t3Event(before, now) {
  if (now.attend) return before?.attend ? '' : 'attend';
  if (now.enCours || ['interrupted', 'cancelled', 'idle'].includes(now.statut)) return '';
  if (before?.enCours || before?.attend) return 'fini';
  // Fil jamais vu : annoncé seulement s'il vient de bouger (un projet ajouté à NEXUS peut avoir de vieux fils).
  if (!before && !(Date.now() - new Date(now.maj || 0).getTime() < 5 * 60 * 1000)) return '';
  return now.runId && now.runId !== (before?.runId || '') ? 'fini' : '';
}

/**
 * Lance la veille.
 * - `onDone(thread)` est appelé une fois quand un tour suivi « en cours » se termine.
 * - `onT3Wait(fil)` est appelé une fois quand un fil de l'Atelier T3 passe en attente d'accord/réponse.
 * - `onT3Done(fil)` est appelé une fois quand une réponse T3 se termine ou échoue (`fil.echec`).
 */
export function startTurnWatch({ onDone, onT3Wait, onT3Done }) {
  if (timer) return;
  const tick = async () => {
    const [list, t3Data] = await Promise.all([
      api.listThreads().catch(() => null),
      onT3Wait ? api.t3Fils().catch(() => null) : Promise.resolve(null),
    ]);
    if (Array.isArray(list)) {
      for (const t of list) {
        const before = known.get(t.id);
        const piloted = t.participants?.a?.agent === 'pilot' || t.participants?.b?.agent === 'pilot';
        if (before === 'running' && t.status !== 'running' && !piloted && t.by !== 'claude-code') {
          try { onDone(t); } catch { /* la veille continue */ }
        }
        known.set(t.id, t.status);
      }
    }
    if (t3Data?.disponible && Array.isArray(t3Data.fils)) {
      for (const f of t3Data.fils) {
        // 1.21.0 : un fil « Clos » ou « Reporté » ne prévient pas ; il reste suivi, pour ne pas alerter d'un coup à son retour.
        const event = t3Initialized && !f.range ? t3Event(knownT3.get(f.id), f) : '';
        try {
          if (event === 'attend') onT3Wait(f);
          else if (event === 'fini') onT3Done?.(f);
        } catch { /* la veille continue */ }
        knownT3.set(f.id, { attend: Boolean(f.attend), enCours: Boolean(f.enCours), runId: f.runId || '' });
      }
      t3Initialized = true;
    }
    timer = setTimeout(tick, PERIOD_MS);
  };
  timer = setTimeout(tick, 3000);
}
