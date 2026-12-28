import { api } from '../api.mjs';
import { hydrateIcons } from '../icons.mjs';
import { escapeHtml } from '../markdown.mjs';
import { EFFORT_ORDER, EFFORT_SHORT, EFFORT_TIMEOUT_SEC, clampEffort, findModel, modelOptionsHtml } from '../models.mjs';
import { formatTimeoutChoice, formatTypical } from '../format.mjs';
import { describeParts, discardSent, formDraft, occupied, projectTarget, targetChanged, touchDraft, transferRequest, useDraft } from '../brouillons.mjs';
import { bindContextBlock, contextBlockHtml, contextPayload, newContextState, readingFiles } from '../attachments-ui.mjs';
import { agentMissingMessage, nodeHasAgent } from '../node-agents.mjs';

/**
 * Page « Nouvelle demande » (vague 3 de l'audit, fiche A4) : le projet, la demande, l'IA et son effort.
 * Une seule IA ; l'effort reste toujours visible. « Envoyer » fait d'abord les contrôles côté serveur
 * (rien n'est lancé si l'un échoue), puis ouvre la conversation.
 */

/** Modèle proposé d'abord : Gemini 4 Neon (le plus utilisé dans l'historique) ; pour Claude, son propre réglage. */
const DEFAULT_MODEL = { agy: 'gemini-4-neon', claude: '', local: '' };
const AGENTS = [
  { id: 'agy', name: 'Gemini', text: 'Recherche, analyse, rédaction.' },
  { id: 'claude', name: 'Claude', text: 'Commandes, téléchargements, modifications de fichiers : il te demande ton accord.' },
  // Version 1.9.0 (fiche B4b) : sur la carte graphique de ce PC, sans quota ; réponses à vérifier.
  { id: 'local', name: 'IA locale', text: 'Sur ce PC, sans quota, rien ne sort. Tri, première lecture, brouillon : à vérifier.' },
];
const LAST_KEY = 'nexus.demande.dernier';

function readLast() {
  try {
    return JSON.parse(localStorage.getItem(LAST_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

function saveLast(d) {
  try {
    const last = readLast();
    last.agent = d.agent;
    last.efforts = { ...(last.efforts || {}), [d.agent]: d.effort };
    localStorage.setItem(LAST_KEY, JSON.stringify(last));
  } catch { /* stockage du navigateur indisponible : sans importance */ }
}

/** Réglages de départ : ceux que le projet propose, sinon les derniers utilisés, sinon Gemini en Équilibré. */
function applyDefaults(d, project) {
  const last = readLast();
  const pref = project?.context?.preferred || null;
  d.agent = pref?.agent || last.agent || 'agy';
  d.model = pref?.agent ? (pref.model || '') : DEFAULT_MODEL[d.agent];
  d.effort = pref?.effort || last.efforts?.[d.agent] || (d.agent === 'local' ? 'low' : 'medium');
  d.nodeId = 'local';
  d.localTools = [];
}

function draft(ctx) {
  return ctx.ui.demande || useDraft(ctx.ui, formDraft(ctx, '', false, applyDefaults));
}

// Un changement de destination ne transporte ni la question ni le contexte.
// Une piste prépare une demande neuve après accord pour remplacer un brouillon.
export function presetDemande(ctx, projectId, extra = null) {
  const d = formDraft(ctx,projectId || '',false,applyDefaults);
  const preset = extra?.text !== undefined || extra?.title !== undefined;
  if (preset || extra?.appendContext) {
    if (d.busy || readingFiles(d.pieces)) {
      ctx.notify('Une opération est encore en cours pour cette demande.', 'info');
      return false;
    }
    if (preset) {
      if (occupied(d) && !confirm('Remplacer le brouillon de ce projet par la piste ? Son ancien texte, son contexte ajouté et ses fichiers joints seront retirés.')) return false;
      d.text = String(extra.text ?? '');
      d.title = String(extra.title ?? '');
      d.pieces = newContextState();
    }
    if (extra.appendContext) d.pieces.context = [d.pieces.context.trim(), extra.appendContext].filter(Boolean).join('\n\n');
    touchDraft(d);
  }
  useDraft(ctx.ui,d);
  return true;
}

export function fromAdvanced(ctx) {
  const d = ctx.ui.threadDraft;
  if (!occupied(d)) return ctx.openDemande(d?.projectId);
  if (d.busy || readingFiles(d.pieces)) return ctx.notify('Attends la fin de l’opération en cours.', 'info');
  if (targetChanged(d, ctx.state.projects)) return ctx.notify('Vérifie la destination du projet avant de copier.', 'err');
  transferRequest(ctx,d,false,applyDefaults, dest => ctx.openDemande(dest.projectId), true);
}

function usableNodes(state, agent) {
  // Conversations : Claude sur ce PC seulement ; Gemini sur ce PC ou un PC Windows distant.
  return state.nodes.filter((n) => (agent === 'claude' || agent === 'local' ? n.type !== 'ssh' : n.type !== 'ssh' || n.remoteOs !== 'linux'));
}

function contextSummary(project, home) {
  if (!project) return 'question libre, sans contexte';
  const n = (project.context?.files || []).length;
  const etat = Boolean(home?.projets?.find((p) => p.id === project.id)?.etat);
  const rules = Boolean(String(project.context?.rules || '').trim());
  const parts = [];
  if (n) parts.push(`${n} fichier${n > 1 ? 's' : ''} de contexte`);
  if (etat) parts.push('état du projet');
  if (rules) parts.push('consignes');
  return parts.length ? parts.join(', ') : 'pas encore de contexte';
}

function typicalText(stats, agent, effort) {
  const it = (stats?.items || []).find((x) => x.agent === agent && x.effort === effort);
  if (!it) return 'pas encore de mesure';
  const t = formatTypical(it.medianSec, it.p90Sec);
  return it.few ? `${t} · peu de mesures` : t;
}

function timeoutOptionsHtml(selected, effort) {
  const current = Number(selected) || 0;
  const auto = `Selon l’effort (${formatTimeoutChoice(EFFORT_TIMEOUT_SEC[effort] || 600)})`;
  return `<option value="0" ${current ? '' : 'selected'}>${auto}</option>`
    + [300, 600, 1200, 2400, 3600].map((s) => `<option value="${s}" ${current === s ? 'selected' : ''}>${formatTimeoutChoice(s)}</option>`).join('');
}

function checksHtml(d) {
  if (!d.checks) return '';
  const cls = { ok: 'badge-ok', attention: 'badge-amber', bloquant: 'badge-danger' };
  const rows = d.checks.checks.map((c) => `
    <div class="dm-check"><span>${escapeHtml(c.label)}</span><span class="badge ${cls[c.etat] || 'badge-muted'}">${escapeHtml(c.detail)}</span></div>`).join('');
  const head = !d.checks.ok ? '<strong style="color:var(--danger)">Rien n’a été lancé : corrige ce qui est en rouge.</strong>'
    : d.checks.attention ? '<strong style="color:var(--amber)">Rien n’a été lancé. Regarde ce qui est en orange, puis clique sur « Envoyer quand même ».</strong>'
      : '<strong style="color:var(--ok)">Contrôles avant envoi : tout est bon.</strong>';
  return `<div class="dm-checks" id="dm-checks">${head}${rows}</div>`;
}

export function renderDemande(container, ctx) {
  const d = draft(ctx);
  const { ui } = ctx;
  const token = ui.demandeRender = Symbol();
  if (container.querySelector('#dm-page')?.dataset.project !== d.projectId) container.innerHTML = '<div class="card muted">Chargement…</div>';
  // Durées habituelles et état des projets : relus à chaque ouverture de la page (une minute de garde côté serveur).
  Promise.all([api.getDurations().catch(() => null), api.getHome().catch(() => null)]).then(([stats, home]) => {
    if (!container.isConnected || ctx.activeView?.() !== 'demande' || ui.demandeRender !== token || ui.demande !== d) return;
    ui.durations = stats;
    ui.home = home;
    draw(container, ctx, d);
  });
}

function draw(container, ctx, d) {
  const { state, ui, notify } = ctx;
  const project = state.projects.find((p) => p.id === d.projectId) || null;
  const changedTarget = targetChanged(d,state.projects);
  const nodes = usableNodes(state, d.agent);
  const node = nodes.find(n => n.id === d.nodeId);
  const model = findModel(d.agent, d.model) || findModel(d.agent, '');
  if (!findModel(d.agent, d.model)) d.model = '';
  if (!model.noEffort) d.effort = clampEffort(model, d.effort);
  const pref = project?.context?.preferred || null;
  const order = ui.home?.projets?.map((p) => p.id) || [];
  const projects = [...state.projects].sort((x, y) => {
    const ix = order.indexOf(x.id);
    const iy = order.indexOf(y.id);
    return (ix < 0 ? 999 : ix) - (iy < 0 ? 999 : iy);
  });
  const quota = ctx.quota;
  const quotaPct = quota?.known && quota.fiveHour ? Math.round(Number(quota.fiveHour.remainingPct) || 0) : null;
  const cutSec = Number(d.timeoutSec) || EFFORT_TIMEOUT_SEC[model.noEffort ? 'medium' : d.effort] || 600;
  const agentName = AGENTS.find((a) => a.id === d.agent).name;
  const askPossible = d.agent === 'claude' && node?.type !== 'ssh' && project?.editPolicy !== 'none';
  if (d.rights === 'ask' && !askPossible) d.rights = 'plan';
  const sendLabel = d.checks?.ok && d.checks.attention && d.confirmed ? 'Envoyer quand même' : 'Envoyer';

  container.innerHTML = `
    <div id="dm-page" class="dm-page" data-project="${escapeHtml(d.projectId)}">
      <section class="card dm-step">
        <b class="dm-num">1</b>
        <div class="dm-body">
          <div class="ux-send-head"><h2 class="card-title">Sur quel projet ?</h2>
            <button type="button" class="btn btn-ghost btn-sm" id="dm-copy">Copier vers…</button></div>
          <p class="muted dm-note">Chaque projet retrouve son propre brouillon, même après un rechargement.</p>
          ${changedTarget ? `<div role="alert" class="ux-warning">${project ? 'Le dossier du projet a changé. Vérifie la nouvelle destination avant de continuer.' : 'Ce projet est introuvable. Tu peux reprendre les éléments de ton choix avec « Copier vers… ».'}
            ${project ? `<p>${escapeHtml(project.name)} · ${escapeHtml(project.nodeId || 'local')} · ${escapeHtml(project.path)}</p><button class="btn btn-ghost btn-sm" type="button" id="dm-rebind">Utiliser ce nouveau dossier</button>` : ''}</div>` : ''}
          <div class="choice-row" role="group" aria-label="Projet">
            ${projects.map((p) => `
              <button type="button" class="choice ${d.projectId === p.id ? 'selected' : ''}" data-dm-project="${escapeHtml(p.id)}" aria-pressed="${d.projectId === p.id}">
                <b>${escapeHtml(p.name)}</b><span>${escapeHtml(contextSummary(p, ui.home))}</span>
              </button>`).join('')}
            <button type="button" class="choice ${d.projectId ? '' : 'selected'}" data-dm-project="" aria-pressed="${!d.projectId}"><b>Aucun projet</b><span>question libre, sans contexte</span></button>
          </div>
          ${project ? `<p class="muted dm-note">L’IA lira d’abord l’état du projet, ses consignes et ses fichiers de contexte.
            <button class="btn-link" type="button" id="dm-fiche">Voir ce qu’elle recevra</button></p>` : ''}
        </div>
      </section>

      <section class="card dm-step">
        <b class="dm-num">2</b>
        <div class="dm-body">
          <h2 class="card-title"><label for="dm-text">Que veux-tu ?</label></h2>
          ${project?.templates?.length ? `<div class="dm-templates" role="group" aria-label="Demandes prêtes"><span class="muted">Demandes prêtes :</span>${project.templates.map((t) => `<button type="button" class="lot-chip" data-dm-template="${escapeHtml(t.id)}" title="${escapeHtml(t.text.slice(0, 300))}">${escapeHtml(t.title)}</button>`).join('')}</div>`
            : project ? '<p class="muted dm-note" style="margin:0 0 0.5rem">Pas de demande prête pour ce projet. <button class="btn-link" type="button" id="dm-templates-edit">En écrire dans la fiche du projet</button></p>' : ''}
          <textarea id="dm-text" style="min-height:130px" placeholder="Écris ta demande. Ctrl + Entrée pour envoyer.">${escapeHtml(d.text)}</textarea>
          <span class="muted dm-note" id="dm-count"></span>
          <details ${d.pieces.files.length || d.pieces.context || readingFiles(d.pieces) ? 'open' : ''}>
            <summary class="muted" style="cursor:pointer;font-size:0.82rem">Joindre des fichiers ou un contexte</summary>
            <div style="display:grid;gap:0.6rem;margin-top:0.6rem">${contextBlockHtml('dm', d.pieces)}</div>
          </details>
        </div>
      </section>

      <section class="card dm-step">
        <b class="dm-num">3</b>
        <div class="dm-body">
          <h2 class="card-title">À qui, et avec quel effort ?</h2>
          <div class="choice-row" role="group" aria-label="IA">
            ${AGENTS.map((a) => {
              const here = usableNodes(state, a.id).some((n) => nodeHasAgent(n, a.id));
              const proposed = pref?.agent === a.id ? ' Proposé pour ce projet.' : '';
              return `<button type="button" class="choice dm-agent ${d.agent === a.id ? 'selected' : ''}" data-dm-agent="${a.id}" aria-pressed="${d.agent === a.id}" ${here ? '' : 'disabled title="Absent de tes machines"'}>
                <b>${a.name}</b><span>${escapeHtml(a.text)}${proposed}</span></button>`;
            }).join('')}
          </div>
          ${d.agent === 'local' ? `
          <p class="muted dm-note">L’IA locale tourne sur la carte graphique de ce PC : une demande à la fois, et pas pendant une création d’images ou un entraînement. Elle ne voit que la demande, le contexte du projet et les fichiers joints, et ne modifie jamais rien. Elle peut se tromper sur les noms, les dates et les citations : chaque réponse le rappelle.</p>
          <div class="flex-gap" style="flex-wrap:wrap;font-size:0.82rem" id="dm-local-tools">
            <label class="flex-gap" style="cursor:pointer"><input type="checkbox" data-dm-tool="fichiers" ${d.localTools?.includes('fichiers') ? 'checked' : ''}> la laisser lire le dossier du projet (lecture seule)</label>
            <label class="flex-gap" style="cursor:pointer" title="Les mots qu’elle cherche partent sur Internet (DuckDuckGo, Wikipédia) : pas pour une question privée."><input type="checkbox" data-dm-tool="web" ${d.localTools?.includes('web') ? 'checked' : ''}> la laisser chercher sur le web (ses recherches sortent du PC)</label>
          </div>` : ''}
          <h3 class="dm-sub">Effort</h3>
          ${model.noEffort ? '<p class="muted dm-note">Ce modèle règle son effort lui-même.</p>' : d.agent === 'local' ? `
          <div class="choice-row" role="group" aria-label="Effort">
            ${['low', 'medium'].map((e) => `<button type="button" class="choice ${d.effort === e ? 'selected' : ''}" data-dm-effort="${e}" aria-pressed="${d.effort === e}">
                <b>${e === 'low' ? 'Rapide' : 'Avec réflexion'}</b><span>${e === 'low' ? 'conseillé : plus juste en lecture d’actes' : 'plus lent ; utile pour un raisonnement'}</span></button>`).join('')}
          </div>` : `
          <div class="choice-row" role="group" aria-label="Effort">
            ${EFFORT_ORDER.map((e) => {
              const allowed = model.efforts.includes(e);
              const why = e === 'max' && d.agent === 'agy' ? 'Claude seulement' : 'pas avec ce modèle';
              const proposed = pref?.effort === e && pref?.agent === d.agent ? ' · proposé pour ce projet' : '';
              return `<button type="button" class="choice ${d.effort === e ? 'selected' : ''}" data-dm-effort="${e}" aria-pressed="${d.effort === e}" ${allowed ? '' : `disabled title="${why}"`}>
                <b>${EFFORT_SHORT[e]}</b><span>${allowed ? escapeHtml(typicalText(ui.durations, d.agent, e)) + proposed : why}</span></button>`;
            }).join('')}
          </div>`}
          <p class="muted dm-note">${d.agent === 'local' ? 'Aucun quota.' : 'L’effort décide de la durée et de la part de quota.'} Les durées viennent de tes demandes passées. Temps laissé à l’IA : <strong>${formatTimeoutChoice(cutSec)}</strong>, puis la réponse est coupée (ce qui est écrit est gardé).</p>
          ${d.agent === 'agy' && quotaPct !== null ? `<p class="dm-note"><span class="gauge ${quotaPct < 15 ? 'low' : quotaPct < 40 ? 'mid' : 'ok'}"><span class="gauge-label">Quota Gemini</span><span class="gauge-bar"><span style="width:${quotaPct}%"></span></span><span class="gauge-pct">${quotaPct} % sur 5 h</span></span></p>` : ''}
          <details id="dm-advanced" ${ui.demandeAdvanced || !node ? 'open' : ''}>
            <summary class="muted" style="cursor:pointer;font-size:0.82rem">Réglages avancés : machine, modèle exact, temps laissé, droits, titre</summary>
            <div class="dm-adv">
              <div class="form-row">
                <div class="field"><label for="dm-node">Machine</label>
                  <select id="dm-node">${node ? '' : '<option selected disabled value="">Machine indisponible · Choisis-en une autre</option>'}${nodes.map((n) => `<option value="${escapeHtml(n.id)}" ${n.id === d.nodeId ? 'selected' : ''} ${nodeHasAgent(n, d.agent) ? '' : 'disabled'}>${escapeHtml(n.name)}${nodeHasAgent(n, d.agent) ? '' : ` — ${escapeHtml(agentMissingMessage(n, d.agent))}`}</option>`).join('')}</select></div>
                <div class="field"><label for="dm-model">Modèle exact</label><select id="dm-model">${modelOptionsHtml(d.agent, d.model)}</select></div>
              </div>
              <div class="form-row">
                <div class="field"><label for="dm-timeout">Temps laissé à l’IA</label><select id="dm-timeout">${timeoutOptionsHtml(d.timeoutSec, model.noEffort ? 'medium' : d.effort)}</select></div>
                <div class="field"><label for="dm-rights">Droits de l’IA</label>
                  <select id="dm-rights">
                    <option value="plan" ${d.rights === 'plan' ? 'selected' : ''}>Lecture seule</option>
                    <option value="ask" ${d.rights === 'ask' ? 'selected' : ''} ${askPossible ? '' : 'disabled'}>Me demande mon accord pour chaque action${askPossible ? '' : ' (Claude sur ce PC seulement)'}</option>
                  </select>
                  <span class="muted" style="font-size:0.72rem">Pour laisser modifier des fichiers sans accord à chaque fois : dans la conversation, un tour à la fois.</span></div>
              </div>
              <div class="field"><label for="dm-title">Titre (sinon tiré de la demande)</label><input type="text" id="dm-title" value="${escapeHtml(d.title)}"></div>
              ${project ? `<label class="flex-gap" style="font-size:0.82rem;cursor:pointer"><input type="checkbox" id="dm-context-on" ${d.noProjectContext ? '' : 'checked'}> Donner à l’IA le contexte du projet (état, consignes, fichiers à lire)</label>` : ''}

            </div>
          </details>
          <p class="dm-note"><button class="btn-link" type="button" id="dm-old-form">Échange à deux IA / Gemini Drive</button></p>
        </div>
      </section>

      <section class="card dm-send">
        <div id="dm-summary">
          <div><strong>${escapeHtml(project ? project.name : d.projectId ? 'Projet introuvable' : 'Aucun projet')}</strong> · ${agentName}${d.agent === 'local' ? (d.effort === 'low' ? ', sans réflexion' : ', avec réflexion') + (d.localTools?.length ? ` (outils : ${d.localTools.map((t) => (t === 'web' ? 'web' : 'lecture du projet')).join(', ')})` : '') : model.noEffort ? '' : `, effort ${EFFORT_SHORT[d.effort].toLowerCase()}`} · ${d.rights === 'ask' ? 'actions avec ton accord' : 'lecture seule'}${node && node.id !== 'local' ? ` · ${escapeHtml(node.name)}` : ''}</div>
          <div id="dm-parts" class="ux-parts" role="status"></div>
          ${checksHtml(d)}
        </div>
        <button class="btn btn-primary" type="button" id="dm-send"><span class="icon-slot" data-icon="play"></span> <span id="dm-send-label">${sendLabel}</span></button>
      </section>
    </div>`;
  hydrateIcons(container);

  const active = () => ctx.activeView() === 'demande' && ui.demande === d && container.isConnected;
  const redraw = () => {
    if (!active()) return;
    const prev = document.activeElement;
    const key = prev?.id;
    const attr = ['data-dm-agent','data-dm-effort','data-dm-tool'].find(a=>prev?.hasAttribute(a));
    draw(container, ctx, d);
    const next = attr ? [...container.querySelectorAll('['+attr+']')].find(el=>el.getAttribute(attr) === prev.getAttribute(attr)) :
      key && document.getElementById(key);
    if (next && container.contains(next)) next.focus({preventScroll:true});
  };
  const refresh = () => {
    if (!active()) return;
    container.querySelector('#dm-parts').textContent = describeParts(d);
    const locked = Boolean(d.busy || readingFiles(d.pieces));
    container.querySelector('#dm-send').disabled = locked || changedTarget || !node;
    container.querySelector('#dm-copy').disabled = locked || !occupied(d) || (!state.projects.length && !d.projectId);
    container.querySelector('#dm-old-form').disabled = locked || changedTarget;
    container.querySelector('#dm-send-label').textContent = d.busy || (d.confirmed ? 'Envoyer quand même' : 'Envoyer');
    if (!d.checks) container.querySelector('#dm-checks')?.remove();
  };
  const touched = () => { touchDraft(d); refresh(); };
  refresh();
  container.querySelector('#dm-rebind')?.addEventListener('click',()=>{
    d.destination = projectTarget(project);
    touched();
    redraw();
  });
  const textEl = container.querySelector('#dm-text');
  const countEl = container.querySelector('#dm-count');
  const showCount = () => {
    const n = textEl.value.length;
    countEl.textContent = n > 60000 ? `${n} caractères : 60 000 au plus. Mets le détail dans un fichier joint.`
      : n > 26000 ? `${n} caractères : la demande sera remise à l’IA sous forme de fichier.` : n ? `${n} caractères` : '';
    countEl.style.color = n > 60000 ? 'var(--danger)' : '';
  };
  showCount();
  textEl.addEventListener('input', () => { d.text = textEl.value; showCount(); touched(); });
  textEl.addEventListener('keydown', (e) => { if (!e.repeat && !e.isComposing && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); container.querySelector('#dm-send').click(); } });
  // Demandes prêtes du projet (vague 5, B3) : un clic remplit la demande ; ce qui est entre crochets reste à compléter.
  container.querySelectorAll('[data-dm-template]').forEach((b) => b.addEventListener('click', () => {
    const tpl = project?.templates?.find((t) => t.id === b.getAttribute('data-dm-template'));
    if (!tpl) return;
    d.text = textEl.value;
    if (d.text.trim() && d.text.trim() !== tpl.text && d.armedTemplate !== tpl.id) {
      d.armedTemplate = tpl.id;
      return notify('Tu as déjà écrit quelque chose : clique encore sur cette demande prête pour le remplacer.', 'info');
    }
    d.armedTemplate = '';
    d.text = tpl.text;
    touched();
    redraw();
    const area = container.querySelector('#dm-text');
    area.focus();
    const hole = /\[[^\]\n]{1,80}\]/.exec(tpl.text);
    if (hole) area.setSelectionRange(hole.index, hole.index + hole[0].length);
  }));
  container.querySelector('#dm-templates-edit')?.addEventListener('click', () => ctx.openProject(d.projectId, 'modeles'));
  bindContextBlock(container, 'dm', d.pieces, notify, touched);
  const select = dest => {
    ui.demandeRender = Symbol();
    d.confirmed = false;
    d.checks = null;
    useDraft(ui,dest);
    ctx.syncHash?.();
    draw(container,ctx,dest);
    container.querySelector('[data-dm-project][aria-pressed=true]')?.focus({preventScroll:true});
  };
  container.querySelector('#dm-copy').onclick = () => transferRequest(ctx,d,false,applyDefaults,select);
  container.querySelectorAll('[data-dm-project]').forEach((b) => b.addEventListener('click', () => {
    const id = b.getAttribute('data-dm-project');
    if (d.projectId !== id) select(formDraft(ctx,id,false,applyDefaults));
  }));
  container.querySelectorAll('[data-dm-agent]').forEach((b) => b.addEventListener('click', () => {
    const agent = b.getAttribute('data-dm-agent');
    if (agent === d.agent) return;
    d.agent = agent;
    if (agent === 'local' || agent === 'claude') d.nodeId = 'local';
    d.model = pref?.agent === agent ? (pref.model || '') : DEFAULT_MODEL[agent];
    d.effort = (pref?.agent === agent && pref.effort) || readLast().efforts?.[agent] || (agent === 'local' ? 'low' : 'medium');
    d.localTools = [];
    touched();
    redraw();
  }));
  container.querySelectorAll('[data-dm-tool]').forEach((b) => b.addEventListener('change', () => {
    d.localTools = [...container.querySelectorAll('[data-dm-tool]:checked')].map((x) => x.getAttribute('data-dm-tool'));
    touched();
    redraw();
  }));
  container.querySelectorAll('[data-dm-effort]').forEach((b) => b.addEventListener('click', () => { d.effort = b.getAttribute('data-dm-effort'); touched(); redraw(); }));
  container.querySelector('#dm-advanced').addEventListener('toggle', (e) => { ui.demandeAdvanced = e.target.open; });
  container.querySelector('#dm-node').addEventListener('change', (e) => { d.nodeId = e.target.value; touched(); redraw(); });
  container.querySelector('#dm-model').addEventListener('change', (e) => { d.model = e.target.value; touched(); redraw(); });
  container.querySelector('#dm-timeout').addEventListener('change', (e) => { d.timeoutSec = Number(e.target.value) || 0; touched(); redraw(); });
  container.querySelector('#dm-rights').addEventListener('change', (e) => { d.rights = e.target.value; touched(); redraw(); });
  container.querySelector('#dm-title').addEventListener('input', (e) => { d.title = e.target.value; touched(); });
  container.querySelector('#dm-context-on')?.addEventListener('change', (e) => { d.noProjectContext = !e.target.checked; touched(); });
  container.querySelector('#dm-fiche')?.addEventListener('click', () => ctx.openProject(d.projectId));
  container.querySelector('#dm-old-form').onclick = () => {
    const open = dest => {
      useDraft(ui,dest,true);
      ui.threadId = 'new';
      ctx.navigate('threads');
    };
    if (occupied(d)) transferRequest(ctx,d,true,null,open);
    else open(formDraft(ctx,d.projectId,true));
  };

  container.querySelector('#dm-send').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (!active() || d.busy || readingFiles(d.pieces) || targetChanged(d,ctx.state.projects)) return;
    if (!usableNodes(ctx.state,d.agent).some(n=>n.id===d.nodeId)) {
      redraw();
      return notify('Choisis une machine disponible pour cette IA.', 'err');
    }
    if (d.text !== textEl.value) { d.text = textEl.value; touched(); }
    const revision = d.revision;
    const parts = contextPayload(d.pieces);
    const payload = {
      expectedProject: d.destination,
      title: d.title.trim(),
      text: d.text,
      projectId: d.projectId,
      noProjectContext: Boolean(d.projectId && d.noProjectContext),
      timeoutSec: d.timeoutSec,
      askPermissions: d.rights === 'ask',
      participants: { a: { agent: d.agent, nodeId: d.nodeId, model: d.model, effort: d.effort, ...(d.agent === 'local' ? { localTools: [...(d.localTools || [])] } : {}) } },
    };
    d.busy = 'Vérification…';
    refresh();
    try {
      const confirmed = d.confirmed && d.checks?.ok;
      const checks = await api.checkDemande(payload);
      if (!active() || !btn.isConnected || revision !== d.revision || targetChanged(d,ctx.state.projects) ||
          !usableNodes(ctx.state,d.agent).some(n=>n.id===d.nodeId)) {
        if (active()) notify('La demande a changé pendant le contrôle. Rien n’a été envoyé.', 'info');
        return;
      }
      d.checks = checks;
      if (!checks.ok || (checks.attention && !confirmed)) {
        d.confirmed = checks.ok;
        d.busy = '';
        return redraw();
      }
      d.busy = 'Envoi…';
      refresh();
      const res = await api.createThread({ ...payload, ...parts });
      saveLast({agent:payload.participants.a.agent,effort:payload.participants.a.effort});
      const here = active();
      const cleared = discardSent(ui,d,revision);
      ctx.refreshQuota?.();
      notify(cleared ? 'Demande envoyée.' : 'Demande envoyée. Tes changements restent en brouillon.', 'ok');
      if (here && cleared) {
        presetDemande(ctx,d.projectId);
        ui.threadId = res.thread.id;
        ui.threadScrollEnd = true;
        ctx.navigate('threads');
      }
    } catch (err) {
      if (active()) notify(err.message, 'err');
    } finally {
      d.busy = '';
      if (active() && container.querySelector('#dm-send')) refresh();
    }
  });
}
