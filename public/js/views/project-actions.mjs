/**
 * « Actions du projet » dans la fiche d'un projet (version 1.8.0, fiche B1 de l'audit).
 * La page lance des commandes écrites à l'avance dans data/projets/<id>/actions.json ; elle ne peut ni en
 * créer ni en modifier. Une action qui modifie des fichiers demande un second clic.
 * Version 1.11.0 (fiche B5) : une action « fond » tourne hors de NEXUS (elle survit à un redémarrage) ; la page
 * montre la fin de son journal, relue toutes les 3 s, « Tout le journal » et « Arrêter » (avec confirmation).
 */
import { api } from '../api.mjs';
import { escapeHtml } from '../markdown.mjs';
import { formatDuration } from '../format.mjs';

const FOLD_LINES = 40;

function when(iso) {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(Date.now() - 864e5);
  const hm = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }).replace(':', ' h ');
  if (d.toDateString() === today.toDateString()) return `aujourd’hui à ${hm}`;
  if (d.toDateString() === yesterday.toDateString()) return `hier à ${hm}`;
  return `le ${d.toLocaleDateString('fr-FR')} à ${hm}`;
}

function lastText(r) {
  if (!r) return '<span class="muted">jamais lancée</span>';
  const how = r.ok ? '<span class="badge badge-ok">bon</span>' : r.delaiDepasse ? '<span class="badge badge-amber">délai dépassé</span>' : r.arretee ? '<span class="badge badge-muted">arrêtée</span>' : `<span class="badge badge-danger">échec${r.code != null ? ` (code ${r.code})` : ''}</span>`;
  return `${how} <span class="muted">${escapeHtml(when(r.at))}, ${escapeHtml(formatDuration(r.dureeMs))}</span>`;
}

export function actionsState(ui, projectId) {
  ui.projectActions ||= {};
  ui.projectActions[projectId] ||= { data: null, error: '', confirm: '', results: {}, open: {}, loading: false, tails: {}, full: {}, stopArm: '' };
  return ui.projectActions[projectId];
}

/** Durée lisible (travaux de fond : de quelques secondes à plusieurs jours). */
function longDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${String(s % 60).padStart(2, '0')} s`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ${String(m % 60).padStart(2, '0')}`;
  return `${Math.floor(h / 24)} j ${h % 24} h`;
}

const FOND_STATUS = {
  fini: ['terminé', 'badge-ok'],
  echec: ['échec', 'badge-danger'],
  arrete: ['arrêté', 'badge-muted'],
  interrompu: ['interrompu', 'badge-amber'],
  'delai-depasse': ['délai dépassé', 'badge-amber'],
};

function fondEndHtml(f) {
  const [label, cls] = FOND_STATUS[f.status] || [f.status, 'badge-muted'];
  return `<span class="badge ${cls}">${escapeHtml(label)}${f.status === 'echec' && f.exitCode != null ? ` (code ${f.exitCode})` : ''}</span> <span class="muted">${escapeHtml(when(f.startedAt))}, ${escapeHtml(longDuration(f.dureeMs))}</span>${f.erreur ? ` <span style="color:var(--amber)">${escapeHtml(f.erreur)}</span>` : ''}`;
}

/** Bloc d'un travail de fond : en cours (fin du journal) ou dernier fini (« Voir le journal »). */
function fondHtml(a, st) {
  const f = a.fondEnCours;
  const full = st.full[a.id];
  const fullHtml = full ? `
      <div class="flex-between" style="flex-wrap:wrap;gap:0.4rem"><span class="muted" style="font-size:0.76rem">Tout le journal${full.coupe ? ' (les 2 derniers Mo)' : ''} : ${Math.round((full.octets || 0) / 1024)} Ko</span><button class="btn btn-ghost btn-sm" type="button" data-pf-fold="${escapeHtml(a.id)}">Replier</button></div>
      <pre class="cmd-preview" style="white-space:pre-wrap;max-height:420px;overflow:auto;margin:0" data-pf-full="${escapeHtml(a.id)}">${escapeHtml(full.texte || '(journal vide)')}</pre>` : '';
  if (f) {
    return `
      <div class="pa-output" data-pf-live="${escapeHtml(a.id)}" data-pf-fond="${escapeHtml(f.id)}">
        <div class="flex-between" style="flex-wrap:wrap;gap:0.4rem">
          <span style="font-size:0.78rem"><span class="dot dot-warn home-pulse"></span> Travail de fond en cours <span data-pf-since="${escapeHtml(a.id)}">depuis ${escapeHtml(longDuration(f.dureeMs))}</span>${f.carte ? ' · <span class="muted">la carte graphique est réservée</span>' : ''}</span>
          ${full ? '' : `<button class="btn btn-ghost btn-sm" type="button" data-pf-full-open="${escapeHtml(a.id)}" data-pf-id="${escapeHtml(f.id)}">Tout le journal</button>`}
        </div>
        <span class="muted" style="font-size:0.74rem">Il continue même si tu fermes la page ou si NEXUS redémarre. Fin du journal, relue toutes les 3 s :</span>
        <pre class="cmd-preview" style="white-space:pre-wrap;max-height:320px;overflow:auto;margin:0" data-pf-tail="${escapeHtml(a.id)}">${escapeHtml(st.tails[a.id] || '(rien encore)')}</pre>
        ${fullHtml}
      </div>`;
  }
  const last = a.dernierFond;
  if (!last) return '<div style="font-size:0.78rem">Dernier lancement : <span class="muted">jamais lancé</span></div>';
  return `
      <div class="pa-output" data-pf-last="${escapeHtml(a.id)}">
        <div class="flex-between" style="flex-wrap:wrap;gap:0.4rem">
          <span style="font-size:0.78rem">Dernier lancement : ${fondEndHtml(last)}</span>
          ${full ? '' : `<button class="btn btn-ghost btn-sm" type="button" data-pf-full-open="${escapeHtml(a.id)}" data-pf-id="${escapeHtml(last.id)}">Voir le journal</button>`}
        </div>
        ${fullHtml}
      </div>`;
}

export async function loadActions(ui, project) {
  const st = actionsState(ui, project.id);
  st.loading = true;
  try {
    st.data = await api.listProjectActions(project.id);
    st.error = '';
  } catch (err) {
    st.error = err.message;
  }
  st.loading = false;
}

function outputHtml(actionId, res, open) {
  if (!res) return '';
  const lines = String(res.sortie || '').split('\n');
  const long = lines.length > FOLD_LINES && !open;
  const shown = long ? lines.slice(-FOLD_LINES).join('\n') : res.sortie;
  return `
    <div class="pa-output" data-pa-output="${escapeHtml(actionId)}">
      <div class="flex-between" style="flex-wrap:wrap;gap:0.4rem">
        <span style="font-size:0.78rem">${lastText(res)}${res.erreur ? ` <span style="color:var(--amber)">${escapeHtml(res.erreur)}</span>` : ''}${res.tronquee ? ' <span class="muted">(sortie raccourcie au milieu)</span>' : ''}</span>
        <span class="flex-gap">
          ${lines.length > FOLD_LINES ? `<button class="btn btn-ghost btn-sm" type="button" data-pa-fold="${escapeHtml(actionId)}">${open ? 'Replier' : `Tout afficher (${lines.length} lignes)`}</button>` : ''}
          <button class="btn btn-ghost btn-sm" type="button" data-pa-join="${escapeHtml(actionId)}" title="Ouvre « Nouvelle demande » sur ce projet, avec cette sortie dans le contexte">Joindre à une demande</button>
        </span>
      </div>
      ${long ? `<div class="muted" style="font-size:0.74rem">… ${lines.length - FOLD_LINES} lignes plus haut, repliées</div>` : ''}
      <pre class="cmd-preview" style="white-space:pre-wrap;max-height:420px;overflow:auto;margin:0">${escapeHtml(shown || '(aucune sortie)')}</pre>
    </div>`;
}

export function actionsHtml(project, ui) {
  const st = actionsState(ui, project.id);
  const data = st.data;
  let body;
  if (st.error) body = `<div class="empty-state">Actions illisibles : ${escapeHtml(st.error)}</div>`;
  else if (!data) body = '<div class="empty-state">Chargement des actions…</div>';
  else if (data.erreur) body = `<div class="cmd-preview" style="color:var(--amber);white-space:pre-wrap" id="pa-error">${escapeHtml(data.erreur)}</div><p class="muted" style="margin:0;font-size:0.78rem">Fichier : <span class="mono">${escapeHtml(data.file)}</span>. Aucune action n’est proposée tant qu’il n’est pas corrigé.</p>`;
  else if (data.absent) {
    body = `<details class="ux-project-fold" id="pa-absent"><summary>Aucune action définie · Comment en ajouter ?</summary>
      <p>Les actions sont déclarées dans un fichier sur ce PC. NEXUS peut le lire.</p>
      <span class="mono">${escapeHtml(data.file)}</span>
      <button type="button" class="btn btn-ghost btn-sm" id="pa-copy-path">Copier le chemin</button>
      <p>Exemple de configuration</p>
      <pre class="cmd-preview" style="white-space:pre-wrap;margin:0">${escapeHtml(JSON.stringify(data.exemple, null, 2))}</pre>
      <p class="muted" style="margin:0;font-size:0.76rem">Types : <span class="mono">npm</span> (un script de package.json), <span class="mono">node</span> (un fichier .mjs du projet), <span class="mono">powershell</span> (un .ps1 du projet), <span class="mono">programme</span> (un .exe, chemin complet). « effet » : <span class="mono">lecture</span> ou <span class="mono">modifie</span>. Jamais de ligne de commande libre.</p></details>`;
  } else if (!data.actions.length) body = '<div class="empty-state">Le fichier d’actions ne déclare aucune action.</div>';
  else {
    body = `<div class="list-stack" id="pa-list">${data.actions.map((a) => {
      const running = data.enCours?.action === a.id;
      // Une action de fond ne dépend pas des actions ordinaires (et inversement).
      const other = !a.fond && data.enCours && !running;
      const fondLive = a.fond && a.fondEnCours;
      const stopArmed = st.stopArm === a.id;
      const res = st.results[a.id];
      const confirming = st.confirm === a.id;
      return `
        <div class="pa-row" data-pa-id="${escapeHtml(a.id)}">
          <div class="flex-between" style="flex-wrap:wrap;gap:0.5rem">
            <div style="display:grid;gap:0.2rem;min-width:0">
              <strong>${escapeHtml(a.label)}</strong>
              <span class="mono muted" style="font-size:0.76rem;word-break:break-all">${escapeHtml(a.apercu)}</span>
            </div>
            <div class="flex-gap" style="flex-wrap:wrap">
              ${a.fond ? '<span class="badge badge-violet" title="Tourne hors de NEXUS : continue si la page est fermée ou si NEXUS redémarre">travail de fond</span>' : ''}
              ${a.carte ? '<span class="badge badge-amber" title="Un seul travail sur la carte graphique à la fois ; images et IA locale attendent sa fin">carte graphique</span>' : ''}
              ${a.effet === 'modifie' ? '<span class="badge badge-amber" title="Cette commande peut changer des fichiers du projet">modifie des fichiers</span>' : '<span class="badge badge-cyan">lecture seule</span>'}
              ${fondLive
                ? (stopArmed
                  ? `<button class="btn btn-danger btn-sm" type="button" data-pf-stop="${escapeHtml(a.fondEnCours.id)}" data-pf-confirmed="1">Confirmer : arrêter</button><button class="btn btn-ghost btn-sm" type="button" data-pf-stop-cancel="${escapeHtml(a.id)}">Annuler</button>`
                  : `<button class="btn btn-ghost btn-sm" type="button" data-pf-stop="${escapeHtml(a.fondEnCours.id)}" data-pf-action="${escapeHtml(a.id)}">Arrêter</button>`)
                : running
                ? `<span class="muted" style="font-size:0.78rem" data-pa-since="${escapeHtml(a.id)}">en cours depuis ${Math.round((data.enCours.depuisMs || 0) / 1000)} s</span><button class="btn btn-ghost btn-sm" type="button" data-pa-stop="${escapeHtml(a.id)}">Arrêter</button>`
                : confirming
                  ? `<button class="btn btn-amber btn-sm" type="button" data-pa-run="${escapeHtml(a.id)}" data-pa-confirmed="1">Confirmer : lancer</button><button class="btn btn-ghost btn-sm" type="button" data-pa-cancel="${escapeHtml(a.id)}">Annuler</button>`
                  : `<button class="btn btn-primary btn-sm" type="button" data-pa-run="${escapeHtml(a.id)}" ${other ? 'disabled title="Une autre action de ce projet est en cours"' : ''}>Lancer</button>`}
            </div>
          </div>
          ${confirming ? `<div style="color:var(--amber);font-size:0.78rem">« ${escapeHtml(a.label)} » peut modifier des fichiers du projet. Clique sur « Confirmer : lancer » pour continuer.</div>` : ''}
          ${stopArmed ? `<div style="color:var(--amber);font-size:0.78rem">Arrêter « ${escapeHtml(a.label)} » ? La commande et ce qu’elle a lancé seront arrêtés ; le journal est gardé.</div>` : ''}
          ${a.fond ? fondHtml(a, st) : res ? outputHtml(a.id, res, st.open[a.id]) : `<div style="font-size:0.78rem">Dernier lancement : ${lastText(a.dernier)}</div>`}
        </div>`;
    }).join('')}</div>`;
  }
  return `
    <section class="card" id="proj-actions" style="display:grid;gap:0.7rem">
      <div class="card-header" style="margin-bottom:0">
        <h2 class="card-title"><span class="icon-slot" data-icon="terminal"></span> Actions du projet</h2>
      </div>
      <p class="muted" style="margin:0;font-size:0.8rem">Des commandes écrites à l’avance pour ce projet (vérifier les données, un contrôle…), lancées d’un clic sur ce PC. La page ne peut pas en ajouter ni en modifier.</p>
      ${body}
    </section>`;
}

let pollTimer = null;
let fondTimer = null;

export function bindActions(container, ctx, project, rerender) {
  const { ui, notify } = ctx;
  const st = actionsState(ui, project.id);
  container.querySelector('#pa-copy-path')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(st.data.file);
      notify('Chemin copié.', 'ok');
    } catch { notify('Sélectionne le chemin pour le copier.', 'err'); }
  });
  const present = () => ctx.activeView() === 'projects' && Boolean(container.querySelector('#proj-actions')) && ui.selectedProjectId === project.id;
  const refresh = async () => {
    await loadActions(ui, project);
    if (present()) rerender();
  };
  clearTimeout(pollTimer);
  clearTimeout(fondTimer);
  // Travaux de fond en cours : fin du journal relue toutes les 3 s, mise à jour sur place (sans redessiner la fiche).
  const liveFonds = (st.data?.actions || []).filter((a) => a.fond && a.fondEnCours);
  const pollFonds = async () => {
    if (!present()) return;
    let changed = false;
    for (const a of liveFonds) {
      try {
        const f = await api.fond(a.fondEnCours.id, 40);
        st.tails[a.id] = f.journal;
        const pre = container.querySelector(`[data-pf-tail="${CSS.escape(a.id)}"]`);
        if (pre) {
          const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 8;
          pre.textContent = f.journal || '(rien encore)';
          if (atBottom) pre.scrollTop = pre.scrollHeight;
        }
        const since = container.querySelector(`[data-pf-since="${CSS.escape(a.id)}"]`);
        if (since) since.textContent = `depuis ${longDuration(f.dureeMs)}`;
        if (!f.enCours) changed = true;
      } catch { /* on réessaiera */ }
    }
    if (changed) return refresh();
    if (present()) fondTimer = setTimeout(pollFonds, 3000);
  };
  if (liveFonds.length) {
    if (liveFonds.some((a) => st.tails[a.id] === undefined)) pollFonds();
    else fondTimer = setTimeout(pollFonds, 3000);
  }
  // Une action en cours : la page suit son avancée (toutes les 1,5 s), puis affiche sa sortie.
  if (st.data?.enCours) {
    const actionId = st.data.enCours.action;
    pollTimer = setTimeout(async () => {
      if (!present()) return;
      try {
        const r = await api.projectActionResult(project.id, actionId);
        if (!r.enCours && r.resultat) st.results[actionId] = r.resultat;
      } catch { /* on réessaiera */ }
      refresh();
    }, 1500);
  }
  container.querySelectorAll('[data-pa-run]').forEach((b) => b.addEventListener('click', async () => {
    const id = b.getAttribute('data-pa-run');
    const action = st.data.actions.find((a) => a.id === id);
    const confirmed = b.hasAttribute('data-pa-confirmed');
    if (action.effet === 'modifie' && !confirmed) {
      st.confirm = id;
      return rerender();
    }
    st.confirm = '';
    b.disabled = true;
    try {
      const r = await api.launchProjectAction(project.id, id, confirmed);
      delete st.results[id];
      delete st.full[id];
      delete st.tails[id];
      if (r.fond) notify(`« ${r.label} » est lancé en travail de fond : il continue même si tu fermes la page.`, 'ok');
    } catch (err) {
      notify(err.message, 'err');
    }
    refresh();
  }));
  container.querySelectorAll('[data-pa-cancel]').forEach((b) => b.addEventListener('click', () => { st.confirm = ''; rerender(); }));
  container.querySelectorAll('[data-pf-stop]').forEach((b) => b.addEventListener('click', async () => {
    if (!b.hasAttribute('data-pf-confirmed')) {
      st.stopArm = b.getAttribute('data-pf-action');
      return rerender();
    }
    st.stopArm = '';
    b.disabled = true;
    b.textContent = 'Arrêt en cours…';
    try {
      const r = await api.stopFond(b.getAttribute('data-pf-stop'));
      notify(r.status === 'arrete' ? 'Travail de fond arrêté. Son journal est gardé.' : 'Le travail était déjà fini.', 'info');
    } catch (err) {
      notify(err.message, 'err');
    }
    refresh();
  }));
  container.querySelectorAll('[data-pf-stop-cancel]').forEach((b) => b.addEventListener('click', () => { st.stopArm = ''; rerender(); }));
  container.querySelectorAll('[data-pf-full-open]').forEach((b) => b.addEventListener('click', async () => {
    const actionId = b.getAttribute('data-pf-full-open');
    b.disabled = true;
    try {
      st.full[actionId] = await api.fondJournal(b.getAttribute('data-pf-id'));
    } catch (err) {
      notify(err.message, 'err');
    }
    rerender();
  }));
  container.querySelectorAll('[data-pf-fold]').forEach((b) => b.addEventListener('click', () => { delete st.full[b.getAttribute('data-pf-fold')]; rerender(); }));
  container.querySelectorAll('[data-pa-stop]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try {
      await api.stopProjectAction(project.id, b.getAttribute('data-pa-stop'));
      notify('Action arrêtée.', 'info');
    } catch (err) {
      notify(err.message, 'err');
    }
    refresh();
  }));
  container.querySelectorAll('[data-pa-fold]').forEach((b) => b.addEventListener('click', () => {
    const id = b.getAttribute('data-pa-fold');
    st.open[id] = !st.open[id];
    rerender();
  }));
  container.querySelectorAll('[data-pa-join]').forEach((b) => b.addEventListener('click', () => {
    const id = b.getAttribute('data-pa-join');
    const res = st.results[id];
    if (!res) return;
    const head = `Sortie de l’action « ${res.label} » du projet « ${project.name} » (${when(res.at)}, ${res.ok ? 'bon' : 'échec'}) :`;
    const appendContext = `${head}\n\n${String(res.sortie || '(aucune sortie)').slice(0, 50000)}`;
    if (ctx.openDemande(project.id,{appendContext}) === false) return;
    notify('La sortie est dans le contexte de la demande (« Contexte et fichiers joints »).', 'info');
  }));
  // Dernier résultat connu de chaque action déjà lancée : lu une fois, pour montrer sa sortie.
  container.querySelectorAll('[data-pa-id]').forEach((row) => {
    const id = row.getAttribute('data-pa-id');
    const action = st.data?.actions.find((a) => a.id === id);
    if (action?.dernier && !action.fond && !st.results[id] && !st.data.enCours) {
      api.projectActionResult(project.id, id).then((r) => {
        if (r.resultat) {
          st.results[id] = r.resultat;
          if (present()) rerender();
        }
      }).catch(() => {});
    }
  });
}
