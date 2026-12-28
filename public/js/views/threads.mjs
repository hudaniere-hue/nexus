import { api, subscribeRunStream } from '../api.mjs';
import { connected, newNote } from './obsidian.mjs';
import { hydrateIcons } from '../icons.mjs';
import { bindMarkdownCopyButtons, escapeHtml, renderMarkdown } from '../markdown.mjs';
import { copyRich, copyRichMessage } from '../output-tools.mjs';
import { EFFORT_LABELS, EFFORT_ORDER, EFFORT_SHORT, EFFORT_TIMEOUT_SEC, clampEffort, effortOptionsHtml, findModel, modelOptionsHtml, threadTimeoutSelection } from '../models.mjs';
import { JOURNAL_PLACEHOLDER, saveWithCheck } from './project-fiche.mjs';
import { formatDuration, formatTimeoutChoice, statusInfo } from '../format.mjs';
import { fromAdvanced } from './demande.mjs';
import { describeParts, discardSent, formDraft, projectTarget, targetChanged, touchDraft, useDraft } from '../brouillons.mjs';
import { bindContextBlock, contextBlockHtml, contextPayload, readingFiles } from '../attachments-ui.mjs';
import { agentMissingMessage, nodeHasAgent, pickAvailableAgent } from '../node-agents.mjs';
import { nodeName, projectNodeId, projectOptionsHtml } from '../tag-filter.mjs';
import { threadWriteMismatch } from '../thread-project.mjs';
import { highlightSource, showMessageLivrables } from '../sources-livrables.mjs';

/**
 * Page « Conversations » : discussion suivie entre l'utilisateur et une ou deux IA qui gardent chacune
 * leur conversation ; échange automatique borné ; porte d'édition (1 tour, sur confirmation).
 * Vague 5 de l'audit (fiche A5) : liste par projet avec recherche, filtres et archives ; messages longs
 * repliés ; zone d'écriture collée en bas ; « Garder dans le projet ».
 */

const STATUS_LABELS = {
  idle: ['À toi', 'badge-cyan'],
  running: ['En cours…', 'badge-amber'],
  waiting_human: ['Attend ta réponse', 'badge-violet'],
  done: ['Terminé', 'badge-ok'],
  stopped: ['Arrêté', 'badge-muted'],
  error: ['Erreur', 'badge-danger'],
};
const SIGNAL_LABELS = { SUITE_IA: 'passe à l’autre IA', BESOIN_HUMAIN: 'attend ta décision', TERMINE: 'terminé' };
const PORTABLE_PRESET = { a: { agent: 'agy', nodeId: 'node-portable-2908' }, b: { agent: 'claude', nodeId: 'local' } };
/** Gemini dans Google Drive (panneau Gemini de drive.google.com, quota de l'appli Gemini). */
const GDRIVE = 'gdrive';
const GDRIVE_PHRASE = 'Fais la tâche de boite.md';

let pollTimer = null;
let unsubStream = null;
let streamRunId = '';

function stopLive() {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
  if (unsubStream) unsubStream();
  unsubStream = null;
  streamRunId = '';
}

function agentLabel(agent) {
  if (agent === 'pilot') return 'Claude Code';
  if (agent === 'local') return 'IA locale';
  return agent === 'claude' ? 'Claude' : 'Gemini';
}

function pLabel(p) {
  return `${agentLabel(p.agent)} (${p.nodeName || p.nodeId})`;
}

function statusBadge(status) {
  const [label, cls] = STATUS_LABELS[status] || [status, 'badge-muted'];
  return `<span class="badge ${cls}">${escapeHtml(label)}</span>`;
}

/** Menu du délai par tour : automatique (selon l'effort de l'IA qui répond) ou une durée choisie. */
function timeoutOptionsHtml(selected) {
  const current = Number(selected) || 0;
  const choices = [300, 600, 1200, 2400, 3600];
  if (current && !choices.includes(current)) choices.push(current);
  const auto = `Automatique, selon l’effort (${['low', 'medium', 'high', 'xhigh'].map((e) => `${EFFORT_LABELS[e].split(' (')[0]} ${formatTimeoutChoice(EFFORT_TIMEOUT_SEC[e])}`).join(', ')})`;
  return `<option value="0" ${current ? '' : 'selected'} title="${escapeHtml(auto)}" aria-label="${escapeHtml(auto)}">Auto · selon l’effort</option>`
    + choices.sort((x, y) => x - y).map((s) => `<option value="${s}" ${current === s ? 'selected' : ''}>${formatTimeoutChoice(s)} au plus</option>`).join('');
}

function timeAgo(iso) {
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 1) return 'à l’instant';
  if (min < 60) return `il y a ${min} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `il y a ${h} h` : `il y a ${Math.round(h / 24)} j`;
}

export function renderThreads(container, ctx) {
  stopLive();
  const { ui } = ctx;
  const requestedId = ui.threadId;
  const token = ui.threadRender = Symbol();
  const active = () => ui.threadRender === token && container.isConnected && ui.threadId === requestedId && (!ctx.activeView || ctx.activeView() === 'threads');
  // Les corrections en brouillon ne doivent jamais réapparaître dans un autre fil.
  ui.threadReplies ||= new Map();
  ctx.syncHash?.();
  if (requestedId === 'new' && !ui.threadDraft) useDraft(ui,formDraft(ctx,'',true),true);
  // Page déjà affichée (envoi, tour suivant) : on garde le contenu et la position pendant le chargement,
  // sinon la page remonte tout en haut.
  const scroller = document.scrollingElement || document.documentElement;
  const keepY = container.querySelector('#thread-main') ? scroller.scrollTop : null;
  if (keepY === null) container.innerHTML = '<div class="card muted">Chargement des fils…</div>';
  api.listThreads()
    .then(async (list) => {
      if (!active()) return;
      // État de Google Drive (dossiers de Mon Drive/NEXUS) : une fois par affichage de la page.
      if (!ui.gdrive) {
        const drive = await api.gdriveStatus().catch(() => ({ available: false, folders: [] }));
        if (!active()) return;
        ui.gdrive = drive;
      }
      let thread = null;
      // File d'attente (vague 4) : le tour lancé dans la conversation ouverte attend-il encore sa place ?
      const waitingRow = list.find((t) => t.id === ui.threadId && t.queued);
      ui.threadQueued = waitingRow ? { id: waitingRow.id, ahead: waitingRow.queueAhead || 0 } : null;
      let error = '';
      if (requestedId && requestedId !== 'new') {
        // Ouvert dans la page : ses réponses sont lues (l'accueil ne le signale plus).
        thread = await api.getThread(requestedId, true).catch((err) => { error = err.message; return null; });
      }
      if (!active()) return;
      if (error) ui.threadId = '';
      const back = ctx.state.ui?.livrableMessageId || ctx.state.ui?.livrableRunId ? ctx.state.ui : ui;
      const { livrableMessageId, livrableRunId } = back;
      const jumping = Boolean(livrableMessageId || livrableRunId);
      const message = jumping && thread?.messages.find(m =>
        (!livrableMessageId || m.id === livrableMessageId) && (!livrableRunId || m.runId === livrableRunId));
      if (message) {
        ui.threadOpenMsgs ||= {};
        const open = ui.threadOpenMsgs[thread.id] ||= [];
        if (!open.includes(message.id)) open.push(message.id);
      }
      draw(container, ctx, list, thread);
      if (jumping) {
        back.livrableMessageId = '';
        back.livrableRunId = '';
        ui.threadScrollEnd = false;
        ui.threadFindJump = false;
        const target = message && [...container.querySelectorAll('[data-msg-id]')].find(card => card.dataset.msgId === message.id);
        if (target) highlightSource(target);
        else {
          ctx.notify(error || 'Le message d’origine est introuvable dans ce fil.', 'err');
          if (livrableRunId && ctx.openRunInHistory) {
            const link = document.createElement('button');
            link.type = 'button';
            link.className = 'btn btn-ghost btn-sm';
            link.textContent = 'Rechercher l’exécution d’origine dans l’historique';
            link.addEventListener('click', () => {
              ui.livrableRunId = livrableRunId;
              ctx.openRunInHistory(livrableRunId);
            });
            container.querySelector('#thread-main').prepend(link);
            highlightSource(link);
          }
        }
      } else if (error) {
        ctx.notify(error, 'err');
      } else if (thread && ui.livrableReply === thread.id && container.querySelector('#thread-reply')) {
        ui.livrableReply = '';
        ui.threadScrollEnd = false;
        ui.threadFindJump = false;
        highlightSource(container.querySelector('#thread-reply'));
      } else if (ui.threadScrollEnd && thread) {
        // Après un envoi : on descend sur la réponse en cours (ou le dernier message).
        ui.threadScrollEnd = false;
        ui.threadFindJump = false;
        const target = container.querySelector('#thread-live')?.closest('.card') || [...container.querySelectorAll('#thread-messages > .card')].pop();
        target?.scrollIntoView({ block: 'center' });
      } else if (ui.threadFindJump && thread) {
        // Ouverte depuis une recherche : on va au premier passage trouvé.
        ui.threadFindJump = false;
        (container.querySelector('mark.thread-mark') || container.querySelector('#thread-main'))?.scrollIntoView({ block: 'center' });
      } else if (keepY !== null) {
        scroller.scrollTop = keepY;
      }
    })
    .catch((err) => { if (active()) container.innerHTML = `<div class="card">${escapeHtml(err.message)}</div>`; });
}

function emptyConsultHtml(list) {
  return `
    <div class="card" style="display:grid;gap:0.85rem;align-content:start">
      <div class="card-header" style="margin-bottom:0">
        <h2 class="card-title"><span class="icon-slot" data-icon="messages"></span> Consultation des échanges IA</h2>
      </div>
      <p class="muted" style="margin:0;font-size:0.86rem">
        Cette vue regroupe les fils lancés par tes IA entre elles (via <code>nexus.mjs</code>) ou les échanges ponctuels à deux IA / Gemini Drive.
        Pour travailler sur tes projets au quotidien, l’<strong>Atelier (T3)</strong> est ton espace principal.
      </p>
      <div class="empty-state" style="padding:1.15rem">
        ${list.length ? 'Choisis un échange dans la liste à gauche pour lire son contenu.' : 'Aucun échange inter-IA enregistré pour l’instant.'}
      </div>
      <div class="flex-gap">
        <button class="btn btn-primary btn-sm" type="button" id="thread-go-t3"><span class="icon-slot" data-icon="terminal"></span> Ouvrir l’Atelier (T3)</button>
      </div>
    </div>`;
}

function draw(container, ctx, list, thread) {
  const { ui } = ctx;
  const showForm = !thread && ui.threadId === 'new';
  const showConsult = !thread && !showForm;
  container.innerHTML = `
    <section class="split-main threads-layout ${ui.threadId ? 'has-open' : ''}">
      <div class="card threads-list" style="display:grid;gap:0.75rem;align-content:start">
        <div class="card-header" style="margin-bottom:0">
          <h2 class="card-title"><span class="icon-slot" data-icon="messages"></span> Échanges IA</h2>
          <button class="btn btn-ghost btn-sm" type="button" id="thread-ask-btn"><span class="icon-slot" data-icon="plus"></span> Nouvelle demande</button>
        </div>
        <p class="muted" style="margin:0;font-size:0.78rem">Fils utilisés par tes IA entre elles (<code>nexus.mjs</code>).
          ${showForm ? '' : '<button class="btn-link" type="button" id="thread-new-btn">Échange à deux IA / Gemini Drive</button>'}</p>
        <div class="thread-tools">
          <input type="text" inputmode="search" id="thread-search" value="${escapeHtml(ui.threadSearch || '')}" placeholder="Chercher dans les échanges (titre ou texte)" aria-label="Chercher dans les échanges">
          <div class="choice-row" id="thread-filters" role="group" aria-label="Filtrer les échanges">${filtersHtml(list, ui)}</div>
        </div>
        <div id="thread-rows">${rowsHtml(ctx, list, thread?.id || '')}</div>
      </div>
      <div id="thread-main">${showConsult ? emptyConsultHtml(list) : showForm ? newThreadHtml(ctx) : threadHtml(ctx, thread)}</div>
    </section>`;
  hydrateIcons(container);

  container.querySelector('#thread-new-btn')?.addEventListener('click', () => { ui.threadId = 'new'; renderThreads(container, ctx); });
  container.querySelector('#thread-go-t3')?.addEventListener('click', () => ctx.openT3?.());
  container.querySelector('#thread-ask-btn').addEventListener('click', () => showForm ? fromAdvanced(ctx) : ctx.openDemande(thread ? thread.projectId || '' : undefined));
  // Téléphone : un seul panneau à la fois, ce bouton revient à la liste des fils.
  if (!showForm) container.querySelector('#thread-back')?.addEventListener('click', () => { ui.threadId = ''; renderThreads(container, ctx); });
  bindList(container, ctx, list, thread?.id || '');
  if (showForm) bindNewThread(container, ctx);
  else if (thread) bindThread(container, ctx, thread);
}

/* ---------- Nouveau fil ---------- */

function participantDraft(ctx, slot) {
  const { ui, state } = ctx;
  const d = ui.threadDraft;
  const fallback = slot === 'a' ? { agent: 'agy', nodeId: 'local' } : { agent: 'claude', nodeId: 'local' };
  const nodeId = d[`${slot}Node`] || fallback.nodeId;
  const node = state.nodes.find(n => n.id === nodeId && (n.type !== 'ssh' || n.remoteOs !== 'linux'));
  if (d[`${slot}Agent`] === GDRIVE) return { agent: GDRIVE, nodeId, node, model: '', effort: '' };
  const agent = d[`${slot}Agent`] || pickAvailableAgent(node, fallback.agent);
  const model = agent === d[`${slot}Agent`] ? (d[`${slot}Model`] || '') : '';
  return { agent, nodeId, node, model, effort: d[`${slot}Effort`] || 'medium' };
}

const THREAD_AGENT_LABELS = { agy: 'Gemini (Antigravity)', claude: 'Claude Code', local: 'IA locale (ce PC, sans quota)' };

function participantFormHtml(ctx, slot) {
  const { state } = ctx;
  const p = participantDraft(ctx, slot);
  // Conserver le destinataire affiché, même si les outils changent entre deux rafraîchissements.
  ctx.ui.threadDraft[slot + 'Agent'] = p.agent;
  const agentOpt = (agent) => nodeHasAgent(p.node, agent)
    ? `<option value="${agent}" ${p.agent === agent ? 'selected' : ''}>${THREAD_AGENT_LABELS[agent]}</option>`
    : `<option value="${agent}" ${p.agent === agent ? 'selected' : ''} disabled title="${escapeHtml(agentMissingMessage(p.node, agent))}">${THREAD_AGENT_LABELS[agent]} — absent de cette machine</option>`;
  // Fils : Claude seulement sur ce PC, Gemini sur ce PC ou un PC Windows distant.
  const usable = (n) => n.type !== 'ssh' || n.remoteOs !== 'linux';
  const driveOpt = `<option value="${GDRIVE}" ${p.agent === GDRIVE ? 'selected' : ''}>Gemini dans Google Drive (quota de l’appli)</option>`;
  if (p.agent === GDRIVE) {
    return `
    <div class="card" style="padding:0.8rem;display:grid;gap:0.5rem">
      <strong>IA ${slot.toUpperCase()}</strong>
      <div class="field">
        <label for="thread-${slot}-agent">IA</label>
        <select id="thread-${slot}-agent">${agentOpt('agy')}${agentOpt('claude')}${agentOpt('local')}${driveOpt}</select>
      </div>
      <input type="hidden" id="thread-${slot}-node" value="${escapeHtml(p.nodeId)}">
      <input type="hidden" id="thread-${slot}-model" value=""><input type="hidden" id="thread-${slot}-effort" value="">
      <span class="muted" style="font-size:0.74rem">C’est toi qui lances Gemini, dans le panneau Gemini de drive.google.com : à chaque tour, NEXUS écrit la tâche dans <code>boite.md</code> du dossier du fil, tu tapes « ${escapeHtml(GDRIVE_PHRASE)} », et NEXUS récupère sa réponse tout seul. Modèle et effort : ceux de l’appli Gemini.</span>
    </div>`;
  }
  return `
    <div class="card" style="padding:0.8rem;display:grid;gap:0.5rem">
      <strong>IA ${slot.toUpperCase()}</strong>
      <div class="form-row">
        <div class="field">
          <label for="thread-${slot}-node">Machine</label>
          <select id="thread-${slot}-node">${p.node ? '' : '<option selected disabled value="">Machine indisponible · Choisis-en une autre</option>'}${state.nodes.filter(usable).map((n) => `<option value="${escapeHtml(n.id)}" ${n.id === p.nodeId ? 'selected' : ''}>${escapeHtml(n.name)}</option>`).join('')}</select>
        </div>
        <div class="field">
          <label for="thread-${slot}-agent">IA</label>
          <select id="thread-${slot}-agent">${agentOpt('agy')}${agentOpt('claude')}${agentOpt('local')}${driveOpt}</select>
        </div>
      </div>
      <div class="form-row">
        <div class="field">
          <label for="thread-${slot}-model">Modèle</label>
          <select id="thread-${slot}-model">${modelOptionsHtml(p.agent, p.model)}</select>
        </div>
        <div class="field">
          <label for="thread-${slot}-effort">Effort</label>
          <select id="thread-${slot}-effort">${effortOptionsHtml(p.agent, p.model, p.effort)}</select>
        </div>
      </div>
    </div>`;
}

function newThreadHtml(ctx) {
  const { ui, state } = ctx;
  const d = ui.threadDraft;
  const hasPortable = state.nodes.some((n) => n.id === PORTABLE_PRESET.a.nodeId);
  return `
    <div class="card" style="display:grid;gap:0.85rem">
      <div class="flex-gap ux-thread-nav">
        <button type="button" class="btn btn-ghost btn-sm mobile-only" id="thread-back" aria-label="Retour à la liste des échanges">← Échanges</button>
        <button type="button" class="btn btn-ghost btn-sm mobile-only" id="thread-to-simple">Nouvelle demande</button>
      </div>
      <div class="card-header" style="margin-bottom:0">
        <h2 class="card-title"><span class="icon-slot" data-icon="messages"></span> Échange à deux IA / Gemini Drive</h2>
        ${hasPortable ? '<button class="btn btn-ghost btn-sm" type="button" id="thread-preset">Gemini (portable) ↔ Claude (ce PC)</button>' : ''}
      </div>
      ${targetChanged(d,state.projects) ? `<div role="alert" class="ux-warning">Le projet est absent ou son dossier a changé. Vérifie la destination avant de continuer.
        ${state.projects.some(p=>p.id === d.projectId) ? `<button type="button" class="btn btn-ghost" id="thread-rebind">Utiliser le nouveau dossier · ${escapeHtml(state.projects.find(p=>p.id === d.projectId).path)}</button>` : ''}</div>` : ''}
      <div class="form-row">
        <div class="field">
          <label for="thread-project">Projet (facultatif)</label>
          <select id="thread-project">${d.projectId && !state.projects.some(p=>p.id===d.projectId) ? '<option selected disabled>Projet introuvable</option>' : ''}<option value="">Aucun projet</option>${projectOptionsHtml(state.projects, state.nodes, d.projectId || '')}</select>
          <span class="muted ux-thread-info">Chaque projet retrouve son propre brouillon. Son dossier de travail reste fixe pendant l’échange.</span>
          <label class="flex-gap ${d.projectId ? '' : 'hidden'}" id="thread-project-context-row" style="font-size:0.78rem;cursor:pointer" title="NEXUS écrit au premier tour de chaque IA l’état du projet, ses consignes permanentes et les fichiers à lire (voir la fiche du projet).">
            <input type="checkbox" id="thread-project-context" ${d.noProjectContext ? '' : 'checked'}> Donner aux IA le contexte du projet (état, consignes, fichiers à lire)
          </label>
        </div>
        <div class="field">
          <label for="thread-timeout">Délai max par tour</label>
          <select id="thread-timeout">${timeoutOptionsHtml(d.timeoutSec)}</select>
          <span class="muted ux-thread-info">La réponse s’arrête à cette limite. Tu peux reprendre là où elle s’est arrêtée.</span>
        </div>
      </div>
      <div class="field">
        <label for="thread-title">Titre (facultatif)</label>
        <input type="text" id="thread-title" value="${escapeHtml(d.title || '')}" placeholder="Ex. Révision chapitre 4 GRCF">
      </div>
      <div class="grid-2">${participantFormHtml(ctx, 'a')}${participantFormHtml(ctx, 'b')}</div>
      ${['a', 'b'].some((s) => participantDraft(ctx, s).agent === GDRIVE) ? driveFolderFieldHtml(ui) : ''}
      <div class="field">
        <label for="thread-text">Premier message</label>
        <textarea id="thread-text" style="min-height:110px" placeholder="Ta demande. Elle part à l’IA choisie ci-dessous ; l’autre la verra quand tu lui passeras la balle (ou pendant l’échange automatique).">${escapeHtml(d.text || '')}</textarea>
      </div>
      ${contextBlockHtml('thread', d.pieces)}
      <div class="form-row">
        <div class="field">
          <label for="thread-target">Envoyer d’abord à</label>
          <select id="thread-target"><option value="a" ${d.target !== 'b' ? 'selected' : ''}>IA A</option><option value="b" ${d.target === 'b' ? 'selected' : ''}>IA B</option></select>
        </div>
        <div class="field">
          <label for="thread-auto">Échange automatique</label>
          <select id="thread-auto">${autoOptionsHtml(d.autoTurns ?? 0)}</select>
        </div>
      </div>
      <div class="ux-parts" id="thread-parts" role="status"></div>
      <div class="flex-gap"><button class="btn btn-primary" type="button" id="thread-start"><span class="icon-slot" data-icon="play"></span> Démarrer le fil</button></div>
    </div>`;
}

function driveFolderFieldHtml(ui) {
  const g = ui.gdrive || { available: false, folders: [] };
  const d = ui.threadDraft;
  return `
      <div class="field">
        <label for="thread-drive-folder">Dossier du projet dans Mon Drive › NEXUS (Gemini Drive)</label>
        <input type="text" id="thread-drive-folder" list="thread-drive-folders" value="${escapeHtml(d.driveFolder || '')}" placeholder="Ex. mon-projet">
        <datalist id="thread-drive-folders">${(g.folders || []).map((f) => `<option value="${escapeHtml(f)}">`).join('')}</datalist>
        <span class="muted" style="font-size:0.72rem">${g.available
          ? 'Créé s’il n’existe pas. Le contexte et les fichiers joints y sont copiés (sous-dossier « contexte ») : une nouvelle conversation Gemini peut toujours reprendre le fil.'
          : '<span style="color:var(--amber)">⚠ Google Drive pour ordinateur introuvable (lecteur G:) : lance l’appli Google Drive.</span>'}</span>
      </div>`;
}

function autoOptionsHtml(selected) {
  const opts = [[0, 'Non : je passe la balle moi-même'], [2, 'Oui, 2 tours au plus'], [4, 'Oui, 4 tours au plus'], [6, 'Oui, 6 tours au plus']];
  return opts.map(([v, l]) => `<option value="${v}" ${Number(selected) === v ? 'selected' : ''}>${l}</option>`).join('');
}

function bindNewThread(container, ctx) {
  const { ui, notify } = ctx;
  const d = ui.threadDraft;
  const active = () => ui.threadId === 'new' && ui.threadDraft === d && ctx.activeView() === 'threads';
  const refresh = () => {
    if (!active()) return;
    const button = container.querySelector('#thread-start');
    if (!button) return;
    const project = ctx.state.projects.find(p=>p.id===d.projectId);
    const participants = ['a','b'].map(slot => participantDraft(ctx,slot));
    const label = p => p.agent === GDRIVE ? 'Gemini Drive' :
      THREAD_AGENT_LABELS[p.agent] + ' sur ' + (p.node?.name || 'machine indisponible');
    const first = d.target === 'b' ? 1 : 0;
    const drive = participants.some(p=>p.agent === GDRIVE);
    container.querySelector('#thread-parts').textContent = [
      project?.name || (d.projectId ? 'Projet introuvable' : 'Aucun projet'),
      'Premier destinataire · ' + label(participants[first]),
      participants[first].agent !== GDRIVE && (d.timeoutSec ? formatTimeoutChoice(d.timeoutSec) + ' au plus par tour' : 'Délai automatique'),
      'Autre IA · ' + label(participants[1-first]),
      d.autoTurns ? 'Échange automatique, ' + d.autoTurns + ' tours au plus' : 'Relais manuel',
      describeParts(d),
      drive && ('Le contexte et les fichiers seront copiés dans Google Drive' + (d.driveFolder ? ' · ' + d.driveFolder : '')),
    ].filter(Boolean).join(' · ');
    button.disabled = Boolean(d.busy || readingFiles(d.pieces) || targetChanged(d,ctx.state.projects) ||
      participants.some(p=>p.agent !== GDRIVE && !p.node));
  };
  const rerender = () => {
    const focus = document.activeElement?.id;
    const main = container.querySelector('#thread-main');
    main.innerHTML = newThreadHtml(ctx);
    hydrateIcons(main);
    bindNewThread(container,ctx);
    if (focus && main.contains(document.getElementById(focus))) document.getElementById(focus).focus({preventScroll:true});
  };
  const saveFields = () => {
    d.title = container.querySelector('#thread-title').value;
    d.text = container.querySelector('#thread-text').value;
    touchDraft(d);
    d.noProjectContext = !container.querySelector('#thread-project-context').checked;
    d.timeoutSec = Number(container.querySelector('#thread-timeout').value) || 0;
    d.target = container.querySelector('#thread-target').value;
    d.autoTurns = Number(container.querySelector('#thread-auto').value) || 0;
    const folder = container.querySelector('#thread-drive-folder');
    if (folder) d.driveFolder = folder.value;
    for (const slot of ['a', 'b']) {
      d[`${slot}Model`] = container.querySelector(`#thread-${slot}-model`).value;
      d[`${slot}Effort`] = container.querySelector(`#thread-${slot}-effort`).value;
    }
  };
  refresh();
  container.querySelector('#thread-back')?.addEventListener('click', () => { ui.threadId = ''; renderThreads(container, ctx); });
  container.querySelector('#thread-to-simple')?.addEventListener('click', () => fromAdvanced(ctx));
  container.querySelector('#thread-rebind')?.addEventListener('click',()=>{
    d.destination = projectTarget(ctx.state.projects.find(p=>p.id===d.projectId));
    rerender();
  });
  bindContextBlock(container, 'thread', d.pieces, notify, () => { touchDraft(d); refresh(); });
  ['#thread-title', '#thread-text', '#thread-project-context', '#thread-timeout', '#thread-target', '#thread-auto', '#thread-drive-folder'].forEach((sel) => {
    const field = container.querySelector(sel);
    field?.addEventListener(field.matches('textarea,input[type=text]') ? 'input' : 'change', () => { saveFields(); refresh(); });
  });
  container.querySelector('#thread-project').addEventListener('change', (e) => {
    useDraft(ui,formDraft(ctx,e.target.value,true),true);
    rerender();
  });
  container.querySelector('#thread-preset')?.addEventListener('click', () => {
    saveFields();
    for (const slot of ['a', 'b']) {
      d[`${slot}Node`] = PORTABLE_PRESET[slot].nodeId;
      d[`${slot}Agent`] = PORTABLE_PRESET[slot].agent;
      d[`${slot}Model`] = '';
    }
    d.aEffort = 'medium';
    d.bEffort = 'high';
    rerender();
  });
  for (const slot of ['a', 'b']) {
    container.querySelector(`#thread-${slot}-node`).addEventListener('change', (e) => { saveFields(); d[`${slot}Node`] = e.target.value; rerender(); });
    container.querySelector(`#thread-${slot}-agent`).addEventListener('change', (e) => { saveFields(); d[`${slot}Agent`] = e.target.value; d[`${slot}Model`] = ''; rerender(); });
    container.querySelector(`#thread-${slot}-model`).addEventListener('change', (e) => {
      const p = participantDraft(ctx, slot);
      const effortSel = container.querySelector(`#thread-${slot}-effort`);
      effortSel.innerHTML = effortOptionsHtml(p.agent, e.target.value, effortSel.value);
      saveFields();
    });
  }
  for (const slot of ['a','b']) container.querySelector(`#thread-${slot}-effort`)?.addEventListener('change', saveFields);
  container.querySelector('#thread-start').addEventListener('click', async (e) => {
    if (!active() || d.busy || readingFiles(d.pieces) || targetChanged(d,ctx.state.projects)) return;
    saveFields();
    if (!d.text.trim()) return notify('Écris le premier message du fil.', 'err');
    const a = participantDraft(ctx, 'a');
    const b = participantDraft(ctx, 'b');
    for (const p of [a,b]) {
      if (p.agent !== GDRIVE && !p.node) return notify('Choisis une machine disponible pour cette IA.', 'err');
      if (p.agent !== GDRIVE && !nodeHasAgent(p.node,p.agent)) return notify(agentMissingMessage(p.node,p.agent),'err');
    }
    if (!ctx.quotaGate(e.currentTarget, (d.target === 'b' ? b : a).agent === 'agy')) return;
    const revision = d.revision;
    d.busy = true;
    refresh();
    try {
      const res = await api.createThread({
        title: d.title,
        text: d.text,
        target: d.target,
        autoTurns: d.autoTurns,
        projectId: d.projectId,
        expectedProject: d.destination,
        noProjectContext: Boolean(d.projectId && d.noProjectContext),
        timeoutSec: d.timeoutSec,
        driveFolder: d.driveFolder || '',
        participants: {
          a: { agent: a.agent, nodeId: a.nodeId, model: a.model, effort: d.aEffort || a.effort },
          b: { agent: b.agent, nodeId: b.nodeId, model: b.model, effort: d.bEffort || b.effort },
        },
        ...contextPayload(d.pieces),
      });
      const here = active();
      const cleared = discardSent(ui,d,revision,true);
      ui.gdrive = null;
      notify(res.thread.drive ? 'Fil démarré. Lance Gemini dans Google Drive pour poursuivre.' : 'Fil démarré.', 'ok');
      if (here && cleared) {
        ui.threadId = res.thread.id;
        ui.threadScrollEnd = true;
        if (res.thread.drive) navigator.clipboard?.writeText(GDRIVE_PHRASE).catch(() => {});
        renderThreads(container, ctx);
      }
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      d.busy = false;
      refresh();
    }
  });
}

/* ---------- Fil ouvert ---------- */

/** IA qui peut rédiger le brouillon du journal : la dernière qui a parlé, sinon l'autre ; ni pilote ni Gemini Drive. */
function logSlotOf(thread) {
  const usable = (s) => thread.participants[s] && !['pilot', GDRIVE].includes(thread.participants[s].agent);
  const last = lastAiAuthor(thread);
  return [last, 'a', 'b'].filter(Boolean).find(usable) || '';
}

function logPanelHtml(thread, project, log, logSlot) {
  const effort = log.effort || 'medium';
  return `
      <div class="card" id="thread-log-panel" style="padding:0.8rem;display:grid;gap:0.55rem;border-left:3px solid var(--violet)">
        <strong>Consigner dans le journal de « ${escapeHtml(project.name)} »</strong>
        <span class="muted" style="font-size:0.78rem">Écris l’entrée toi-même, ou demande un brouillon à une IA du fil : c’est une demande à part, qui compte dans son quota et ne s’ajoute pas à la conversation. Rien n’est enregistré avant ton clic.</span>
        <textarea id="thread-log-text" style="min-height:130px" aria-label="Entrée du journal" placeholder="${escapeHtml(JOURNAL_PLACEHOLDER)}" ${log.busy ? 'disabled' : ''}>${escapeHtml(log.text || '')}</textarea>
        <div class="flex-gap" style="flex-wrap:wrap">
          <button class="btn btn-primary btn-sm" type="button" id="thread-log-save" ${log.busy ? 'disabled' : ''}>Enregistrer dans le journal</button>
          ${logSlot ? `
          <button class="btn btn-ghost btn-sm" type="button" id="thread-log-draft" ${log.busy ? 'disabled' : ''}>${log.busy ? `${escapeHtml(pLabel(thread.participants[logSlot]))} rédige le brouillon…` : `Demander un brouillon à ${escapeHtml(pLabel(thread.participants[logSlot]))}`}</button>
          <select id="thread-log-effort" aria-label="Effort pour le brouillon" style="width:auto" ${log.busy ? 'disabled' : ''}>
            ${EFFORT_ORDER.map((e) => `<option value="${e}" ${effort === e ? 'selected' : ''}>${escapeHtml(EFFORT_LABELS[e] || e)}</option>`).join('')}
          </select>` : '<span class="muted" style="font-size:0.76rem">Pas de brouillon possible : aucune IA de ce fil ne peut le rédiger.</span>'}
          <button class="btn btn-ghost btn-sm" type="button" id="thread-log-close">Fermer</button>
        </div>
        <div class="cmd-preview" id="thread-log-check" hidden style="white-space:pre-wrap"></div>
      </div>`;
}

function lastAiAuthor(thread) {
  return [...thread.messages].reverse().find((m) => m.author === 'a' || m.author === 'b')?.author || '';
}

/** Modification de fichiers possible pour cette IA ? (même règle que le serveur) */
function editInfo(ctx, thread, slot) {
  const { state } = ctx;
  const p = thread.participants[slot];
  if (p.agent === GDRIVE) return { allowed: false, reason: 'Gemini Drive travaille dans Google Drive, pas sur ce PC.' };
  const project = state.projects.find((x) => x.id === thread.projectId);
  if (project?.editPolicy === 'none') return { allowed: false, reason: `Projet « ${project.name} » réglé « édition : aucune ».` };
  const node = state.nodes.find((n) => n.id === p.nodeId);
  const dir = p.cwd || (node?.type === 'ssh' ? node.defaultCwd : '');
  if (!dir) return { allowed: false, reason: 'Aucun dossier connu : choisis un projet sur sa machine à la création du fil.' };
  const mismatch = threadWriteMismatch(thread.projectId, p, project);
  if (mismatch) return { allowed: false, reason: mismatch };
  return { allowed: true, dir, snapshotProject: project && p.cwd && projectNodeId(project) === 'local' ? project : null };
}

/** « Demander mon accord » (piste 1) : Claude de ce PC seulement, hors projet réglé « aucune modification ». */
function askInfo(ctx, thread, slot) {
  const p = thread.participants[slot];
  const project = ctx.state.projects.find((x) => x.id === thread.projectId);
  const node = ctx.state.nodes.find((n) => n.id === p.nodeId);
  if (p.agent !== 'claude' || node?.type === 'ssh') return { allowed: false, reason: 'seulement avec Claude sur ce PC (pour Gemini, passe par Claude).' };
  if (project?.editPolicy === 'none') return { allowed: false, reason: `projet « ${project.name} » réglé « édition : aucune ».` };
  const mismatch = threadWriteMismatch(thread.projectId, p, project);
  if (mismatch) return { allowed: false, reason: mismatch };
  return { allowed: true };
}

function messageHtml(ctx, thread, m) {
  const two = Boolean(thread.participants.b);
  const fs = foldState(ctx, thread, m);
  const body = `<div class="msg-body ${fs.folded ? 'folded' : ''}"><div class="md-body">${renderMarkdown(m.text)}</div></div>${messageFootHtml(thread, m, fs)}`;
  if (m.author === 'user') {
    const to = two && m.target && thread.participants[m.target] ? ` → ${escapeHtml(pLabel(thread.participants[m.target]))}` : '';
    return `<div class="card thread-msg" data-msg-id="${escapeHtml(m.id)}" style="padding:0.75rem;border-left:3px solid var(--cyan)">
      <div class="flex-between" style="margin-bottom:0.35rem"><strong>Toi${to}</strong><span class="muted" style="font-size:0.72rem">${escapeHtml(timeAgo(m.at))}</span></div>
      ${body}</div>`;
  }
  const p = thread.participants[m.author];
  const [statusLabel, statusClass] = statusInfo(m);
  const badges = [
    m.mode === 'accept-edits' ? '<span class="badge badge-amber">modifications autorisées</span>' : '',
    m.mode === 'ask' ? '<span class="badge badge-amber">actions avec ton accord</span>' : '',
    m.mode === 'drive' ? '<span class="badge badge-violet">via Google Drive</span>' : '',
    m.partial ? '<span class="badge badge-amber" title="La réponse a été coupée (délai ou quota). Le début est gardé.">réponse coupée</span>'
      : m.status && m.status !== 'success' ? `<span class="badge ${statusClass}">${escapeHtml(statusLabel)}</span>` : '',
    m.signal ? `<span class="badge badge-violet">${escapeHtml(SIGNAL_LABELS[m.signal] || m.signal)}</span>` : '',
  ].join(' ');
  // Version 1.10.0 (D7) : réflexion de Gemini (Antigravity sur ce PC), repliée, lue seulement à l'ouverture.
  const pNode = ctx.state.nodes.find((n) => n.id === p?.nodeId);
  const thinking = p?.agent === 'agy' && pNode?.type !== 'ssh' && (m.status === 'success' || m.partial)
    ? `<details class="thread-thinking" data-thinking="${escapeHtml(m.id)}" ${THINKING_OPEN.has(`${thread.id}/${m.id}`) ? 'open' : ''} style="margin-top:0.45rem;font-size:0.8rem"><summary class="muted" style="cursor:pointer">Voir la réflexion de Gemini</summary><div class="thinking-body muted" style="margin-top:0.35rem">Lecture…</div></details>`
    : '';
  return `<div class="card thread-msg" data-msg-id="${escapeHtml(m.id)}" style="padding:0.75rem;border-left:3px solid ${m.author === 'a' ? 'var(--cyan)' : 'var(--amber)'};background:var(--surface-sub)">
    <div class="flex-between" style="margin-bottom:0.35rem">
      <strong>${escapeHtml(pLabel(p))}${two ? ` <span class="muted" style="font-weight:400">(${m.author.toUpperCase()})</span>` : ''}</strong>
      <span class="flex-gap">${badges}<span class="muted" style="font-size:0.72rem">${m.durationMs ? `${formatDuration(m.durationMs)} · ` : ''}${fs.long ? `${pagesOf(m.text)} pages · ` : ''}${escapeHtml(timeAgo(m.at))}</span>
        <button class="btn btn-ghost btn-sm" type="button" data-copy-msg="${escapeHtml(m.id)}" title="Copier avec la mise en forme"><span class="icon-slot" data-icon="copy"></span></button></span>
    </div>
    ${body}<div class="msg-foot" data-livrables-msg="${escapeHtml(m.id)}" hidden></div>${thinking}</div>`;
}

/** Replis « réflexion » ouverts : restent ouverts quand la page se redessine. */
const THINKING_OPEN = new Set();
const THINKING_CACHE = new Map();

/** Réflexion de Gemini (1.10.0) : chargée à l'ouverture du repli, gardée pour la suite de la visite. */
function bindThinking(container, thread) {
  const cache = THINKING_CACHE;
  const fill = (el, data) => {
    const target = el.querySelector('.thinking-body');
    if (!data.available) { target.textContent = data.reason || 'Pas de réflexion pour cette réponse.'; return; }
    target.innerHTML = `<p class="muted" style="margin:0 0 0.35rem">Ce que Gemini s’est dit pendant ce tour (${data.steps.length} étape${data.steps.length > 1 ? 's' : ''}), lu dans le journal d’Antigravity sur ce PC. En anglais le plus souvent.</p>`
      + data.steps.map((s) => `<div style="border-left:2px solid var(--line);padding-left:0.55rem;margin-bottom:0.5rem"><div style="font-size:0.72rem">${escapeHtml(new Date(s.at).toLocaleTimeString('fr-FR'))}${s.tools.length ? ` · puis : ${escapeHtml(s.tools.join(', '))}` : ''}${s.cut ? ' · coupée' : ''}</div><div class="md-body">${renderMarkdown(s.text)}</div></div>`).join('');
  };
  container.querySelectorAll('[data-thinking]').forEach((el) => {
    const key = `${thread.id}/${el.getAttribute('data-thinking')}`;
    if (cache.has(key) && el.open) fill(el, cache.get(key));
    el.addEventListener('toggle', async () => {
      if (!el.open) { THINKING_OPEN.delete(key); return; }
      THINKING_OPEN.add(key);
      if (cache.has(key)) return fill(el, cache.get(key));
      try {
        const data = await api.threadReflexion(thread.id, el.getAttribute('data-thinking'));
        cache.set(key, data);
        fill(el, data);
      } catch (err) {
        el.querySelector('.thinking-body').textContent = `Réflexion illisible : ${err.message}`;
      }
    });
  });
}

/** Tour de Gemini Drive : ce que l'utilisateur doit faire, et une sortie de secours. */
function driveWaitHtml(thread) {
  const dr = thread.drive;
  return `<div class="card" style="padding:0.85rem;border-left:3px dashed var(--violet);display:grid;gap:0.55rem">
    <strong>À toi : lance Gemini dans Google Drive</strong>
    <ol style="margin:0;padding-left:1.2rem;display:grid;gap:0.25rem;font-size:0.85rem">
      <li>Ouvre <a href="https://drive.google.com/drive/my-drive" target="_blank" rel="noopener">Google Drive</a> › <strong>NEXUS › ${escapeHtml(dr.folder)}</strong>, puis le panneau Gemini (étoile en haut à droite).</li>
      <li>Tape (ou colle) : <code>${escapeHtml(GDRIVE_PHRASE)}</code>
        <button class="btn btn-ghost btn-sm" type="button" id="thread-drive-copy"><span class="icon-slot" data-icon="copy"></span> Copier la phrase</button></li>
      <li>C’est tout : NEXUS attend le Doc <code>${escapeHtml(dr.answerName)}</code> et le récupère seul (1 à 2 min après que Gemini l’a créé).</li>
    </ol>
    <span class="muted" style="font-size:0.74rem">Tâche ${escapeHtml(dr.tag)} · écrite ${escapeHtml(timeAgo(dr.startedAt))} · nouvelle conversation Gemini possible à tout moment (le dossier contient tout).</span>
    <details>
      <summary class="muted" style="cursor:pointer;font-size:0.8rem">Gemini s’est trompé de fichier ? Coller sa réponse à la main</summary>
      <div style="display:grid;gap:0.4rem;margin-top:0.4rem">
        <textarea id="thread-drive-paste" style="min-height:90px" placeholder="Colle ici la réponse de Gemini"></textarea>
        <div><button class="btn btn-primary btn-sm" type="button" id="thread-drive-submit">Utiliser cette réponse</button></div>
      </div>
    </details>
  </div>`;
}

function threadHtml(ctx, thread) {
  const { ui } = ctx;
  const running = thread.status === 'running';
  const last = lastAiAuthor(thread);
  // Fil piloté par Claude Code (terminal) : on n'écrit qu'à l'autre IA (le pilote répond dans le terminal).
  // Une seule IA (cas ordinaire depuis la vague 3 de l'audit) ou deux.
  const two = Boolean(thread.participants.b);
  const slots = two ? ['a', 'b'] : ['a'];
  const pilotSlot = slots.find((s) => thread.participants[s].agent === 'pilot') || '';
  const target = !two ? 'a' : pilotSlot ? (pilotSlot === 'a' ? 'b' : 'a')
    : ui.threadTarget && ui.threadTargetFor === thread.id ? ui.threadTarget : (last === 'a' ? 'b' : 'a');
  const remoteAttach = thread.attachments && slots.some((s) => thread.participants[s].nodeId !== 'local' && thread.participants[s].agent === 'agy');
  // Effort du prochain tour, toujours visible à côté d'« Envoyer ».
  const tp = thread.participants[target];
  const tModel = ['agy', 'claude', 'local'].includes(tp.agent) ? (findModel(tp.agent, tp.model) || findModel(tp.agent, '')) : null;
  const effortNow = tModel && !tModel.noEffort ? clampEffort(tModel, tp.effort || 'medium') : '';
  const effortHtml = effortNow ? `<select id="thread-effort" aria-label="Effort pour ce tour" style="width:auto" title="Effort de ce tour, gardé pour les suivants">
      ${tModel.efforts.map((e) => `<option value="${e}" ${e === effortNow ? 'selected' : ''}>${effortText(tp.agent, e)}</option>`).join('')}</select>` : '';
  // « Demander l'avis d'une autre IA », « Faire relire » : seulement tant qu'il n'y a qu'une IA, après sa première réponse.
  const canSecond = !two && !running && thread.messages.some((m) => m.author === 'a');
  const second = ui.threadSecond?.threadId === thread.id ? ui.threadSecond : null;
  const old = Date.now() - new Date(thread.createdAt).getTime() > 23 * 3600 * 1000;
  const canContinue = !running && thread.auto?.used > 0 && last && thread.status === 'waiting_human' && !thread.partial;
  // Réponse coupée (délai, quota) : l'IA concernée peut reprendre où elle s'est arrêtée.
  const cutSlot = !running && thread.partial?.slot && thread.participants[thread.partial.slot] ? thread.partial.slot : '';
  const ed = editInfo(ctx, thread, target);
  const ak = askInfo(ctx, thread, target);
  const project = ctx.state.projects.find((x) => x.id === thread.projectId) || null;
  const log = ui.threadLog?.threadId === thread.id ? ui.threadLog : null;
  const logSlot = logSlotOf(thread);
  const find = ui.threadFind?.threadId === thread.id ? ui.threadFind.q : '';
  return `
    <div class="card" style="display:grid;gap:0.75rem">
      <div class="card-header" style="margin-bottom:0">
        <div>
          <h2 class="card-title"><button class="btn btn-ghost btn-sm mobile-only" type="button" id="thread-back" aria-label="Retour à la liste des conversations">← Conversations</button>${escapeHtml(thread.title)}</h2>
          <p class="muted" style="margin:0.2rem 0 0;font-size:0.8rem">${two
            ? `A : ${escapeHtml(pLabel(thread.participants.a))} · B : ${escapeHtml(pLabel(thread.participants.b))}`
            : `Avec ${escapeHtml(pLabel(thread.participants.a))}${effortNow ? ` · effort ${EFFORT_SHORT[effortNow].toLowerCase()}` : ''}`}${project ? ` · ${escapeHtml(project.name)}` : ''}${thread.attachments ? ` · ${thread.attachments.files.length} fichier(s) joint(s)` : ''}</p>
        </div>
        <div class="flex-gap">${ui.threadQueued?.id === thread.id && running ? `<span class="badge badge-muted" id="thread-queued" title="Deux Gemini à la fois au plus, dont un seul long : la demande partira seule. Voir la page « File et quota ».">attend son tour${ui.threadQueued.ahead ? ` (${ui.threadQueued.ahead} devant)` : ''}</span>` : statusBadge(thread.status)}
          ${thread.loggedAt ? `<span class="badge badge-ok" title="Consigné dans le journal du projet le ${escapeHtml(new Date(thread.loggedAt).toLocaleString('fr-FR'))}">consigné</span>` : ''}
          ${project && !running ? `<button class="btn btn-ghost btn-sm" type="button" id="thread-log" title="Ajouter au journal du projet « ${escapeHtml(project.name)} » ce qui a été fait, trouvé, ce qui reste et les pièges"><span class="icon-slot" data-icon="book"></span> Consigner</button>` : ''}
          ${running ? '<button class="btn btn-danger btn-sm" type="button" id="thread-stop"><span class="icon-slot" data-icon="stop"></span> Arrêter</button>' : ''}
          ${thread.auto?.active && !running ? '<button class="btn btn-danger btn-sm" type="button" id="thread-stop">Arrêter l’échange</button>' : ''}
          ${!running ? `<button class="btn btn-ghost btn-sm" type="button" id="thread-archive" title="${thread.archivedAt ? 'Remettre cette conversation dans la liste' : 'Ranger cette conversation : elle quitte la liste et l’accueil, rien n’est effacé'}">${thread.archivedAt ? 'Désarchiver' : 'Archiver'}</button>` : ''}
          ${!running ? '<button class="btn btn-ghost btn-sm" type="button" id="thread-delete" title="Supprimer ce fil"><span class="icon-slot" data-icon="trash"></span></button>' : ''}
        </div>
      </div>
      ${thread.lastNote ? `<div class="cmd-preview" style="color:var(--violet)">${escapeHtml(thread.lastNote)}</div>` : ''}
      ${thread.archivedAt ? '<div class="cmd-preview" id="thread-archived-note">Conversation archivée : elle n’apparaît plus dans la liste ni sur l’accueil. Un nouveau message la fait revenir.</div>' : ''}
      ${thread.messages.length >= 3 || find ? `<div class="thread-findbar">
        <input type="text" inputmode="search" id="thread-find" value="${escapeHtml(find)}" placeholder="Chercher dans cette conversation" aria-label="Chercher dans cette conversation">
        <span class="muted" id="thread-find-count" aria-live="polite"></span>
      </div>` : ''}
      ${log && project ? logPanelHtml(thread, project, log, logSlot) : ''}
      ${thread.auto?.active ? `<div class="muted" style="font-size:0.78rem">Échange automatique en cours (lecture seule) : ${thread.auto.used} tour(s) fait(s), ${thread.auto.remaining} au plus encore.</div>` : ''}
      ${remoteAttach && old ? '<div class="cmd-preview" style="color:var(--amber)">⚠ Fil de plus de 24 h : le portable a pu effacer ses fichiers joints. Si Gemini ne les trouve plus, recommence un fil avec les fichiers.</div>' : ''}
      <div style="display:grid;gap:0.6rem" id="thread-messages">
        ${thread.messages.map((m) => messageHtml(ctx, thread, m)).join('')}
        ${running && thread.drive ? driveWaitHtml(thread) : ''}
        ${running && !thread.drive ? `<div class="card" style="padding:0.75rem;border-left:3px dashed ${thread.currentTarget === 'a' ? 'var(--cyan)' : 'var(--amber)'}">
          <strong>${escapeHtml(pLabel(thread.participants[thread.currentTarget] || thread.participants.a))} répond…</strong>
          <div class="stream-box md-body" id="thread-live" style="max-height:360px;margin-top:0.4rem"><p class="muted">En attente de la réponse…</p></div></div>` : ''}
      </div>
      ${canSecond ? `
      <div class="card" id="thread-second" style="padding:0.7rem 0.8rem;display:grid;gap:0.55rem">
        <div class="flex-gap" style="flex-wrap:wrap">
          <span class="muted" style="font-size:0.8rem">Et maintenant ?</span>
          <button class="btn btn-ghost btn-sm" type="button" data-second="avis">Demander l’avis d’une autre IA</button>
          <button class="btn btn-ghost btn-sm" type="button" data-second="relire">Faire relire</button>
        </div>
        ${second ? secondPanelHtml(ctx, thread, second) : ''}
      </div>` : ''}
      ${running ? '' : `
      <div class="card thread-composer" id="thread-composer">
        <div class="field">
          <label for="thread-reply">${two ? 'Ton message (facultatif si tu passes juste la balle)' : `Ta réponse à ${escapeHtml(pLabel(thread.participants.a))}`}</label>
          <textarea id="thread-reply" placeholder="${two ? 'Réponds, précise, ou laisse vide : l’IA choisie recevra ce que l’autre a dit depuis son dernier tour.' : 'Écris la suite. Ctrl + Entrée pour envoyer.'}">${escapeHtml(ui.threadReplies.get(thread.id) || '')}</textarea>
        </div>
        <details id="thread-opts" ${ui.threadOptsOpen ? 'open' : ''}>
          <summary class="muted">Options de ce tour : temps laissé, droits de l’IA${two ? ', échange automatique' : ''}</summary>
          <div class="thread-opts-body">
            <div class="${two ? 'form-row' : ''}">
              <div class="field ${two ? '' : 'hidden'}">
                <label for="thread-auto-turns">Échange automatique</label>
                <select id="thread-auto-turns">${autoOptionsHtml(0)}</select>
              </div>
              <div class="field">
                <label for="thread-turn-timeout">Délai max par tour (gardé pour les tours suivants)</label>
                <select id="thread-turn-timeout">${timeoutOptionsHtml(threadTimeoutSelection(thread))}</select>
              </div>
            </div>
            <div style="display:grid;gap:0.35rem;border:1px dashed rgba(245,158,11,0.45);border-radius:8px;padding:0.55rem 0.7rem">
              ${ed.allowed ? `
              <label class="flex-gap" style="color:var(--amber);font-size:0.82rem;cursor:pointer"><input type="checkbox" id="thread-edit"> Autoriser cette IA à modifier des fichiers pendant ce tour seulement</label>
              <span class="muted hidden" id="thread-edit-info" style="font-size:0.74rem">Dossier : <code>${escapeHtml(ed.dir)}</code>. Un seul tour, jamais pendant un échange automatique ; le tour suivant repasse en lecture seule.
                ${ed.snapshotProject ? `<label class="flex-gap" style="margin-top:0.3rem"><input type="checkbox" id="thread-snapshot" checked> Faire d’abord un snapshot de « ${escapeHtml(ed.snapshotProject.name)} »</label>` : ''}</span>`
              : `<span class="muted" style="font-size:0.74rem">Modification de fichiers impossible pour cette IA : ${escapeHtml(ed.reason)}</span>`}
              ${ak.allowed ? `
              <label class="flex-gap" style="color:var(--amber);font-size:0.82rem;cursor:pointer" title="Claude pourra lancer des commandes, télécharger ou modifier des fichiers : chaque action t’est présentée d’abord (Autoriser une fois / Refuser). Sans réponse en 10 min : refusé."><input type="checkbox" id="thread-ask"> Claude peut agir (commandes, téléchargements, modifications) en me demandant mon accord à chaque fois, pendant ce tour</label>`
              : `<span class="muted" style="font-size:0.74rem">Commandes et téléchargements avec ton accord : ${escapeHtml(ak.reason)}</span>`}
            </div>
          </div>
        </details>
        <div class="flex-gap thread-send-row">
          <select id="thread-to" aria-label="Destinataire" style="width:auto" class="${two ? '' : 'hidden'}">
            ${pilotSlot === 'a' ? '' : `<option value="a" ${target === 'a' ? 'selected' : ''}>A : ${escapeHtml(pLabel(thread.participants.a))}</option>`}
            ${pilotSlot === 'b' || !two ? '' : `<option value="b" ${target === 'b' ? 'selected' : ''}>B : ${escapeHtml(pLabel(thread.participants.b))}</option>`}
          </select>
          ${effortHtml}
          ${cutSlot ? `<button class="btn btn-amber" type="button" id="thread-continue-cut" title="Cette IA reprend où elle s’est arrêtée, dans la même conversation. Si la conversation ne peut pas être reprise, NEXUS repart d’une conversation neuve avec la réponse coupée en fichier joint."><span class="icon-slot" data-icon="play"></span> Continuer la réponse de ${escapeHtml(pLabel(thread.participants[cutSlot]))}</button>` : ''}
          <button class="btn btn-primary" type="button" id="thread-send"><span class="icon-slot" data-icon="play"></span> Envoyer</button>
          ${canContinue ? `<button class="btn btn-ghost" type="button" id="thread-continue">Continuer l’échange (+2 tours, vers ${escapeHtml(pLabel(thread.participants[last === 'a' ? 'b' : 'a']))})</button>` : ''}
        </div>
      </div>`}
    </div>`;
}

/** Modèle proposé à la deuxième IA : Gemini 4 Neon ; pour Claude, son propre réglage. */
const SECOND_MODEL = { agy: 'gemini-4-neon', claude: '' };

/** Libellé de l'effort dans les menus : pour l'IA locale, l'effort règle la réflexion. */
function effortText(agent, e) {
  if (agent === 'local') return e === 'low' ? 'Sans réflexion' : 'Avec réflexion';
  return `Effort : ${EFFORT_SHORT[e].toLowerCase()}`;
}

function secondPanelHtml(ctx, thread, second) {
  const local = ctx.state.nodes.find((n) => n.id === 'local');
  const model = findModel(second.agent, SECOND_MODEL[second.agent] || '');
  const effort = clampEffort(model, second.effort || 'medium');
  const name = (agent) => (agent === 'claude' ? 'Claude' : agent === 'local' ? 'l’IA locale' : 'Gemini');
  return `
        <div id="thread-second-panel" style="display:grid;gap:0.5rem;border-top:1px solid var(--line);padding-top:0.55rem">
          <span class="muted" style="font-size:0.78rem">${second.kind === 'relire'
            ? 'Une deuxième IA relit la dernière réponse : erreurs, affirmations sans source, oublis.'
            : 'Une deuxième IA donne son propre avis sur ta demande, puis dit où elle est d’accord ou non.'}
            Elle reçoit toute la conversation (une réponse longue lui est remise en entier, en fichier joint) et travaille en lecture seule, sur ce PC.</span>
          <div class="flex-gap" style="flex-wrap:wrap">
            <select id="thread-second-agent" aria-label="Deuxième IA" style="width:auto">
              ${['agy', 'claude', 'local'].map((a) => `<option value="${a}" ${second.agent === a ? 'selected' : ''} ${nodeHasAgent(local, a) ? '' : 'disabled'}>${a === 'local' ? 'IA locale (sans quota, à vérifier)' : name(a)}${a === thread.participants.a.agent ? ' (une autre conversation, même IA)' : ''}</option>`).join('')}
            </select>
            <select id="thread-second-effort" aria-label="Effort de la deuxième IA" style="width:auto">
              ${model.efforts.map((e) => `<option value="${e}" ${e === effort ? 'selected' : ''}>${effortText(second.agent, e)}</option>`).join('')}
            </select>
          </div>
          <textarea id="thread-second-text" style="min-height:64px" aria-label="Consigne pour la deuxième IA" placeholder="Consigne (facultatif). Laisse vide pour la consigne habituelle : ${second.kind === 'relire' ? '« relis la dernière réponse, cherche les erreurs, les affirmations sans source et les oublis »' : '« donne ton propre avis, puis dis où tu es d’accord ou non »'}.">${escapeHtml(second.text || '')}</textarea>
          <div class="flex-gap">
            <button class="btn btn-primary btn-sm" type="button" id="thread-second-go">Envoyer à ${name(second.agent)}</button>
            <button class="btn btn-ghost btn-sm" type="button" id="thread-second-close">Fermer</button>
          </div>
        </div>`;
}

function bindThread(container, ctx, thread) {
  const { ui, notify } = ctx;
  const reload = () => renderThreads(container, ctx);
  bindReading(container, ctx, thread);
  bindThinking(container, thread);
  container.querySelector('#thread-opts')?.addEventListener('toggle', (e) => { ui.threadOptsOpen = e.target.open; });
  // Deuxième IA (« Demander l'avis d'une autre IA », « Faire relire »).
  container.querySelectorAll('[data-second]').forEach((btn) => btn.addEventListener('click', () => {
    const kind = btn.getAttribute('data-second');
    const local = ctx.state.nodes.find((n) => n.id === 'local');
    const other = thread.participants.a.agent === 'claude' ? 'agy' : 'claude';
    const agent = nodeHasAgent(local, other) ? other : thread.participants.a.agent === 'claude' ? 'claude' : 'agy';
    ui.threadSecond = ui.threadSecond?.threadId === thread.id && ui.threadSecond.kind === kind ? null : { threadId: thread.id, kind, agent, effort: 'medium', text: '' };
    reload();
  }));
  const second = ui.threadSecond?.threadId === thread.id ? ui.threadSecond : null;
  if (second) {
    container.querySelector('#thread-second-agent')?.addEventListener('change', (e) => { second.agent = e.target.value; reload(); });
    container.querySelector('#thread-second-effort')?.addEventListener('change', (e) => { second.effort = e.target.value; });
    container.querySelector('#thread-second-text')?.addEventListener('input', (e) => { second.text = e.target.value; });
    container.querySelector('#thread-second-close')?.addEventListener('click', () => { ui.threadSecond = null; reload(); });
    container.querySelector('#thread-second-go')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (!ctx.quotaGate(btn, second.agent === 'agy')) return;
      btn.disabled = true;
      try {
        await api.addThreadParticipant(thread.id, {
          kind: second.kind,
          text: second.text,
          participant: { agent: second.agent, nodeId: 'local', model: SECOND_MODEL[second.agent] || '', effort: container.querySelector('#thread-second-effort').value },
        });
        ui.threadSecond = null;
        ui.threadScrollEnd = true;
        reload();
      } catch (err) {
        notify(err.message, 'err');
        btn.disabled = false;
      }
    });
  }
  hydrateIcons(container);
  bindMarkdownCopyButtons(container, () => notify('Copié.', 'ok'));
  container.querySelectorAll('[data-copy-msg]').forEach((btn) => btn.addEventListener('click', async () => {
    const m = thread.messages.find((x) => x.id === btn.getAttribute('data-copy-msg'));
    if (m) notify(...copyRichMessage(await copyRich([{ markdown: m.text }])));
  }));
  container.querySelector('#thread-stop')?.addEventListener('click', async () => {
    await api.stopThread(thread.id).catch((err) => notify(err.message, 'err'));
    notify('Arrêt demandé.', 'info');
    reload();
  });
  // « Consigner » : entrée du journal du projet, écrite à la main ou à partir d'un brouillon demandé à une IA.
  const project = ctx.state.projects.find((x) => x.id === thread.projectId) || null;
  container.querySelector('#thread-log')?.addEventListener('click', () => {
    ui.threadLog = ui.threadLog?.threadId === thread.id ? null : { threadId: thread.id, text: '', effort: 'medium', busy: false, author: '' };
    reload();
  });
  const log = ui.threadLog?.threadId === thread.id ? ui.threadLog : null;
  if (log && project) {
    container.querySelector('#thread-log-text')?.addEventListener('input', (e) => { log.text = e.target.value; });
    container.querySelector('#thread-log-effort')?.addEventListener('change', (e) => { log.effort = e.target.value; });
    container.querySelector('#thread-log-close')?.addEventListener('click', () => { ui.threadLog = null; reload(); });
    container.querySelector('#thread-log-draft')?.addEventListener('click', async (e) => {
      const slot = logSlotOf(thread);
      if (!ctx.quotaGate(e.currentTarget, thread.participants[slot]?.agent === 'agy')) return;
      log.busy = true;
      reload();
      try {
        const res = await api.threadLogDraft(thread.id, { effort: log.effort });
        log.runId = res.run.id;
        // On attend la fin de cette demande à part (le fil, lui, ne bouge pas).
        let run = res.run;
        while (['running', 'queued'].includes(run.status)) {
          await new Promise((resolve) => setTimeout(resolve, 2000));
          if (ui.threadLog !== log) return; // panneau fermé entre-temps
          run = await api.getRun(res.run.id);
        }
        const draft = String(run.entries?.[0]?.stdout || '').trim();
        if (run.status === 'success' && draft) {
          log.text = log.text.trim() ? `${log.text.trim()}\n\n${draft}` : draft;
          log.author = res.label;
          notify('Brouillon prêt : relis-le et corrige-le avant d’enregistrer.', 'ok');
        } else {
          notify(`Pas de brouillon : ${statusInfo(run)[0]}. Tu peux écrire l’entrée toi-même.`, 'err');
        }
      } catch (err) {
        notify(err.message, 'err');
      }
      log.busy = false;
      ctx.refreshQuota?.();
      if (ui.threadLog === log) reload();
    });
    container.querySelector('#thread-log-save')?.addEventListener('click', async (e) => {
      const button = e.currentTarget;
      const text = container.querySelector('#thread-log-text').value.trim();
      if (!text) return notify('Écris d’abord l’entrée du journal (ou demande un brouillon).', 'err');
      button.disabled = true;
      try {
        const saved = await saveWithCheck({
          text, button, box: container.querySelector('#thread-log-check'), notify,
          save: (extra) => api.addProjectJournal(project.id, { text, author: log.author ? `${log.author}, relu par toi` : 'Toi', threadId: thread.id, ...extra }),
        });
        if (saved) {
          ui.threadLog = null;
          if (ui.projectFiches) delete ui.projectFiches[project.id];
          notify(`Consigné dans le journal de « ${project.name} ».`, 'ok');
          reload();
          return;
        }
      } catch (err) {
        notify(err.message, 'err');
      }
      button.disabled = false;
    });
  }

  container.querySelector('#thread-delete')?.addEventListener('click', async () => {
    const btn = container.querySelector('#thread-delete');
    if (btn.dataset.armed !== '1') {
      btn.dataset.armed = '1';
      btn.textContent = 'Confirmer la suppression';
      btn.classList.add('btn-danger');
      return;
    }
    await api.deleteThread(thread.id).catch((err) => notify(err.message, 'err'));
    ui.threadId = '';
    reload();
  });

  container.querySelector('#thread-drive-copy')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(GDRIVE_PHRASE);
      notify('Phrase copiée : colle-la dans le panneau Gemini de Google Drive.', 'ok');
    } catch {
      notify(`Copie impossible : tape « ${GDRIVE_PHRASE} ».`, 'err');
    }
  });
  container.querySelector('#thread-drive-submit')?.addEventListener('click', async (e) => {
    const text = container.querySelector('#thread-drive-paste').value;
    if (!text.trim()) return notify('Colle d’abord la réponse de Gemini.', 'err');
    e.currentTarget.disabled = true;
    try {
      await api.driveAnswer(thread.id, text);
      ui.threadScrollEnd = true;
      reload();
    } catch (err) {
      notify(err.message, 'err');
      e.currentTarget.disabled = false;
    }
  });

  const reply = container.querySelector('#thread-reply');
  reply?.addEventListener('input', () => { ui.threadReplies.set(thread.id, reply.value); });
  reply?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); container.querySelector('#thread-send')?.click(); }
  });
  container.querySelector('#thread-to')?.addEventListener('change', (e) => {
    ui.threadTarget = e.target.value;
    ui.threadTargetFor = thread.id;
    reload();
  });
  const editBox = container.querySelector('#thread-edit');
  editBox?.addEventListener('change', () => {
    container.querySelector('#thread-edit-info')?.classList.toggle('hidden', !editBox.checked);
    const send = container.querySelector('#thread-send');
    send.classList.toggle('btn-amber', editBox.checked);
    send.classList.toggle('btn-primary', !editBox.checked);
    send.lastChild.textContent = editBox.checked ? ' Envoyer et autoriser les modifications' : ' Envoyer';
    const autoSel = container.querySelector('#thread-auto-turns');
    if (!autoSel) return;
    if (editBox.checked) autoSel.value = '0';
    autoSel.disabled = editBox.checked || Boolean(askBox?.checked);
  });

  const askBox = container.querySelector('#thread-ask');
  askBox?.addEventListener('change', () => {
    const autoSel = container.querySelector('#thread-auto-turns');
    if (!autoSel) return;
    if (askBox.checked) autoSel.value = '0';
    autoSel.disabled = askBox.checked || Boolean(editBox?.checked);
  });

  const turnTimeout = () => Number(container.querySelector('#thread-turn-timeout')?.value) || 0;
  const usesAgy = (slot) => thread.participants[slot]?.agent === 'agy';
  const sendTurn = async (payload, btn) => {
    if (!ctx.quotaGate(btn, usesAgy(payload.target))) return;
    // Délai changé dans le menu : envoyé avec le tour (0 = automatique, rien à envoyer si rien n'a changé).
    const wanted = turnTimeout();
    const currentTimeout = threadTimeoutSelection(thread);
    if (wanted !== currentTimeout) payload.timeoutSec = wanted || -1;
    // Effort changé à la main à côté d'« Envoyer » : il part avec ce tour (pour l'IA à qui le menu se rapporte).
    const effortSel = container.querySelector('#thread-effort');
    const shown = container.querySelector('#thread-to')?.value || 'a';
    if (effortSel && !effortSel.disabled && !payload.continuePartial && payload.target === shown && effortSel.value !== [...effortSel.options].find((o) => o.defaultSelected)?.value) {
      payload.effort = effortSel.value;
    }
    if (btn) btn.disabled = true;
    try {
      const res = await api.threadTurn(thread.id, payload);
      if (res?.thread?.drive) navigator.clipboard?.writeText(GDRIVE_PHRASE).catch(() => {});
      ui.threadScrollEnd = true;
      if (payload.text === ui.threadReplies.get(thread.id)) ui.threadReplies.delete(thread.id);
      ui.threadTarget = '';
      reload();
    } catch (err) {
      notify(err.message, 'err');
      if (btn) btn.disabled = false;
    }
  };
  container.querySelector('#thread-send')?.addEventListener('click', async (e) => {
    const target = container.querySelector('#thread-to').value;
    const edit = Boolean(editBox?.checked);
    const ask = Boolean(askBox?.checked);
    if (edit && container.querySelector('#thread-snapshot')?.checked) {
      const ed = editInfo(ctx, thread, target);
      try {
        const snap = await api.createSnapshot(ed.snapshotProject.id, `Avant modification par le fil « ${thread.title} »`);
        notify(snap.incomplet ? `Snapshot fait, mais incomplet : ${snap.incomplet}.` : 'Snapshot fait.', snap.incomplet ? 'err' : 'ok');
      } catch (err) {
        return notify(`Snapshot impossible : ${err.message}`, 'err');
      }
    }
    sendTurn({
      target,
      text: reply.value,
      autoTurns: edit || ask || !thread.participants.b ? 0 : Number(container.querySelector('#thread-auto-turns').value) || 0,
      mode: edit ? 'accept-edits' : 'plan',
      confirmEdit: edit,
      askPermissions: ask,
    }, e.currentTarget);
  });
  container.querySelector('#thread-continue-cut')?.addEventListener('click', (e) => {
    sendTurn({ target: thread.partial.slot, continuePartial: true }, e.currentTarget);
  });
  container.querySelector('#thread-continue')?.addEventListener('click', (e) => {
    const last = lastAiAuthor(thread);
    sendTurn({ target: last === 'a' ? 'b' : 'a', text: reply?.value || '', autoTurns: 2 }, e.currentTarget);
  });

  // Tour en cours : réponse en direct + relecture du fil jusqu'à la fin (et pendant l'échange automatique).
  if (thread.status === 'running' || thread.auto?.active) {
    const live = container.querySelector('#thread-live');
    if (live && thread.currentRunId) {
      let buf = '';
      streamRunId = thread.currentRunId;
      unsubStream = subscribeRunStream(thread.currentRunId, {
        onChunk: (pkt) => {
          buf += pkt.text || '';
          live.innerHTML = renderMarkdown(buf);
          live.scrollTop = live.scrollHeight;
        },
      });
    }
    const poll = async () => {
      // Page quittée (autre vue dans le même conteneur) ou autre fil ouvert : on arrête.
      if (!container.querySelector('#thread-messages') || ui.threadId !== thread.id) return stopLive();
      const fresh = await api.getThread(thread.id).catch(() => null);
      if (!fresh) return;
      const changed = fresh.status !== thread.status || fresh.messages.length !== thread.messages.length || (fresh.currentRunId && fresh.currentRunId !== streamRunId);
      if (changed) {
        // Nouveau tour enregistré : l'état général (Bibliothèque, Cockpit) est rafraîchi sans redessiner.
        if (fresh.messages.length !== thread.messages.length) {
          await ctx.refreshState?.({ silent: true }).catch(() => {});
          // Tu suivais la réponse en bas de page : on te montre la nouvelle (sinon la position est gardée).
          const sc = document.scrollingElement || document.documentElement;
          if (sc.scrollTop + window.innerHeight > sc.scrollHeight - 400) ui.threadScrollEnd = true;
        }
        return reload();
      }
      pollTimer = setTimeout(poll, 2500);
    };
    pollTimer = setTimeout(poll, 2500);
  }
}

/* ---------- Vague 5 de l'audit (fiche A5) : liste par projet, recherche, filtres, messages repliés ---------- */

const FILTERS = [['tous', 'Toutes'], ['alire', 'À lire'], ['encours', 'En cours'], ['attente', 'En attente'], ['archives', 'Archives']];
/** Au-delà de cette longueur, un message est replié (sauf le dernier de la conversation). */
const FOLD_CHARS = 1800;
const PAGE_CHARS = 3000;

/** Texte ramené à une forme comparable : minuscules, sans accents (même règle que le serveur). */
function foldText(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function matchesFilter(t, filter) {
  if (filter === 'archives') return t.archived;
  if (t.archived) return false;
  if (filter === 'alire') return t.unread;
  if (filter === 'encours') return t.status === 'running';
  if (filter === 'attente') return t.status !== 'running' && Boolean(t.partialSlot || t.status === 'error' || t.status === 'waiting_human');
  return true;
}

function filtersHtml(list, ui) {
  const current = ui.threadFilter || 'tous';
  return FILTERS.map(([key, name]) => {
    const n = list.filter((t) => matchesFilter(t, key)).length;
    if (!n && key !== 'tous' && key !== current) return '';
    return `<button type="button" class="lot-chip ${current === key ? 'active' : ''}" data-thread-filter="${key}" aria-pressed="${current === key}">${name} : ${n}</button>`;
  }).join('');
}

function rowHtml(t, openId, hit) {
  const badge = t.unread && openId !== t.id ? '<span class="badge badge-ok" title="Une IA a répondu depuis ta dernière visite">à lire</span>'
    : t.queued ? '<span class="badge badge-muted" title="La demande attend sa place dans la file (page « File et quota »)">attend son tour</span>'
      : t.archived ? '<span class="badge badge-muted">archivée</span>' : statusBadge(t.status);
  return `
          <button class="list-row" type="button" data-thread-id="${escapeHtml(t.id)}" style="text-align:left;cursor:pointer;${openId === t.id ? 'border-color:var(--cyan)' : ''}">
            <div class="list-row-main">
              <span class="list-row-title">${escapeHtml(t.title)}</span>
              <span class="list-row-sub">${escapeHtml(pLabel(t.participants.a))}${t.participants.b ? ` ↔ ${escapeHtml(pLabel(t.participants.b))}` : ''} · ${escapeHtml(timeAgo(t.updatedAt))}${t.loggedAt ? ' · consigné' : ''}</span>
              ${hit?.snippet ? `<span class="list-row-sub thread-hit">${escapeHtml(hit.snippet)}${hit.count > 1 ? ` <span class="muted">(${hit.count} messages)</span>` : ''}</span>` : ''}
            </div>
            ${badge}
          </button>`;
}

/** Lignes de la liste : filtrées ou trouvées par la recherche, groupées par projet, la plus récente d'abord. */
function rowsHtml(ctx, list, openId) {
  const { ui, state } = ctx;
  const q = String(ui.threadSearch || '').trim();
  const searching = q.length >= 2;
  const hits = searching && ui.threadHits?.q === q ? new Map(ui.threadHits.results.map((h) => [h.id, h])) : new Map();
  const folded = foldText(q);
  const shown = (searching ? list.filter((t) => foldText(t.title).includes(folded) || hits.has(t.id)) : list.filter((t) => matchesFilter(t, ui.threadFilter || 'tous')))
    .sort((x, y) => String(y.updatedAt).localeCompare(String(x.updatedAt)));
  if (!shown.length) {
    const why = searching ? (ui.threadHits?.q === q ? `Rien trouvé pour « ${escapeHtml(q)} ».` : 'Recherche…')
      : list.length ? 'Aucune conversation dans ce filtre.' : 'Aucune conversation pour l’instant.';
    return `<div class="empty-state">${why}</div>`;
  }
  const groups = new Map();
  for (const t of shown) {
    const key = state.projects.some((p) => p.id === t.projectId) ? t.projectId : '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }
  // « Sans projet » toujours en dernier ; les autres groupes dans l'ordre de leur conversation la plus récente.
  const keys = [...groups.keys()].sort((x, y) => (x === '') - (y === ''));
  const note = searching ? `<p class="muted thread-found">${shown.length} conversation${shown.length > 1 ? 's' : ''} pour « ${escapeHtml(q)} »${ui.threadHits?.q === q ? '' : ' (titres ; recherche dans le texte en cours…)'}</p>` : '';
  return note + keys.map((key) => {
    const name = key ? state.projects.find((p) => p.id === key).name : 'Sans projet';
    return `<div class="thread-group" data-thread-group="${escapeHtml(key)}">
        <div class="thread-group-title">${escapeHtml(name)} <span class="muted">(${groups.get(key).length})</span></div>
        <div class="list-stack">${groups.get(key).map((t) => rowHtml(t, openId, hits.get(t.id))).join('')}</div>
      </div>`;
  }).join('');
}

/** Liste : recherche (titres tout de suite, texte après une courte pause), filtres, ouverture d'une conversation. */
function bindList(container, ctx, list, openId) {
  const { ui } = ctx;
  const rows = container.querySelector('#thread-rows');
  const refresh = () => { rows.innerHTML = rowsHtml(ctx, list, openId); hydrateIcons(rows); };
  rows.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-thread-id]');
    if (!btn) return;
    ui.threadId = btn.getAttribute('data-thread-id');
    // Ouverte depuis une recherche : le mot cherché est repris dans la conversation.
    const q = String(ui.threadSearch || '').trim();
    ui.threadFind = q.length >= 2 ? { threadId: ui.threadId, q } : null;
    ui.threadFindJump = q.length >= 2;
    renderThreads(container, ctx);
  });
  container.querySelector('#thread-filters').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-thread-filter]');
    if (!btn) return;
    ui.threadFilter = btn.getAttribute('data-thread-filter');
    container.querySelector('#thread-filters').innerHTML = filtersHtml(list, ui);
    refresh();
  });
  const search = container.querySelector('#thread-search');
  let timer = null;
  search.addEventListener('input', () => {
    ui.threadSearch = search.value;
    refresh();
    clearTimeout(timer);
    const q = search.value.trim();
    if (q.length < 2) return;
    timer = setTimeout(async () => {
      const res = await api.searchThreads(q).catch(() => null);
      if (!res || String(ui.threadSearch || '').trim() !== q || !rows.isConnected) return;
      ui.threadHits = { q, results: res.results };
      refresh();
    }, 300);
  });
}

function pagesOf(text) {
  return Math.ceil(String(text || '').length / PAGE_CHARS);
}

function foldLabel(m, folded) {
  const n = pagesOf(m.text);
  return folded ? `Lire la suite${n > 1 ? ` (${n} pages)` : ''}` : 'Replier';
}

/** Pied d'un message : « Lire la suite » s'il est long, « Garder dans le projet » pour une réponse d'IA. */
function messageFootHtml(thread, m, { long, folded }) {
  const ai = m.author === 'a' || m.author === 'b';
  const keep = ai && thread.projectId
    ? (m.savedAs
      ? `<span class="muted msg-kept" title="Rangée dans les données de NEXUS du projet (fiche du projet, « Réponses gardées »)">gardée : ${escapeHtml(m.savedAs)}</span>`
      : `<button class="btn btn-ghost btn-sm" type="button" data-keep-msg="${escapeHtml(m.id)}" title="Range cette réponse dans les données de NEXUS du projet, sous un nom daté (fiche du projet, « Réponses gardées »)">Garder dans le projet</button>`)
    : '';
  if (!long && !keep) return '';
  return `<div class="msg-foot">${long ? `<button class="btn btn-ghost btn-sm" type="button" data-fold-msg="${escapeHtml(m.id)}" aria-expanded="${!folded}">${foldLabel(m, folded)}</button>` : ''}${keep}</div>`;
}

/** Messages longs repliés, sauf le dernier (celui que tu viens lire) et ceux que tu as dépliés. */
function foldState(ctx, thread, m) {
  const long = String(m.text || '').length > FOLD_CHARS;
  const last = thread.messages[thread.messages.length - 1]?.id === m.id;
  const opened = ctx.ui.threadOpenMsgs?.[thread.id]?.includes(m.id);
  return { long, folded: long && !last && !opened };
}

/** Surligne le mot cherché dans la conversation, déplie les messages concernés, rend le nombre de résultats. */
function applyFind(container, thread, q) {
  container.querySelectorAll('mark.thread-mark').forEach((mark) => {
    const parent = mark.parentNode;
    mark.replaceWith(document.createTextNode(mark.textContent));
    parent.normalize();
  });
  const folded = foldText(q).trim();
  if (folded.length < 2) return { total: 0, first: null };
  let total = 0;
  let first = null;
  container.querySelectorAll('[data-msg-id]').forEach((card) => {
    const body = card.querySelector('.md-body');
    if (!body) return;
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    let found = 0;
    for (const node of nodes) {
      const text = node.nodeValue;
      const low = foldText(text);
      if (low.length !== text.length) continue; // forme rare : on ne surligne pas plutôt que de surligner de travers
      const spots = [];
      for (let at = low.indexOf(folded); at >= 0; at = low.indexOf(folded, at + folded.length)) spots.push(at);
      // De la fin vers le début : les positions restent justes.
      for (const at of spots.reverse()) {
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + folded.length);
        const mark = document.createElement('mark');
        mark.className = 'thread-mark';
        range.surroundContents(mark);
        found += 1;
      }
    }
    if (!found) return;
    total += found;
    const wrap = card.querySelector('.msg-body');
    if (wrap?.classList.contains('folded')) {
      wrap.classList.remove('folded');
      const btn = card.querySelector('[data-fold-msg]');
      const m = thread.messages.find((x) => x.id === card.getAttribute('data-msg-id'));
      if (btn && m) { btn.textContent = foldLabel(m, false); btn.setAttribute('aria-expanded', 'true'); }
    }
    first ||= card.querySelector('mark.thread-mark');
  });
  return { total, first };
}

/** Conversation ouverte : replier et déplier, chercher, garder une réponse, archiver. */
function bindReading(container, ctx, thread) {
  const { ui, notify } = ctx;
  const messages = new Map(thread.messages.map(m => [m.id, m]));
  container.querySelectorAll('[data-livrables-msg]').forEach((host) => {
    showMessageLivrables(host, ctx, thread, messages.get(host.dataset.livrablesMsg));
  });
  if (connected(ctx, thread.projectId)) {
    container.querySelectorAll('[data-msg-id]').forEach(card => {
      const foot = card.querySelector('.msg-foot');
      const m = thread.messages.find(x => x.id === card.dataset.msgId);
      if (!foot || foot.querySelector('.ob-export') || !m?.text || !['a', 'b'].includes(m.author)) return;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-sm btn-violet ob-export';
      button.textContent = 'Vers Obsidian';
      button.onclick = () => newNote(ctx, thread.projectId, { kind: 'reponse', title: thread.title, text: m.text });
      foot.append(button);
    });
  }
  container.querySelectorAll('[data-fold-msg]').forEach((btn) => btn.addEventListener('click', () => {
    const id = btn.getAttribute('data-fold-msg');
    const card = btn.closest('[data-msg-id]');
    const wrap = card.querySelector('.msg-body');
    const folded = wrap.classList.toggle('folded');
    ui.threadOpenMsgs ||= {};
    const open = new Set(ui.threadOpenMsgs[thread.id] || []);
    if (folded) open.delete(id); else open.add(id);
    ui.threadOpenMsgs[thread.id] = [...open];
    const m = thread.messages.find((x) => x.id === id);
    btn.textContent = foldLabel(m, folded);
    btn.setAttribute('aria-expanded', String(!folded));
    // Replié : on reste sur le message (sinon la page saute plus bas).
    if (folded) card.scrollIntoView({ block: 'nearest' });
  }));
  container.querySelectorAll('[data-keep-msg]').forEach((btn) => btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      const res = await api.keepAnswer(thread.id, btn.getAttribute('data-keep-msg'));
      const m = thread.messages.find((x) => x.id === btn.getAttribute('data-keep-msg'));
      if (m) m.savedAs = res.name;
      if (ui.projectFiches) delete ui.projectFiches[thread.projectId];
      const done = document.createElement('span');
      done.className = 'muted msg-kept';
      done.textContent = `gardée : ${res.name}`;
      btn.replaceWith(done);
      notify(`Réponse gardée dans le projet : ${res.name}`, 'ok');
    } catch (err) {
      notify(err.message, 'err');
      btn.disabled = false;
    }
  }));
  container.querySelector('#thread-archive')?.addEventListener('click', async () => {
    const archive = !thread.archivedAt;
    try {
      await api.archiveThread(thread.id, archive);
      if (archive) {
        ui.threadId = '';
        notify('Conversation archivée. Elle n’est pas effacée : tu la retrouves avec le filtre « Archives » ou par la recherche.', 'ok');
      } else {
        notify('Conversation sortie des archives.', 'ok');
      }
      renderThreads(container, ctx);
    } catch (err) {
      notify(err.message, 'err');
    }
  });
  const find = container.querySelector('#thread-find');
  if (!find) return;
  const count = container.querySelector('#thread-find-count');
  const run = (scroll) => {
    const q = find.value;
    ui.threadFind = q.trim() ? { threadId: thread.id, q } : null;
    const res = applyFind(container, thread, q);
    count.textContent = q.trim().length < 2 ? '' : res.total ? `${res.total} résultat${res.total > 1 ? 's' : ''}` : 'rien trouvé';
    if (scroll && res.first) res.first.scrollIntoView({ block: 'center' });
  };
  let timer = null;
  find.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => run(true), 200); });
  find.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    // Entrée : résultat suivant.
    const marks = [...container.querySelectorAll('mark.thread-mark')];
    if (!marks.length) return run(true);
    const at = (Number(find.dataset.at || -1) + 1) % marks.length;
    find.dataset.at = String(at);
    marks[at].scrollIntoView({ block: 'center' });
  });
  if (find.value.trim().length >= 2) run(false);
}
