import { passage } from './notes/passage.mjs';
/**
 * Atelier T3 intégré dans NEXUS :
 * - Garde T3 Code ouvert quand on navigue entre les onglets NEXUS.
 * - La barre SUIT T3 : le pont du relais dit quel fil ou quel brouillon est affiché, NEXUS en déduit le projet.
 *   État, Journal et Snapshot visent donc toujours le projet qu'on regarde. Choisir un projet dans la barre y emmène T3.
 * - T3 est lancé et surveillé par NEXUS (server/t3-gardien.mjs) : ici on montre son état réel, et « Relancer ».
 */
import { api } from '../api.mjs';
import { brancherAtelier } from '../atelier-pont.mjs';
import { surTheme, theme } from '../theme.mjs';
import { escapeHtml } from '../markdown.mjs';
import { declarerTextes } from '../texte-en-attente.mjs';
import { garder, retrouverTous } from '../brouillons-gardes.mjs';
import { EFFORT_LABELS, EFFORT_ORDER, MODEL_CATALOG, clampEffort, findModel } from '../models.mjs';
import { STATE_MAX, STATE_MAX_LINES, countStateLines, resetCheck, saveWithCheck } from './project-fiche.mjs';
import { initApercu, ouvrirApercuPanel, setApercuProject, toggleApercuPanel } from './t3-apercu.mjs';

const WATCH_MS = 4000;
const PAIR_RETRY_MS = 8000;
const PAIR_MAX = 3;

let wired = false;
let lastState = null;
let lastCtx = null;
let currentProvider = 'claudeAgent';
let availableProviders = ['claudeAgent', 'antigravity'];

/** Le cadre : adresse de T3, ce qu'il affiche (dit par le pont), et où l'on voulait aller avant une reconnexion. */
const cadre = { origine: '', environnement: '', vivant: false, chemin: '', voulu: '', pret: false, blocage: '', liaisons: 0, lieA: 0 };
/** Projet affiché : id NEXUS, ou « hors » = nom d'un projet T3 que NEXUS ne connaît pas. */
const affiche = { id: '', hors: '', demande: 0, choix: 0, compose: '' };
/** Tiroir État & Journal : attaché au projet pour lequel il a été ouvert, tant que du texte n'est pas enregistré. */
const notes = { projetId: '', version: '', lu: '' };
let watchTimer = null;
let controleEtat = null;
let pont;

// Un texte par projet, gardé dans ce navigateur. Rien n'est recopié dans les réglages ni le stockage de T3.
const brouillons = new Map(retrouverTous('atelier').map(([id, b]) => [id, Object.freeze(b)]));
garder('atelier', () => {
  if (projetTiroir && $('t3-texte')) garderBrouillon();
  return [...brouillons].map(([id, b]) => [id, b.texte?.trim() ? b : null]);
});
declarerTextes(() => ([...brouillons.values()].some((b) => b.texte?.trim()) || (projetTiroir && $('t3-texte')?.value.trim()) ? ['une demande pour l’Atelier'] : []));
const lancements = new Map();
const erreurs = new Map();
let projetTiroir = null;
let lectureContexte = 0;

const $ = (id) => document.getElementById(id);

function localProjects(data) {
  return (data?.projects || []).filter((p) => !p.nodeId || p.nodeId === 'local');
}

function currentProject() {
  return affiche.hors ? null : localProjects(lastState).find((p) => p.id === affiche.id) || null;
}

function setStatus(mode, text) {
  const pill = $('t3-status-pill');
  const dot = $('t3-status-dot');
  const label = $('t3-status-text');
  if (!pill || !dot || !label) return;
  pill.className = `t3-status-pill${mode === 'ok' ? ' ok' : mode === 'err' ? ' err' : ''}`;
  dot.className = `dot ${mode === 'ok' ? 'dot-ok' : mode === 'err' ? 'dot-err' : 'dot-warn'}`;
  label.textContent = text;
  pill.title = text;
}

/** Panneau par-dessus T3 quand il n'est pas utilisable. */
function showOffline(visible, { title = '', detail = '', busy = false, retry = true } = {}) {
  const box = $('t3-offline');
  if (!box) return;
  box.hidden = !visible;
  if (!visible) return;
  $('t3-offline-title').textContent = title;
  $('t3-offline-detail').textContent = detail;
  $('t3-offline-dot').className = `dot ${busy ? 'dot-warn home-pulse' : 'dot-err'}`;
  $('t3-retry-btn').hidden = !retry;
}

function providerCatalogKey(provider) {
  return provider === 'antigravity' ? 'agy' : 'claude';
}

function populateModels(selectedModel, selectedEffort = '') {
  const key = providerCatalogKey(currentProvider);
  const list = MODEL_CATALOG[key] || [];
  const selModel = $('t3-modele');
  if (!selModel) return;

  const fallback = key === 'claude' ? 'claude-sonnet-5-5' : 'gemini-4-neon';
  const target = selectedModel === '' ? '' : findModel(key, selectedModel)?.id || fallback;
  selModel.innerHTML = list
    .map((m) => `<option value="${m.id}" ${m.id === target ? 'selected' : ''}>${m.label}</option>`)
    .join('');

  populateEfforts(selectedEffort);
}

function populateEfforts(selectedEffort = '') {
  const key = providerCatalogKey(currentProvider);
  const selModel = $('t3-modele');
  const selEffort = $('t3-effort');
  if (!selModel || !selEffort) return;
  const model = findModel(key, selModel.value) || MODEL_CATALOG[key][0];
  if (model?.noEffort) {
    selEffort.innerHTML = '<option value="medium" selected>Effort auto</option>';
    selEffort.disabled = true;
    return;
  }
  selEffort.disabled = false;
  const allowed = model?.efforts || EFFORT_ORDER;
  const current = clampEffort(model, selectedEffort || 'medium');
  selEffort.innerHTML = allowed
    .map((e) => `<option value="${e}" ${e === current ? 'selected' : ''}>${EFFORT_LABELS[e] || e}</option>`)
    .join('');
}

function selectProvider(provider, { model, effort = '' } = {}) {
  currentProvider = provider === 'antigravity' ? 'antigravity' : 'claudeAgent';
  document.querySelectorAll('[data-t3-provider]').forEach((btn) => {
    const id = btn.getAttribute('data-t3-provider');
    const active = id === currentProvider;
    btn.setAttribute?.('aria-pressed', String(active));
    btn.classList.toggle('active-amber', active && id === 'claudeAgent');
    btn.classList.toggle('active-cyan', active && id === 'antigravity');
  });
  populateModels(model, effort);
}

function garderBrouillon() {
  if (!projetTiroir) return;
  const lu = {
    texte: $('t3-texte').value,
    provider: currentProvider,
    modele: $('t3-modele').value,
    effort: $('t3-effort').value,
    avecContexte: $('t3-avec-contexte').checked,
  };
  const ancien = brouillons.get(projetTiroir);
  if (ancien && Object.keys(lu).every(k => ancien[k] === lu[k])) return ancien;
  const nouveau = Object.freeze(lu);
  brouillons.set(projetTiroir, nouveau);
  if (erreurs.delete(projetTiroir)) statutTiroir();
  return nouveau;
}

function statutTiroir() {
  const projet = currentProject();
  const enCours = lancements.get(projetTiroir);
  const message = $('t3-drawer-msg');
  const submit = $('t3-submit-btn');
  const disponible = availableProviders.includes(currentProvider);
  const titre = $('t3-drawer')?.querySelector('.t3-drawer-title > span:last-child');
  if (titre) titre.textContent = projet ? `Nouveau fil T3 · ${projet.name}` : 'Nouveau fil T3';
  if (submit) {
    submit.disabled = !projet || Boolean(enCours || cadre.blocage) || !disponible;
    submit.textContent = enCours ? 'Lancement…' : 'Lancer dans l’Atelier';
  }
  if (message) {
    const texte = cadre.blocage || (!projet && 'Choisis d’abord un projet dans la barre.') || enCours || erreurs.get(projetTiroir)
      || (!disponible ? 'Cet agent est indisponible. Choisis-en un autre.' : 'Brouillon gardé pour ce projet, dans ce navigateur.');
    if (message.textContent !== texte) {
      message.setAttribute('role', 'status');
      message.textContent = texte;
    }
  }
}

function chargerBrouillon(id) {
  if (projetTiroir === id || !$('t3-texte')) return;
  garderBrouillon();
  projetTiroir = id;
  const b = brouillons.get(id);
  $('t3-texte').value = b?.texte || '';
  $('t3-texte').disabled = !id;
  $('t3-avec-contexte').checked = b?.avecContexte ?? true;
  if (b) selectProvider(b.provider, { model: b.modele, effort: b.effort });
  else applyProjectPreference(id);
  statutTiroir();
}

function ajouterAuTiroir(texte) {
  const ta = $('t3-texte');
  if (!projetTiroir || !texte || !ta) return;
  if (ta.value !== texte) ta.value = ta.value.trim() ? `${ta.value}\n\n${texte}` : texte;
  garderBrouillon();
  ta.focus();
}

function renderProjectTemplates() {
  const row = $('t3-tpl-row');
  if (!row) return;
  const templates = currentProject()?.templates || [];
  if (!templates.length) {
    row.hidden = true;
    row.innerHTML = '';
    return;
  }
  row.hidden = false;
  row.innerHTML = `<span class="muted" style="font-size:0.74rem">Demandes prêtes :</span>${templates.map((t, idx) => `<button type="button" class="t3-tpl-chip" data-t3-tpl="${idx}">${escapeHtml(t.title || 'Modèle')}</button>`).join('')}`;
  row.querySelectorAll('[data-t3-tpl]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tpl = templates[Number(btn.getAttribute('data-t3-tpl'))];
      if (tpl) ajouterAuTiroir(tpl.text || tpl.title);
    });
  });
}

/** Redessine le choix du projet ; sans projet connu, une ligne grisée dit pourquoi. */
function renderProjectSelect() {
  const sel = $('t3-projet');
  if (!sel) return;
  const locals = localProjects(lastState);
  if (affiche.id && !locals.some((p) => p.id === affiche.id)) {
    affiche.id = '';
    pont.oublier();
    setApercuProject('');
  }
  chargerBrouillon(affiche.id);
  const options = locals.map((p) => new Option(p.name, p.id));
  const known = Boolean(currentProject());
  if (!known) {
    const text = !locals.length ? 'Aucun projet local dans NEXUS' : affiche.hors ? `${affiche.hors} (pas dans NEXUS)` : 'Choisis un projet…';
    const first = new Option(text, '', true, true);
    first.disabled = true;
    options.unshift(first);
  }
  sel.disabled = !locals.length || Boolean(cadre.blocage);
  sel.replaceChildren(...options);
  sel.value = known ? affiche.id : '';
  const name = currentProject()?.name || '';
  const why = affiche.hors ? `« ${affiche.hors} » n’est pas un projet de NEXUS : ajoute son dossier dans Projets.` : 'Choisis d’abord un projet.';
  for (const [id, title] of [
    ['t3-notes-btn', `État et journal de « ${name} »`],
    ['t3-snap-btn', `Snapshot de sécurité de « ${name} », avant une modification`],
  ]) {
    const btn = $(id);
    if (!btn) continue;
    btn.disabled = !known;
    btn.title = known ? title : why;
  }
  renderProjectTemplates();
}

/** Change le projet de la barre (T3 vient d'en afficher un autre, ou l'utilisateur l'a choisi). */
function setProjetAffiche(id, hors = '') {
  if (affiche.id === id && affiche.hors === hors) return;
  affiche.id = id;
  affiche.hors = hors;
  renderProjectSelect();
  setApercuProject(id || '');
  if (!$('t3-drawer')?.hidden) refreshContextSummary();
  if (!$('t3-notes-drawer')?.hidden) loadNotesDrawer();
}

function applyProjectPreference(projectId) {
  const proj = localProjects(lastState).find((p) => p.id === projectId);
  const pref = proj?.context?.preferred;
  const agent = pref?.agent === 'agy' ? 'antigravity' : 'claudeAgent';
  if (availableProviders.includes(agent)) selectProvider(agent, { model: pref?.model || undefined, effort: pref?.effort });
  else selectProvider(availableProviders[0]);
}

async function refreshContextSummary() {
  const summary = $('t3-ctx-summary');
  if (!summary) return;
  const lecture = ++lectureContexte;
  const pid = currentProject()?.id;
  if (!pid) {
    summary.textContent = 'Aucun projet sélectionné';
    return;
  }
  if (!$('t3-avec-contexte').checked) {
    summary.textContent = 'Aucun contexte NEXUS ne sera joint.';
    return;
  }
  summary.textContent = 'Lecture du contexte…';
  try {
    const info = await api.getProjectContext(pid);
    if (lecture !== lectureContexte || currentProject()?.id !== pid) return;
    const parts = [];
    if (!info.etatVide) parts.push('état projet');
    const filesCount = (info.files || []).filter((f) => !f.refused && f.exists !== false).length;
    if (filesCount) parts.push(`${filesCount} fichier${filesCount > 1 ? 's' : ''}`);
    if (String(info.context?.rules || '').trim()) parts.push('consignes');
    parts.push('nexus.mjs');
    summary.textContent = parts.length > 1 ? `Joint : ${parts.join(' · ')}` : 'État vide · nexus.mjs joint';
  } catch {
    if (lecture === lectureContexte && currentProject()?.id === pid) summary.textContent = 'Contexte indisponible';
  }
}

function toggleDrawer(open) {
  const drawer = $('t3-drawer');
  const btn = $('t3-compose-btn');
  if (!drawer) return;
  const next = open === undefined ? drawer.hidden : Boolean(open);
  if (next) { toggleNotesDrawer(false); $('nc-passage').hidden=true; }
  drawer.hidden = !next;
  btn?.classList.toggle('active', next);
  btn?.setAttribute?.('aria-expanded', String(next));
  if (next) {
    chargerBrouillon(currentProject()?.id || '');
    statutTiroir();
    renderProjectTemplates();
    refreshContextSummary();
    setTimeout(() => { if (!drawer.hidden && !document.querySelector?.('dialog[open]')) $(projetTiroir ? 't3-texte' : 't3-projet')?.focus(); }, 30);
  } else {
    garderBrouillon();
    if (affiche.compose) {
      affiche.compose = '';
      const retrouve = pont.lire();
      if (retrouve) setProjetAffiche(retrouve.projectId);
    }
  }
}

const notesDirty = () => Boolean(notes.projetId) && ($('t3-notes-etat').value !== notes.lu || Boolean($('t3-notes-journal-in').value.trim()));

function updateNotesEtatCount() {
  const el = $('t3-notes-etat-count');
  const input = $('t3-notes-etat');
  if (!el || !input) return;
  if (!notes.projetId) { el.textContent = ''; el.style.color = ''; return; }
  const maxChars = notes.limits?.stateChars || STATE_MAX;
  const maxLines = notes.limits?.stateLines || STATE_MAX_LINES;
  const chars = input.value.trimEnd().length;
  const lines = countStateLines(input.value);
  const over = chars > maxChars || lines > maxLines;
  el.textContent = `${chars} / ${maxChars} car. · ${lines} / ${maxLines} lignes`;
  el.style.color = over ? 'var(--danger, #f87171)' : '';
}

function notesProject() {
  return localProjects(lastState).find((p) => p.id === notes.projetId) || null;
}

/**
 * Remplit le tiroir pour le projet affiché. Un texte pas encore enregistré n'est JAMAIS effacé : le tiroir reste alors
 * sur son projet (son nom est dans le titre) jusqu'à ce qu'on enregistre ou qu'on vide le texte.
 */
async function loadNotesDrawer({ journalOnly = false } = {}) {
  const keep = notesDirty();
  const proj = keep || journalOnly ? notesProject() : currentProject();
  const etatMeta = $('t3-notes-etat-meta');
  const here = currentProject();
  const away = keep && proj && here?.id !== proj.id;
  if (!proj) {
    Object.assign(notes, { projetId: '', version: '', lu: '' });
    $('t3-notes-title').textContent = 'État & Journal';
    $('t3-notes-etat').value = '';
    etatMeta.textContent = affiche.hors ? `« ${affiche.hors} » n’est pas un projet de NEXUS.` : 'Choisis un projet.';
    updateNotesEtatCount();
    $('t3-notes-recent').innerHTML = '';
    $('t3-notes-save-etat').disabled = true;
    $('t3-notes-add-journal').disabled = true;
    return;
  }
  $('t3-notes-title').textContent = `État & Journal — ${proj.name}${away ? ' (texte pas encore enregistré)' : ''}`;
  if (keep && !journalOnly) return;
  const etatEl = $('t3-notes-etat');
  if (!journalOnly) {
    // Vidé avant la lecture : rien ne doit pouvoir être enregistré dans ce projet avec le texte du précédent.
    Object.assign(notes, { projetId: proj.id, version: '', lu: '' });
    etatEl.value = '';
    etatMeta.textContent = 'Chargement…';
    $('t3-notes-save-etat').disabled = true;
    $('t3-notes-add-journal').disabled = true;
    resetCheck($('t3-notes-save-etat'), $('t3-notes-etat-check'));
    resetCheck($('t3-notes-add-journal'), $('t3-notes-journal-check'));
  }
  try {
    const st = await api.getProjectState(proj.id);
    if (notes.projetId !== proj.id) return; // on a changé de projet pendant la lecture
    if (st.limits) notes.limits = st.limits;
    if (!journalOnly) {
      if (etatEl.value) return; // déjà en train d'écrire
      etatEl.value = st.etatVide && !st.etat ? (st.modele || '') : (st.etat || '');
      notes.lu = etatEl.value;
      notes.version = st.version;
      etatMeta.textContent = st.updatedAt && !st.etatVide
        ? `Mis à jour le ${new Date(st.updatedAt).toLocaleString('fr-FR')}`
        : 'Pas encore d’état enregistré';
      updateNotesEtatCount();
      $('t3-notes-save-etat').disabled = false;
      $('t3-notes-add-journal').disabled = false;
    }
    $('t3-notes-journal-meta').textContent = `${st.journalTotal || 0} entrée${(st.journalTotal || 0) > 1 ? 's' : ''}`;
    const latest = (st.journal || []).slice(0, 3);
    $('t3-notes-recent').innerHTML = latest.length
      ? latest.map((e) => `<div class="pf-entry"><div class="pf-entry-title">${escapeHtml(e.title)}</div><div class="pf-entry-text">${escapeHtml(e.text)}</div></div>`).join('')
      : '<div class="muted" style="font-size:0.78rem">Journal vide pour l’instant.</div>';
  } catch (err) {
    etatMeta.textContent = err.message;
  }
}

function toggleNotesDrawer(open) {
  const drawer = $('t3-notes-drawer');
  const btn = $('t3-notes-btn');
  if (!drawer) return;
  const next = open === undefined ? drawer.hidden : Boolean(open);
  if (next) { toggleDrawer(false); $('nc-passage').hidden=true; }
  drawer.hidden = !next;
  btn?.classList.toggle('active', next);
  btn?.setAttribute?.('aria-expanded', String(next));
  if (next) loadNotesDrawer();
}

/* ---------- Le cadre T3 ---------- */

/** Adresse de T3 pour cette page : même nom d'hôte que NEXUS, sinon le navigateur refuse la session de T3. */
function adresseT3(url) {
  const u = new URL(url);
  const local = ['localhost', '127.0.0.1'];
  if (u.protocol !== 'http:' || !local.includes(u.hostname) || !local.includes(location.hostname) || u.username || u.password)
    throw Error('Adresse locale de l’Atelier invalide.');
  u.hostname = location.hostname;
  if (u.origin === location.origin) throw Error('Le relais T3 doit avoir sa propre origine.');
  return u;
}

function envoyer(message) {
  $('t3-cadre')?.contentWindow?.postMessage(message, cadre.origine);
}

/** T3 suit le thème clair ou sombre de NEXUS (sans effet si un autre thème a été choisi dans T3). */
function direThemeT3() {
  if (cadre.origine && cadre.vivant) envoyer({ type: 'nexus-theme', mode: theme() === 'clair' ? 'light' : 'dark' });
}

/** Va à une page de T3. Par le pont si la page est là, sinon en chargeant le cadre. */
function allerDansT3(chemin) {
  pont.oublier();
  const el = $('t3-cadre');
  if (!el || !cadre.origine) { cadre.voulu = chemin; return; }
  cadre.voulu = chemin;
  if (cadre.vivant) {
    envoyer({ type: 'nexus-aller', chemin });
    // La page de T3 n'a pas obéi (elle attendait T3, ou vient d'être rechargée) : on charge l'adresse directement.
    setTimeout(() => { if (cadre.voulu === chemin) el.src = `${cadre.origine}${chemin}`; }, 4000);
  } else el.src = `${cadre.origine}${chemin}`;
}

/** T3 demande une connexion : NEXUS lui donne un jeton neuf (2 minutes), puis revient à la page voulue. */
async function relier() {
  if (!cadre.pret) return;
  if (Date.now() - cadre.lieA < PAIR_RETRY_MS) return;
  if (cadre.liaisons >= PAIR_MAX) {
    setStatus('err', 'Connexion refusée');
    showOffline(true, { title: 'T3 refuse la connexion', detail: 'NEXUS a essayé trois fois. Relance T3 ; si cela recommence, demande à une IA de regarder data\\logs\\t3.log.' });
    return;
  }
  cadre.lieA = Date.now();
  cadre.liaisons += 1;
  setStatus('wait', 'Connexion à T3…');
  try {
    const u = adresseT3((await api.t3Connexion()).url);
    if (!cadre.pret || u.origin !== cadre.origine || !cadre.chemin.startsWith('/pair')) return;
    $('t3-cadre').src = `${u.origin}/pair?n=${Date.now()}${u.hash}`;
    setTimeout(() => { if (cadre.chemin.startsWith('/pair')) relier(); }, PAIR_RETRY_MS + 200);
  } catch (err) {
    setStatus('err', 'T3 indisponible');
    showOffline(true, { title: 'Connexion à T3 impossible', detail: err.message });
  }
}

/** Message du pont : T3 vient d'afficher une autre page. */
function suivreT3(e) {
  const { chemin, projetT3 = '', version, veille } = e.data;
  if ((version !== undefined && version !== 1) || typeof chemin !== 'string'
    || !/^\/(?![\/\\])[^?#\\\x00-\x1f]{0,800}$/.test(chemin) || typeof projetT3 !== 'string') return;
  if (veille) {
    if (cadre.vivant && cadre.chemin === chemin && cadre.projetT3 === projetT3) pont.recevoir(e);
    return;
  }
  const avant = cadre.chemin;
  // Une réponse tardive à « redire » ne peut pas acquitter un déplacement vers un autre fil.
  if (cadre.vivant && cadre.voulu && chemin === avant && chemin !== cadre.voulu && !cadre.lieA) return;
  const changement = avant && avant !== chemin && !chemin.startsWith('/pair');
  if (changement) {
    affiche.compose = '';
    if (cadre.vivant && affiche.choix) {
      affiche.demande++;
      affiche.choix = 0;
    }
  }
  cadre.vivant = true;
  cadre.chemin = chemin;
  cadre.projetT3 = projetT3;
  if (cadre.chemin.startsWith('/pair')) {
    pont.oublier();
    // T3 affiche un instant la page demandée avant de réclamer la connexion : on y reviendra après.
    if (!cadre.voulu && avant !== '/' && !avant.startsWith('/pair')) cadre.voulu = avant;
    relier();
    return;
  }
  cadre.liaisons = 0;
  if (cadre.voulu) {
    const voulu = cadre.voulu;
    cadre.voulu = '';
    // Une reconnexion a fait perdre la page demandée : on y retourne.
    if (cadre.lieA && voulu !== cadre.chemin && voulu !== '/') { cadre.lieA = 0; envoyer({ type: 'nexus-aller', chemin: voulu }); return; }
  }
  cadre.lieA = 0;
  if (cadre.pret) { setStatus('ok', 'T3 prêt'); showOffline(false); }

  // Pendant la résolution d'un autre fil, aucune action ne doit encore viser l'ancien projet.
  if (changement && !affiche.choix && /^\/[^/]+\/[^/]+$/.test(chemin)) setProjetAffiche('');
  pont.recevoir(e);
}

/** Emmène T3 dans un projet : son dernier fil ouvert, sinon un nouveau fil dans ce projet. */
async function allerAuProjet(projectId) {
  if (!localProjects(lastState).some(p => p.id === projectId)) return;
  const before = { id: affiche.id, hors: affiche.hors };
  const turn = ++affiche.demande;
  affiche.choix = turn;
  affiche.compose = '';
  pont.oublier();
  setProjetAffiche(projectId);
  try {
    if (!await surveiller() || !cadre.pret) throw Error(cadre.blocage || 'T3 indisponible. Le projet précédent reste sélectionné.');
    if (turn !== affiche.demande) return;
    const r = await api.t3OuvrirProjet(projectId);
    if (turn !== affiche.demande) return;
    if (r.projetId !== projectId || (r.environnement && r.environnement !== cadre.environnement))
      throw Error('Le projet ou l’environnement T3 a changé. Vérifie la destination.');
    if (r.dernier?.page) allerDansT3(new URL(r.dernier.page).pathname);
    else if (r.nouveau) allerDansT3(r.nouveau);
    else throw new Error('T3 n’a pas pu ouvrir ce projet : réessaie dans quelques secondes.');
  } catch (err) {
    if (turn !== affiche.demande) return;
    setProjetAffiche(before.id, before.hors);
    lastCtx?.notify?.(err.message, 'err');
  } finally {
    if (affiche.choix === turn) affiche.choix = 0;
  }
}

/** Montre l'état RÉEL de T3 (lu auprès du garde-fou), et ouvre le cadre dès qu'il est prêt. Rend true si T3 est prêt. */
function appliquerEtat(state) {
  const g = state.garde || {};
  const etaitPret = cadre.pret;
  const incompatible = state.lectureSeule || state.compatible === false;
  cadre.blocage = state.distant ? 'L’Atelier est disponible uniquement sur le PC de NEXUS.'
    : incompatible ? state.diagnostic || 'Cette version de T3 est incompatible. L’Atelier reste en lecture seule.' : '';
  if ($('t3-projet')) $('t3-projet').disabled = Boolean(cadre.blocage) || !localProjects(lastState).length;
  if ($('t3-compose-btn')) $('t3-compose-btn').disabled = Boolean(cadre.blocage);
  if ($('t3-cadre')) $('t3-cadre').inert = Boolean(cadre.blocage);
  if (Array.isArray(state.providers) && state.providers.length) {
    availableProviders = state.providers.map((p) => p.id);
    document.querySelectorAll('[data-t3-provider]').forEach((btn) => { btn.disabled = !availableProviders.includes(btn.getAttribute('data-t3-provider')); });
    if (!availableProviders.includes(currentProvider) && !brouillons.has(projetTiroir)) applyProjectPreference(projetTiroir);
  }
  statutTiroir();
  cadre.pret = Boolean(state.disponible) && !cadre.blocage;
  if (!cadre.pret) pont.oublier();
  if (state.distant) {
    setStatus('err', 'Sur ce PC seulement');
    showOffline(true, { title: 'L’Atelier ne s’ouvre que sur le PC où tourne NEXUS', detail: 'T3 contient un terminal : il n’est pas publié par Tailscale. Depuis ton téléphone ou ton portable, passe par le Bureau à distance.', retry: false });
    return false;
  }
  if (incompatible) {
    setStatus('err', 'T3 en lecture seule');
    showOffline(true, { title: 'Version de T3 incompatible', detail: cadre.blocage, retry: false });
    return false;
  }
  if (cadre.pret) {
    const u = adresseT3(state.url);
    const autreOrigine = cadre.origine !== u.origin;
    const nouvelEnvironnement = cadre.environnement !== state.environmentId;
    if (autreOrigine || nouvelEnvironnement) pont.oublier();
    if (autreOrigine) { cadre.vivant = false; cadre.chemin = ''; cadre.projetT3 = ''; }
    cadre.origine = u.origin;
    cadre.environnement = state.environmentId || '';
    const el = $('t3-cadre');
    if (el && (autreOrigine || !el.getAttribute('src'))) el.src = `${cadre.origine}${cadre.voulu || '/'}`;
    else if ((!etaitPret || nouvelEnvironnement) && cadre.vivant) envoyer({ type: 'nexus-redire' });
    if (!cadre.chemin.startsWith('/pair')) { setStatus('ok', 'T3 prêt'); showOffline(false); }
    return true;
  }
  // T3 ralentit un instant (swap, gros dépôt Git) mais le cadre est déjà ouvert et le relais tourne :
  // on prévient dans la pastille du haut sans plaquer le voile bloquant par-dessus ta conversation.
  if (state.configure && g.etat === 'muet' && state.relaisOk && (cadre.vivant || Boolean($('t3-cadre')?.getAttribute('src')))) {
    setStatus('wait', 'T3 occupé…');
    showOffline(false);
    return true;
  }
  const texts = {
    demarrage: ['wait', 'T3 démarre…', 'T3 Code démarre…', 'Encore quelques secondes : la page s’ouvrira toute seule.'],
    muet: ['wait', 'T3 ne répond pas', 'T3 Code ne répond pas', 'NEXUS attend une minute, puis le relance tout seul.'],
    pause: ['err', 'T3 en pause', 'T3 Code s’arrête sans cesse', `${g.detail || ''}. Tu peux le relancer maintenant.`],
    absent: ['err', 'T3 absent', 'T3 Code n’est pas réglé', g.detail || 'T3 Code n’est pas installé ou pas réglé dans NEXUS.'],
  };
  const [mode, pill, title, detail] = !state.configure ? texts.absent
    : g.etat === 'pret' && !state.relaisOk ? ['err', 'Liaison coupée', 'La liaison avec T3 est coupée', 'Le port du relais est pris par un autre programme : voir data\\logs\\t3.log.']
      : texts[g.etat] || ['err', 'T3 arrêté', 'T3 Code est arrêté', g.detail || 'NEXUS le relance dans quelques secondes.'];
  setStatus(mode, pill);
  showOffline(true, { title, detail, busy: mode === 'wait', retry: state.configure && g.etat !== 'demarrage' });
  return false;
}

/** La barre et le tiroir peuvent demander l'état en même temps. Une seule lecture, sans résultat tardif concurrent. */
function surveiller() {
  controleEtat ??= lireEtatT3().finally(() => { controleEtat = null; });
  return controleEtat;
}

async function lireEtatT3() {
  clearTimeout(watchTimer);
  let ready = false;
  try {
    ready = appliquerEtat(await api.t3Etat());
  } catch (err) {
    cadre.pret = false;
    pont.oublier();
    setStatus('err', 'NEXUS ne répond pas');
    showOffline(true, { title: 'NEXUS ne répond pas', detail: err.message, retry: false });
  }
  clearTimeout(watchTimer);
  if (!$('t3-zone')?.hidden) watchTimer = setTimeout(surveiller, ready ? WATCH_MS : 1500);
  return ready;
}

async function relancer(btn) {
  const force = btn.dataset.sur === '1';
  btn.disabled = true;
  try {
    await api.t3Relancer(force);
    delete btn.dataset.sur;
    cadre.liaisons = 0;
    cadre.lieA = 0;
    lastCtx?.notify?.('T3 redémarre.', 'info');
    await surveiller();
  } catch (err) {
    if (err.code === 't3-occupe') {
      btn.dataset.sur = '1';
      setTimeout(() => { delete btn.dataset.sur; }, 15000);
      lastCtx?.notify?.(`${err.message} Clique encore pour relancer quand même.`, 'err');
    } else lastCtx?.notify?.(err.message, 'err');
  } finally {
    btn.disabled = false;
  }
}

function wireOnce() {
  if (wired) return;
  wired = true;

  pont = brancherAtelier({
    cadre, fenetre: () => $('t3-cadre')?.contentWindow,
    visible: () => !affiche.choix && document.visibilityState !== 'hidden'
      && (!$('t3-zone')?.hidden || lastCtx?.activeView?.() === 'livrables'),
    local: id => localProjects(lastState).some(p => p.id === id),
    projetActif: () => currentProject()?.id,
    afficher: (id, hors) => {
      // Une ouverture explicite de « Nouveau fil » peut précéder la réponse de l'ancien cadre.
      if (!$('t3-drawer')?.hidden && affiche.compose && affiche.compose !== id) return;
      setProjetAffiche(id, hors);
    },
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') pont.oublier();
    else if (cadre.vivant && cadre.pret && !cadre.voulu) envoyer({ type: 'nexus-redire' });
  });
  window.addEventListener('nexus:capacite-atelier', ({ detail }) => {
    const pill = $('t3-status-pill');
    if (pill) pill.title = detail === 'native' ? 'Liaison native avec T3 · Insertion sans envoi'
      : detail === 'brouillon' ? 'T3 standard · Insertion dans le nouveau brouillon uniquement'
        : 'T3 standard · Utilise Copier puis colle le texte dans le fil.';
  });

  selectProvider('claudeAgent');

  $('t3-mobile-menu')?.addEventListener('click', () => {
    lastCtx?.toggleSidebar?.();
  });

  $('t3-rail-btn')?.addEventListener('click', () => {
    lastCtx?.toggleRailMode?.();
  });

  $('t3-focus-btn')?.addEventListener('click', () => {
    lastCtx?.toggleFocusMode?.();
  });

  $('t3-open-fiche')?.addEventListener('click', () => {
    const pid = notes.projetId || affiche.id;
    if (!pid || !lastCtx) return;
    toggleNotesDrawer(false);
    lastCtx.ui.selectedProjectId = pid;
    lastCtx.navigate('projects');
  });

  $('t3-notes-btn')?.addEventListener('click', () => toggleNotesDrawer());
  $('t3-notes-close')?.addEventListener('click', () => closeDrawer(true));
  $('t3-notes-etat')?.addEventListener('input', updateNotesEtatCount);

  $('t3-notes-save-etat')?.addEventListener('click', async () => {
    const proj = notesProject();
    const button = $('t3-notes-save-etat');
    const text = $('t3-notes-etat').value.trimEnd();
    if (!proj) return;
    const maxChars = notes.limits?.stateChars || STATE_MAX;
    const maxLines = notes.limits?.stateLines || STATE_MAX_LINES;
    const lines = countStateLines(text);
    if (text.length > maxChars) { lastCtx?.notify?.(`État trop long : ${text.length} caractères, ${maxChars} au plus. Le détail va dans le journal.`, 'err'); return; }
    if (lines > maxLines) { lastCtx?.notify?.(`État trop long : ${lines} lignes, ${maxLines} au plus. Le détail va dans le journal.`, 'err'); return; }
    button.disabled = true;
    try {
      const saved = await saveWithCheck({
        text, button, box: $('t3-notes-etat-check'), notify: lastCtx.notify,
        save: async (extra) => {
          const st = await api.saveProjectState(proj.id, text, { base: notes.version, ...extra });
          notes.version = st.version;
          notes.lu = $('t3-notes-etat').value;
        },
        relire: () => api.getProjectState(proj.id),
      });
      if (saved) {
        lastCtx?.notify?.(`État de « ${proj.name} » enregistré.`, 'ok');
        $('t3-notes-etat-meta').textContent = 'Enregistré à l’instant';
        loadNotesDrawer();
      }
    } catch (err) {
      lastCtx?.notify?.(err.message, 'err');
    } finally {
      button.disabled = !notesProject();
    }
  });

  $('t3-notes-add-journal')?.addEventListener('click', async () => {
    const proj = notesProject();
    const button = $('t3-notes-add-journal');
    const input = $('t3-notes-journal-in');
    const text = input.value.trim();
    if (!proj) return;
    if (!text) {
      lastCtx?.notify?.('Écris d’abord ce que tu veux consigner.', 'err');
      input.focus();
      return;
    }
    button.disabled = true;
    try {
      const saved = await saveWithCheck({
        text, button, box: $('t3-notes-journal-check'), notify: lastCtx.notify,
        save: (extra) => api.addProjectJournal(proj.id, { text, author: 'Toi', ...extra }),
      });
      if (saved) {
        input.value = '';
        lastCtx?.notify?.(`Ajouté au journal de « ${proj.name} ».`, 'ok');
        // Seul le journal est relu : un état en cours d'écriture reste tel quel.
        await loadNotesDrawer({ journalOnly: true });
        loadNotesDrawer();
      }
    } catch (err) {
      lastCtx?.notify?.(err.message, 'err');
    } finally {
      button.disabled = !notesProject();
    }
  });

  $('t3-snap-btn')?.addEventListener('click', async () => {
    const proj = currentProject();
    const btn = $('t3-snap-btn');
    if (!proj || !btn) return;
    btn.disabled = true;
    try {
      const snap = await api.createSnapshot(proj.id, 'Snapshot rapide (Atelier T3)');
      lastCtx?.notify?.(`Snapshot créé pour « ${proj.name} » (${snap.fileCount} fichiers).${snap.incomplet ? ` Attention, il est incomplet : ${snap.incomplet}.` : ''}`, snap.incomplet ? 'err' : 'ok');
    } catch (err) {
      lastCtx?.notify?.(err.message, 'err');
    } finally {
      btn.disabled = !currentProject();
    }
  });

  $('t3-projet')?.addEventListener('change', () => allerAuProjet($('t3-projet').value));

  $('nc-resume')?.addEventListener('click',()=>{
    toggleNotesDrawer(false);toggleDrawer(false);$('nc-passage').hidden=!$('nc-passage').hidden;
  });
  $('t3-compose-btn')?.addEventListener('click', () => toggleDrawer());
  function closeDrawer(notes = false) {
    if (notes) toggleNotesDrawer(false);
    else toggleDrawer(false);
    $(notes ? 't3-notes-btn' : 't3-compose-btn')?.focus?.({preventScroll:true});
  }
  $('t3-drawer-close')?.addEventListener('click', () => closeDrawer());
  $('t3-drawer-cancel')?.addEventListener('click', () => closeDrawer());

  // Recharge T3 là où il est (le fil affiché reste affiché).
  $('t3-reload-btn')?.addEventListener('click', async () => {
    pont.oublier();
    cadre.liaisons = 0;
    cadre.lieA = 0;
    if (!await surveiller()) return;
    if (cadre.vivant && !cadre.chemin.startsWith('/pair')) envoyer({ type: 'nexus-recharger' });
    else $('t3-cadre').src = `${cadre.origine}/`;
  });

  $('t3-retry-btn')?.addEventListener('click', (e) => relancer(e.currentTarget));
  surTheme(direThemeT3);
  const direAppel = () => {
    if (cadre.origine && cadre.vivant) envoyer({ type: 'nexus-dot-appel', actif: document.body.classList.contains('dn-oncall') });
  };
  window.addEventListener('nexus-dot-appel', direAppel);

  window.addEventListener('message', (e) => {
    if (!pont.source(e)) return;
    if (e.data?.type === 'nexus-atelier') {
      if (!$('t3-zone')?.hidden || e.data.action === 'cible') pont.recevoir(e);
      return;
    }
    if (e.data?.type === 'nexus-t3-quitte' && e.data.version === 1) {
      cadre.vivant = false;
      cadre.projetT3 = '';
      pont.oublier();
      return;
    }
    if (e.data?.type === 'nexus-t3') {
      suivreT3(e);
      if (!e.data.veille) { direThemeT3(); direAppel(); }
      return;
    }
    if (e.data?.type === 'nexus-dot-f8' && typeof e.data.appui === 'boolean') window.dispatchEvent(new CustomEvent('nexus-dot-f8', { detail:e.data.appui }));
    if (e.data?.type === 'nexus-t3-focus') lastCtx?.toggleFocusMode?.();
    if (e.data?.type === 'nexus-t3-apercu' && !document.querySelector('dialog[open]')) toggleApercuPanel();
    if (e.data?.type === 'nexus-t3-escape' && !$('t3-apercu-panel').hidden &&
      $('t3-apercu-panel').classList.contains('nc-integrated') && !document.querySelector('dialog[open],.nv-editor,#ap-notes-drawer:not([hidden])')) toggleApercuPanel();
  });

  document.querySelectorAll('[data-t3-provider]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      selectProvider(btn.getAttribute('data-t3-provider'));
      garderBrouillon();
      statutTiroir();
    });
  });

  $('t3-modele')?.addEventListener('change', () => {
    populateEfforts($('t3-effort')?.value);
    garderBrouillon();
  });
  $('t3-effort')?.addEventListener('change', garderBrouillon);
  $('t3-avec-contexte')?.addEventListener('change', () => {
    garderBrouillon();
    refreshContextSummary();
  });
  $('t3-texte')?.addEventListener('input', garderBrouillon);

  $('t3-texte')?.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || document.querySelector?.('dialog[open]')) return;
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      if (!e.repeat && !e.isComposing && !$('t3-submit-btn')?.disabled) $('t3-drawer')?.requestSubmit();
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.repeat || e.isComposing || $('t3-zone')?.hidden ||
        document.querySelector?.('dialog[open], #sidebar.open')) return;
    if (!$('t3-drawer')?.hidden) closeDrawer();
    else if (!$('t3-notes-drawer')?.hidden) closeDrawer(true);
    else return;
    e.preventDefault();
  });

  $('t3-drawer')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const choix = currentProject();
    if (!choix || projetTiroir !== choix.id) {
      lastCtx?.notify?.('Choisis d’abord un projet dans la barre.', 'err');
      return;
    }
    const proj = { id: choix.id, name: choix.name, path: choix.path };
    if (lancements.has(proj.id) || $('t3-drawer').hidden || $('t3-zone').hidden || cadre.blocage) return;
    // Toutes les valeurs viennent du même clic, avant le premier await.
    const b = garderBrouillon();
    const demande = Object.freeze({ ...b, texte: b.texte.trim(), projet: proj.id });
    if (!demande.texte) {
      $('t3-texte').focus();
      return;
    }
    const contexte = demande.avecContexte ? 'avec le contexte NEXUS' : 'sans le contexte NEXUS';
    const navigation = affiche.demande;
    const chemin = cadre.chemin;
    erreurs.delete(proj.id);
    lancements.set(proj.id, `Vérification de T3 pour « ${proj.name} »…`);
    statutTiroir();

    try {
      if (!await surveiller() || !cadre.pret) throw Error(cadre.blocage || 'T3 Code n’est pas prêt. Le brouillon est conservé.');
      if (!availableProviders.includes(demande.provider)) throw Error('L’agent choisi est indisponible. Le brouillon est conservé.');
      if (!localProjects(lastState).some(p => p.id === demande.projet && p.path === proj.path))
        throw Error('Le projet a changé. Vérifie la destination avant de réessayer.');
      lancements.set(proj.id, `Ouverture du fil ${contexte}…`);
      if (projetTiroir === proj.id) statutTiroir();
      const res = await api.t3Discuter(demande);
      if (!res?.id && !res?.page) throw Error('Lancement non confirmé. Vérifie les fils de T3 avant de réessayer.');
      if (projetTiroir === proj.id) garderBrouillon();
      const intact = brouillons.get(proj.id) === b;
      if (intact) {
        brouillons.set(proj.id, Object.freeze({ ...b, texte: '' }));
        if (projetTiroir === proj.id) $('t3-texte').value = '';
      }
      if (intact && projetTiroir === proj.id && !$('t3-drawer').hidden && !$('t3-zone').hidden
        && navigation === affiche.demande && chemin === cadre.chemin) {
        if (res.page) allerDansT3(new URL(res.page).pathname);
        toggleDrawer(false);
      }
      lastCtx?.notify?.(`Fil démarré pour « ${proj.name} » ${contexte}.${intact ? '' : ' Ton nouveau brouillon est conservé.'}${res.avertissement ? ' ' + res.avertissement : ''}`, 'ok');
    } catch (err) {
      if (brouillons.get(proj.id) === b) erreurs.set(proj.id, err.message);
      lastCtx?.notify?.(`« ${proj.name} » · ${err.message}`, 'err');
    } finally {
      lancements.delete(proj.id);
      if (projetTiroir === proj.id) statutTiroir();
    }
  });
}

export async function montrerT3(visible, data, ctx = null) {
  const zone = $('t3-zone');
  if (!zone) return;
  if (data) lastState = data;
  if (ctx) lastCtx = ctx;

  const was = !zone.hidden;
  zone.hidden = !visible;
  wireOnce();
  initApercu({ ctx: lastCtx, getProjects: () => localProjects(lastState) });
  renderProjectSelect();

  if (!visible) {
    if (affiche.choix) { affiche.demande++; affiche.choix = 0; }
    // Dans Livrables, une correction peut viser explicitement le fil encore ouvert en arrière-plan.
    if (lastCtx?.activeView?.() !== 'livrables') pont.oublier();
    clearTimeout(watchTimer);
    toggleDrawer(false);
    toggleNotesDrawer(false);
    return;
  }
  if (!was) {
    if (cadre.vivant && cadre.pret && !cadre.voulu) envoyer({ type: 'nexus-redire' });
    await surveiller();
  }
}

/**
 * Ouvre l'Atelier T3 sur un projet, un fil précis, ou directement sur le tiroir de création avec texte pré-rempli.
 */
export async function ouvrirDansT3({ projectId = '', threadUrl = '', compose = false, text = '', apercuId = '' } = {}, data = null, ctx = null) {
  if (data) lastState = data;
  if (ctx) lastCtx = ctx;
  wireOnce();
  initApercu({ ctx: lastCtx, getProjects: () => localProjects(lastState) });

  if (apercuId) {
    if (projectId && currentProject()?.id !== projectId && !threadUrl) await allerAuProjet(projectId);
    await ouvrirApercuPanel({ id: apercuId });
    if (!threadUrl && !compose && !text) return;
  }

  if (threadUrl || compose || text) {
    affiche.demande++;
    affiche.choix = 0;
  }
  if (threadUrl) {
    toggleDrawer(false);
    if (projectId) setProjetAffiche(projectId);
    allerDansT3(new URL(threadUrl).pathname);
    return;
  }
  if (compose || text) {
    if (projectId) {
      if (!localProjects(lastState).some(p => p.id === projectId)) {
        lastCtx?.notify?.('Choisis un projet local pour ouvrir un fil T3.', 'err');
        return;
      }
      affiche.compose = projectId;
      setProjetAffiche(projectId);
    }
    toggleDrawer(true);
    if (text) ajouterAuTiroir(text);
    return;
  }
  if (projectId) await allerAuProjet(projectId);
}

/** Met à jour les pastilles discrètes dans la barre latérale (Atelier T3 + Échanges IA). */
export function afficherPillsNav(home) {
  const t3Pill = $('nav-t3-pill');
  if (t3Pill) {
    const wait = Number(home?.t3?.enAttente) || 0;
    const live = Number(home?.t3?.enCours) || 0;
    if (wait > 0) {
      t3Pill.textContent = String(wait);
      t3Pill.className = 'nav-pill';
      t3Pill.title = `${wait} fil${wait > 1 ? 's' : ''} T3 attend${wait > 1 ? 'ent' : ''} ton accord ou ta réponse`;
      t3Pill.hidden = false;
    } else if (live > 0) {
      t3Pill.textContent = `${live}…`;
      t3Pill.className = 'nav-pill ok';
      t3Pill.title = `${live} fil${live > 1 ? 's' : ''} T3 en cours`;
      t3Pill.hidden = false;
    } else {
      t3Pill.hidden = true;
    }
  }

  const thPill = $('nav-threads-pill');
  if (thPill) {
    // Les fils lancés par une IA (nexus.mjs) sont lus par elle : les compter ferait grossir la pastille sans fin.
    const interIa = (home?.attend || []).filter((x) => x.threadId && x.type !== 't3_accord' && x.by !== 'claude-code').length;
    if (interIa > 0) {
      thPill.textContent = String(interIa);
      thPill.title = `${interIa} échange${interIa > 1 ? 's' : ''} inter-IA à consulter`;
      thPill.hidden = false;
    } else {
      thPill.hidden = true;
    }
  }
}

export function preparerPassage(id,text) {
  toggleNotesDrawer(false);toggleDrawer(false);
  return passage(id,text,{ctx:lastCtx,currentProject,visit:allerAuProjet});
}
