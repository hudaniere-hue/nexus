/**
 * Bandeau « Mise à jour disponible » et ligne de version en bas du menu (voir server/mise-a-jour.mjs).
 * Rien ne s'affiche si NEXUS n'a pas été installé avec Git.
 */
import { escapeHtml, renderMarkdown } from './markdown.mjs';
import { textesEnAttente } from './texte-en-attente.mjs';

const RELECTURE_MS = 10 * 60 * 1000;
let etat = null;
let confirmer = false; // premier clic sur « Mettre à jour » : demande confirmation
let message = null; // { texte, ton: 'err'|'info' }
let redemarrage = null; // { depuis, pid } pendant le redémarrage
let verification = false;
const distant = /\.ts\.net$/i.test(location.hostname);

async function appel(url, options = {}) {
  const res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...options });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Erreur ${res.status}`), { code: data.code || '' });
  return data;
}

const heure = (iso) => (iso ? new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '');
const v = (x) => (x ? escapeHtml(x) : 'version inconnue');

function bandeauHtml() {
  if (redemarrage) {
    return `<span class="maj-texte"><strong>Mise à jour en cours :</strong> NEXUS redémarre. La page se recharge toute seule (en général moins d’une minute).</span>`;
  }
  const suivi = etat?.suivi;
  const erreur = message ? `<span class="maj-texte ${message.ton === 'err' ? 'strip-danger' : ''}">${escapeHtml(message.texte)}</span>${message.recharger ? ' <button class="btn btn-ghost btn-sm" type="button" data-maj="recharger">Recharger</button>' : ''}` : '';
  if (suivi && suivi.etat === 'retour') {
    return `<span class="maj-texte strip-danger">${escapeHtml(suivi.message || 'La mise à jour n’a pas marché : NEXUS est revenu à la version d’avant.')}</span>
      <button class="btn btn-ghost btn-sm" type="button" data-maj="vu">J’ai compris</button>${erreur}`;
  }
  if (suivi && suivi.etat === 'ok') {
    const retourPossible = suivi.sens === 'mise-a-jour' && suivi.avant && !distant;
    const texte = suivi.sens === 'mise-a-jour'
      ? `<strong>NEXUS est à jour :</strong> ${v(suivi.versionApres)} (avant : ${v(suivi.versionAvant)}).`
      : `<strong>NEXUS est revenu</strong> à la version ${v(suivi.versionApres)}.`;
    return `<span class="maj-texte">${texte}</span>

      ${retourPossible ? `<button class="btn btn-ghost btn-sm" type="button" data-maj="retour">${confirmer === 'retour' ? 'Confirmer : revenir et redémarrer' : 'Revenir à la version d’avant'}</button>` : ''}
      <button class="btn btn-ghost btn-sm" type="button" data-maj="vu">OK</button>
      ${suivi.notes ? `<details class="maj-notes"><summary>Nouveautés</summary><div class="maj-notes-corps markdown-body">${renderMarkdown(suivi.notes)}</div></details>` : ''}${erreur}`;
  }
  if (etat?.possible && etat.disponible) {
    const notes = etat.notes ? `<details class="maj-notes"><summary>Nouveautés</summary><div class="maj-notes-corps markdown-body">${renderMarkdown(etat.notes)}</div></details>` : '';
    const t3 = etat.t3Change ? '<span class="maj-texte strip-warn">L’Atelier T3 change aussi de version : après la mise à jour, demande à ton IA de refaire l’étape 2 d’INSTALLER.md.</span>' : '';
    const bouton = distant
      ? '<span class="maj-texte">(à lancer depuis le PC où tourne NEXUS)</span>'
      : `<button class="btn btn-primary btn-sm" type="button" data-maj="lancer">${confirmer === 'lancer' ? 'Confirmer : mettre à jour et redémarrer' : etat.dejaEchouee ? 'Réessayer quand même' : 'Mettre à jour'}</button>`;
    const echec = etat.dejaEchouee ? '<span class="maj-texte strip-warn">Cette version n’a pas démarré sur ce PC la dernière fois (NEXUS est revenu seul en arrière) : mieux vaut attendre une version corrigée.</span>' : '';
    return `<span class="maj-texte"><strong>Mise à jour disponible :</strong> ${v(etat.versionDistante)} (tu as ${v(etat.versionLocale)}).</span>${echec}
      ${bouton}${confirmer === 'lancer' ? `<span class="maj-texte">Tes données enregistrées ne sont pas touchées ; une IA qui répond empêche la mise à jour.${textesEnAttente().length ? ' Envoie ou copie d’abord ' + textesEnAttente().join(', ') + '.' : ''}</span>` : ''}
      ${t3}${notes}${erreur}`;
  }
  if (message) return erreur;
  return '';
}

function ligneHtml() {
  if (!etat?.possible) return '';
  let suite;
  if (verification) suite = 'vérification…';
  else if (etat.erreurReseau) suite = '<span class="strip-warn" title="' + escapeHtml(etat.erreurReseau) + '">dépôt injoignable</span>';
  else if (etat.enAvance > 0) suite = '<span class="strip-warn" title="' + escapeHtml(etat.message || '') + '">modifiée sur ce PC</span>';
  else if (etat.disponible) suite = `<strong>${v(etat.versionDistante)} disponible</strong>`;
  else suite = `à jour${etat.verifieLe ? ` (vérifié à ${heure(etat.verifieLe)})` : ''}`;
  return `NEXUS ${v(etat.versionLocale)} · ${suite} · <button class="maj-lien" type="button" data-maj="verifier">Vérifier</button>`;
}

function afficher() {
  const bandeau = document.getElementById('maj-strip');
  const ligne = document.getElementById('maj-ligne');
  if (bandeau) {
    const html = bandeauHtml();
    bandeau.hidden = !html;
    // Ne pas refermer les nouveautés dépliées à chaque relecture.
    const ouvert = bandeau.querySelector('details.maj-notes')?.open;
    bandeau.innerHTML = html;
    if (ouvert) bandeau.querySelector('details.maj-notes')?.setAttribute('open', '');
  }
  if (ligne) {
    const html = ligneHtml();
    ligne.hidden = !html;
    ligne.innerHTML = html;
  }
}

async function relire() {
  try {
    etat = await appel('/api/mise-a-jour');
  } catch {
    return; // serveur absent : le reste de la page le dit déjà
  }
  afficher();
}

async function attendreRedemarrage() {
  const fin = Date.now() + 3 * 60 * 1000;
  while (Date.now() < fin) {
    await new Promise((r) => setTimeout(r, 2500));
    try {
      const s = await appel('/api/health');
      if (s.ok && s.pid !== redemarrage.pid) {
        const textes = textesEnAttente();
        if (!textes.length) { location.reload(); return; }
        // Recharger effacerait ce que la personne a écrit pendant le redémarrage.
        redemarrage = null;
        message = { ton: 'info', recharger: true, texte: `NEXUS a redémarré. Cette page garde ${textes.join(', ')} : envoie, enregistre ou copie ce texte, puis recharge la page.` };
        await relire();
        return;
      }
    } catch { /* pas encore revenu */ }
  }
  redemarrage = null;
  message = { ton: 'err', texte: 'NEXUS ne revient pas après 3 min. Regarde la fenêtre de NEXUS, ou demande à ton IA de lire data\\logs\\mise-a-jour.log.' };
  afficher();
}

async function lancer(retour) {
  message = null;
  let pid = 0;
  try {
    pid = (await appel('/api/health')).pid;
    await appel('/api/mise-a-jour/lancer', { method: 'POST', body: JSON.stringify({ retour }) });
  } catch (err) {
    confirmer = false;
    message = { ton: 'err', texte: err.message };
    await relire();
    return;
  }
  confirmer = false;
  redemarrage = { depuis: Date.now(), pid };
  afficher();
  attendreRedemarrage();
}

async function surClic(e) {
  const b = e.target.closest('[data-maj]');
  if (!b) return;
  const quoi = b.getAttribute('data-maj');
  if (quoi === 'lancer' || quoi === 'retour') {
    if (confirmer !== quoi) {
      confirmer = quoi;
      afficher();
      return;
    }
    b.disabled = true;
    await lancer(quoi === 'retour');
  } else if (quoi === 'recharger') {
    location.reload();
  } else if (quoi === 'vu') {
    message = null;
    await appel('/api/mise-a-jour/vu', { method: 'POST', body: '{}' }).catch(() => {});
    await relire();
  } else if (quoi === 'verifier') {
    verification = true;
    message = null;
    afficher();
    try {
      etat = await appel('/api/mise-a-jour/verifier', { method: 'POST', body: '{}' });
      if (etat.possible && !etat.disponible && !etat.erreurReseau && !etat.enAvance) message = null;
    } catch (err) {
      message = { ton: 'err', texte: err.message };
    }
    verification = false;
    afficher();
  }
}

export function demarrerMiseAJour() {
  document.getElementById('maj-strip')?.addEventListener('click', surClic);
  document.getElementById('maj-ligne')?.addEventListener('click', surClic);
  relire();
  setInterval(() => { if (!redemarrage && !confirmer) relire(); }, RELECTURE_MS);
}
