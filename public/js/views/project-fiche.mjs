/**
 * Fiche d'un projet (audit du 09/12/2026, fiches A1 et A2) : son état, son journal, et ce que les IA
 * reçoivent au début d'une demande (fichiers à lire, consignes permanentes, IA préférée).
 * Rien ne part vers une IA depuis cette page : elle règle ce qui partira, et le montre à la lettre.
 */
import { api } from '../api.mjs';
import { connected, newNote, openLibrary } from './obsidian.mjs';
import { escapeHtml, renderMarkdown } from '../markdown.mjs';
import { EFFORT_LABELS, EFFORT_ORDER, modelOptionsHtml } from '../models.mjs';
import { projectNodeId } from '../tag-filter.mjs';
import { garder, retrouver } from '../brouillons-gardes.mjs';

export const STATE_MAX = 4000;
export const STATE_MAX_LINES = 40;
export const RULES_MAX = 4000;
export const JOURNAL_PLACEHOLDER = 'Fait : \nTrouvé : \nReste à faire : \nPièges : ';

/** Nombre de lignes effectives d'un état (aligné sur la validation serveur). */
export function countStateLines(text) {
  const clean = String(text ?? '').replace(/\r\n/g, '\n').trimEnd();
  return clean ? clean.split('\n').length : 0;
}

function journalListHtml(state, limit) {
  const journal = state.journal || [];
  const total = state.journalTotal || 0;
  const matched = state.journalMatched ?? total;
  const q = state.journalQuery || '';
  if (journal.length === 0) {
    return `<div class="empty-state">${q ? `Aucune entrée ne correspond à « ${escapeHtml(q)} » (sur ${total}).` : 'Journal vide pour l’instant.'}</div>`;
  }
  const items = journal.map((e) => `
    <div class="pf-entry">
      <div class="pf-entry-title">${escapeHtml(e.title)}</div>
      <div class="pf-entry-text">${escapeHtml(e.text)}</div>
    </div>`).join('');
  const remaining = Math.max(0, matched - journal.length);
  const more = remaining > 0
    ? `<div class="flex-gap" style="justify-content:space-between;align-items:center;padding-top:0.2rem">
         <span class="muted" style="font-size:0.76rem">… et ${remaining} entrée${remaining > 1 ? 's' : ''} plus ancienne${remaining > 1 ? 's' : ''} (${q ? `correspondantes dans ` : ''}<span class="mono">${escapeHtml(state.dossier)}\\journal.md</span>)</span>
         <button class="btn btn-ghost btn-sm" type="button" id="pf-journal-more" data-next-limit="${(Number(limit) || 20) + 20}">Afficher plus</button>
       </div>`
    : '';
  return items + more;
}

function formatSize(bytes) {
  if (bytes == null) return '';
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} Ko`;
  return `${(bytes / 1024 / 1024).toFixed(1)} Mo`;
}

/** Brouillon de la fiche, gardé tant que la page est ouverte (un rafraîchissement ne l'efface pas). */
function draftFrom(project, server) {
  const c = project.context || {};
  return {
    etat: server.state.etatVide && !server.state.etat ? server.state.modele : server.state.etat,
    etatVersion: server.state.version, // version lue : le serveur refuse d'écraser une version plus récente
    journalText: '',
    journalQuery: server.state.journalQuery || '',
    journalLimit: 20,
    files: (c.files || []).map((f) => ({ path: f.path, role: f.role || '', when: f.when === 'onDemand' ? 'onDemand' : 'always' })),
    rules: c.rules || '',
    agent: c.preferred?.agent || '',
    model: c.preferred?.model || '',
    effort: c.preferred?.effort || '',
    allowedDirs: (c.allowedDirs || []).join('\n'),
    script: project.privacyCheck?.script || '',
    scriptLabel: project.privacyCheck?.label || '',
    scriptAlert: project.privacyCheck?.alert || '',
    templates: (project.templates || []).map((t) => ({ id: t.id, title: t.title, text: t.text })),
  };
}

/** État et journal commencés : gardés dans ce navigateur jusqu'à leur enregistrement. */
export function garderLesFiches(ui) {
  garder('fiche', () => Object.entries(ui.projectFiches || {}).filter(([, f]) => f.draft && f.server).map(([id, f]) => {
    const d = f.draft, s = f.server.state;
    const etat = d.etat !== (s.etatVide && !s.etat ? s.modele : s.etat);
    return [id, etat || d.journalText?.trim() ? { ...(etat ? { etat: d.etat, etatVersion: d.etatVersion } : {}), journalText: d.journalText || '' } : null];
  }), { absentGarde: true });
}

function reprendre(id, draft) {
  const g = retrouver('fiche', id);
  if (!g) return draft;
  if (typeof g.journalText === 'string') draft.journalText = g.journalText;
  if (typeof g.etat === 'string' && g.etat !== draft.etat) {
    // Garder la version d'origine : si l'état a changé depuis, l'enregistrement le signale au lieu d'écraser.
    draft.retrouve = g.etatVersion !== draft.etatVersion ? 'change' : 'oui';
    draft.etat = g.etat;
    draft.etatVersion = g.etatVersion;
  }
  return draft;
}

export async function loadFiche(ui, project, { keepDraft = false } = {}) {
  ui.projectFiches ||= {};
  const previous = ui.projectFiches[project.id];
  try {
    const [context, state, kept] = await Promise.all([api.getProjectContext(project.id), api.getProjectState(project.id), api.listProjectAnswers(project.id).catch(() => ({ answers: [] }))]);
    const server = { context, state, answers: kept.answers || [] };
    ui.projectFiches[project.id] = { server, draft: keepDraft && previous?.draft ? previous.draft : previous?.draft ? draftFrom(project, server) : reprendre(project.id, draftFrom(project, server)), error: '' };
  } catch (err) {
    ui.projectFiches[project.id] = { server: null, draft: null, error: err.message };
  }
}

/**
 * Enregistre un texte. Le SERVEUR contrôle la confidentialité et vérifie que l'état n'a pas changé entre-temps
 * (1.19.0). S'il refuse, la raison s'affiche et un second clic sur le même texte enregistre quand même.
 * @param {{ text: string, button: HTMLButtonElement, box?: HTMLElement, notify: Function,
 *   save: (extra: { force?: boolean, base?: string }) => Promise<any>,
 *   relire?: () => Promise<{ version: string, etat: string }> }} o relire : l'état actuel, montré en cas de conflit
 * @returns {Promise<boolean>} true si c'est enregistré
 */
export async function saveWithCheck({ text, button, box, save, notify, relire }) {
  const confirmed = button.dataset.checked === text;
  const extra = {};
  if (confirmed && button.dataset.force) extra.force = true;
  if (confirmed && button.dataset.base) extra.base = button.dataset.base;
  const ask = (message, label, short) => {
    if (box) {
      box.hidden = false;
      box.style.color = 'var(--amber)';
      box.textContent = message;
    }
    button.dataset.checked = text;
    button.dataset.label ||= button.textContent;
    button.textContent = label;
    notify(short, 'info');
    return false;
  };
  try {
    await save(extra);
  } catch (err) {
    if (!confirmed) { delete button.dataset.force; delete button.dataset.base; }
    if (err.code === 'confidentialite') {
      button.dataset.force = '1';
      return ask(err.message, 'Enregistrer quand même', 'Le contrôle du projet signale quelque chose : relis, puis clique encore pour enregistrer quand même.');
    }
    if (err.code === 'etat-change' && relire) {
      const now = await relire();
      button.dataset.base = now.version;
      return ask(`L’état a changé pendant que tu écrivais (une IA l’a mis à jour). Ton texte n’est pas enregistré.\nVoici l’état actuel :\n\n${now.etat || '(vide)'}`, 'Remplacer quand même', 'L’état a changé entre-temps : compare, puis clique encore pour remplacer par ton texte.');
    }
    throw err;
  }
  resetCheck(button, box);
  return true;
}

/** Oublie une alerte en cours (enregistré, ou autre projet affiché). */
export function resetCheck(button, box) {
  if (button.dataset.label) button.textContent = button.dataset.label;
  for (const k of ['checked', 'force', 'base', 'label']) delete button.dataset[k];
  if (box) { box.hidden = true; box.textContent = ''; }
}

function fileRowHtml(f, i, info) {
  let status = '<span class="badge badge-muted" title="Dossier d’un autre PC : non vérifiable d’ici">non vérifié</span>';
  if (!info) status = '<span class="badge badge-muted" title="Enregistre pour vérifier">à enregistrer</span>';
  else if (info.refused) status = '<span class="badge badge-danger" title="Hors des dossiers autorisés, ou fichier sensible">refusé</span>';
  else if (info.exists === true) status = `<span class="badge badge-ok">${escapeHtml(formatSize(info.size))}</span>`;
  else if (info.exists === false) status = '<span class="badge badge-amber" title="Ce fichier n’existe pas : il ne sera pas donné à lire">introuvable</span>';
  return `
    <div class="pf-file" data-file-row="${i}">
      <div class="pf-file-main">
        <input type="text" data-file-path="${i}" value="${escapeHtml(f.path)}" aria-label="Chemin du fichier" placeholder="Chemin dans le projet">
        <input type="text" data-file-role="${i}" value="${escapeHtml(f.role)}" aria-label="À quoi sert ce fichier" placeholder="À quoi il sert (ex. Règles du projet)">
      </div>
      <div class="pf-file-side">
        <select data-file-when="${i}" aria-label="Quand le lire">
          <option value="always" ${f.when !== 'onDemand' ? 'selected' : ''}>Toujours lu</option>
          <option value="onDemand" ${f.when === 'onDemand' ? 'selected' : ''}>Sur demande</option>
        </select>
        ${status}
        <button class="btn btn-ghost btn-sm" type="button" data-file-del="${i}" title="Retirer de la liste (le fichier reste sur le disque)">Retirer</button>
      </div>
    </div>`;
}

export function ficheHtml(project, fiche) {
  if (!fiche) return '<section class="card" id="proj-fiche"><div class="empty-state">Chargement de la fiche du projet…</div></section>';
  if (fiche.error) return `<section class="card" id="proj-fiche"><div class="empty-state">Fiche du projet illisible : ${escapeHtml(fiche.error)}</div></section>`;
  const { server, draft } = fiche;
  const local = projectNodeId(project) === 'local';
  const infoByPath = new Map(server.context.files.map((f) => [f.path, f]));
  const alwaysKo = Math.round(server.context.alwaysBytes / 1024);
  const limits = server.state.limits || { stateChars: STATE_MAX, stateLines: STATE_MAX_LINES, rulesChars: RULES_MAX };
  const answers = server.answers || [];
  const templates = draft.templates || [];
  return `
    <section class="split-main" id="proj-fiche">
      <div class="card" style="display:grid;gap:0.8rem">
        <div class="card-header" style="margin-bottom:0">
          <h2 class="card-title" id="pf-heading"><span class="icon-slot" data-icon="book"></span> État du projet — ${escapeHtml(project.name)}</h2>
        </div>
        <p class="muted" style="margin:0;font-size:0.8rem">Un court résumé : où on en est, et la suite. Il est injecté au début de chaque fil T3 et de chaque demande dans ce projet (${limits.stateLines} lignes et ${limits.stateChars} caractères au plus). Le détail va dans le journal.</p>
        ${draft.retrouve ? `<p class="muted" role="status" style="margin:0;font-size:0.8rem">Brouillon retrouvé, pas encore enregistré.${draft.retrouve === 'change' ? ' L’état du projet a changé depuis : compare avant d’enregistrer.' : ''} <button class="btn btn-ghost btn-sm" type="button" id="pf-etat-oublier">Revenir au texte enregistré</button></p>` : ''}
        <textarea id="pf-etat" style="min-height:190px" aria-label="État du projet">${escapeHtml(draft.etat)}</textarea>
        <div class="flex-gap" style="flex-wrap:wrap">
          <button class="btn btn-primary btn-sm" type="button" id="pf-save-etat">Enregistrer l’état</button>
          <button class="btn btn-ghost btn-sm" type="button" id="pf-etat-versions-btn" title="Voir les 20 dernières sauvegardes de l’état">Historique</button>
          <span class="muted" style="font-size:0.76rem" id="pf-etat-count"></span>
          ${server.state.updatedAt && !server.state.etatVide ? `<span class="muted" style="font-size:0.76rem">enregistré le ${escapeHtml(new Date(server.state.updatedAt).toLocaleString('fr-FR'))}</span>` : '<span class="badge badge-amber">pas encore d’état</span>'}
        </div>
        <div class="cmd-preview" id="pf-etat-check" hidden style="white-space:pre-wrap"></div>
        <div id="pf-etat-versions" hidden style="display:grid;gap:0.5rem"></div>

        <details class="ux-project-fold" id="proj-journal">
        <summary>Journal du projet <span class="muted" style="font-weight:400" id="pf-journal-total">(${server.state.journalTotal} entrée${server.state.journalTotal > 1 ? 's' : ''})</span></summary>
        <p class="muted" style="margin:0;font-size:0.8rem">Ce qui a été fait, trouvé, ce qui reste et les pièges. Les ${limits.headerJournalEntries || 3} dernières entrées apparaissent en aperçu au début d’un fil ; le reste se filtre ci-dessous ou via <span class="mono">projet journal</span>.</p>
        <textarea id="pf-journal-text" style="min-height:96px" aria-label="Nouvelle entrée du journal" placeholder="${escapeHtml(JOURNAL_PLACEHOLDER)}">${escapeHtml(draft.journalText)}</textarea>
        <div class="flex-gap" style="flex-wrap:wrap;justify-content:space-between;align-items:center">
          <button class="btn btn-ghost btn-sm" type="button" id="pf-add-journal">Ajouter au journal</button>
          <input type="search" id="pf-journal-search" value="${escapeHtml(draft.journalQuery || '')}" placeholder="Filtrer le journal…" aria-label="Filtrer le journal" style="max-width:240px;font-size:0.8rem">
        </div>
        <div class="cmd-preview" id="pf-journal-check" hidden style="white-space:pre-wrap"></div>
        <div class="list-stack" style="max-height:340px;overflow-y:auto" id="pf-journal">
          ${journalListHtml(server.state, draft.journalLimit || 20)}
        </div>
        </details>
        <details class="ux-project-fold" id="proj-reponses">
        <summary>Réponses gardées <span class="muted" style="font-weight:400">(${answers.length})</span></summary>
        <p class="muted" style="margin:0;font-size:0.8rem">Ce que tu as gardé depuis une conversation avec « Garder dans le projet ». C’est rangé dans les données de NEXUS, pas dans le dossier du projet.</p>
        <div class="list-stack" style="max-height:260px;overflow-y:auto" id="pf-answers">
          ${answers.length === 0 ? '<div class="empty-state">Aucune réponse gardée pour l’instant.</div>' : answers.map((a) => `
            <button class="list-row" type="button" data-pf-answer="${escapeHtml(a.name)}" style="text-align:left;cursor:pointer">
              <div class="list-row-main"><span class="list-row-title">${escapeHtml(a.title)}</span><span class="list-row-sub">${escapeHtml(new Date(a.at).toLocaleDateString('fr-FR'))} · ${formatSize(a.bytes)} · <span class="mono">${escapeHtml(a.name)}</span></span></div>
            </button>`).join('')}
        </div>
        ${answers.length ? '<div><button class="btn btn-ghost btn-sm" type="button" id="pf-answers-open"><span class="icon-slot" data-icon="folder"></span> Ouvrir le dossier</button></div>' : ''}
        <div id="pf-answer-view" hidden></div>
        </details>
      </div>

      <div class="card" style="display:grid;gap:0.8rem">
        <details class="ux-project-fold" id="proj-contexte">
          <summary>Ce que les IA reçoivent <span class="muted">· ${draft.files.length} fichier${draft.files.length > 1 ? 's' : ''}${draft.rules ? ' et consignes' : ''}</span></summary>
        <p class="muted" style="margin:0;font-size:0.8rem">Injecté au démarrage d’un fil T3 (avec contexte) et au premier tour des demandes NEXUS. NEXUS ne recopie pas les fichiers : il donne leur chemin, l’IA les lit elle-même.</p>

        <div class="field">
          <label>Fichiers à lire <span class="muted" style="font-weight:400">(12 au plus ; « toujours lus » : ${alwaysKo} Ko)</span></label>
          <div id="pf-files" style="display:grid;gap:0.5rem">
            ${draft.files.length === 0 ? '<div class="empty-state" style="padding:0.7rem">Aucun fichier pour l’instant : l’IA ne reçoit que l’état et les consignes.</div>' : draft.files.map((f, i) => fileRowHtml(f, i, local ? infoByPath.get(f.path) : { exists: null })).join('')}
          </div>
          <div><button class="btn btn-ghost btn-sm" type="button" id="pf-add-file" ${draft.files.length >= 12 ? 'disabled' : ''}><span class="icon-slot" data-icon="plus"></span> Ajouter un fichier</button></div>
          <span class="muted" style="font-size:0.74rem">${local ? 'Chemin à partir du dossier du projet (ex. <span class="mono">docs\\REGLES.md</span>). Les secrets (<span class="mono">.env</span>, clés, comptes) sont toujours refusés.' : 'Projet d’un autre PC : chemins à partir du dossier du projet ; NEXUS ne peut pas vérifier d’ici qu’ils existent.'}</span>
        </div>

        <div class="field">
          <label for="pf-rules">Consignes permanentes <span class="muted" style="font-weight:400" id="pf-rules-count"></span></label>
          <textarea id="pf-rules" style="min-height:110px" placeholder="Ce qui vaut pour toutes les demandes de ce projet. Ex. : Tout reste sur ce PC. Ne devine jamais un nom : écris [?].">${escapeHtml(draft.rules)}</textarea>
        </div>

        <div class="field">
          <label>IA proposée d’abord pour ce projet <span class="muted" style="font-weight:400">(tu peux toujours en choisir une autre au lancement)</span></label>
          <div class="form-row-3">
            <select id="pf-agent" aria-label="IA préférée">
              <option value="" ${!draft.agent ? 'selected' : ''}>Pas de préférence</option>
              <option value="agy" ${draft.agent === 'agy' ? 'selected' : ''}>Gemini (Antigravity)</option>
              <option value="claude" ${draft.agent === 'claude' ? 'selected' : ''}>Claude Code</option>
            </select>
            <select id="pf-model" aria-label="Modèle préféré" ${draft.agent ? '' : 'disabled'}>${draft.agent ? modelOptionsHtml(draft.agent, draft.model) : '<option value="">—</option>'}</select>
            <select id="pf-effort" aria-label="Effort préféré">
              <option value="" ${!draft.effort ? 'selected' : ''}>Effort : pas de préférence</option>
              ${EFFORT_ORDER.map((e) => `<option value="${e}" ${draft.effort === e ? 'selected' : ''}>${escapeHtml(EFFORT_LABELS[e] || e)}</option>`).join('')}
            </select>
          </div>
        </div>

        ${local ? `
        <details id="proj-avance" ${draft.allowedDirs || draft.script ? 'open' : ''}>
          <summary class="muted" style="cursor:pointer;font-size:0.82rem">Réglages avancés : dossiers supplémentaires, contrôle de confidentialité</summary>
          <div style="display:grid;gap:0.7rem;margin-top:0.6rem">
            <div class="field">
              <label for="pf-dirs">Dossiers supplémentaires autorisés (un par ligne, 3 au plus)</label>
              <textarea id="pf-dirs" style="min-height:60px" placeholder="Chemin complet d’un dossier hors du projet dont tu veux donner un fichier à lire">${escapeHtml(draft.allowedDirs)}</textarea>
              <span class="muted" style="font-size:0.74rem">À n’ajouter que si un fichier utile est rangé hors du projet. Ce que tu listes ensuite dans « Fichiers à lire » sera lu par l’IA choisie, Gemini compris.</span>
            </div>
            <div class="field">
              <label for="pf-script">Contrôle de confidentialité avant d’enregistrer l’état ou le journal</label>
              <div class="form-row-3">
                <input type="text" id="pf-script" value="${escapeHtml(draft.script)}" placeholder="Script .mjs du projet (chemin relatif)">
                <input type="text" id="pf-script-label" value="${escapeHtml(draft.scriptLabel)}" placeholder="Nom affiché (ex. Personnes vivantes)">
                <input type="text" id="pf-script-alert" value="${escapeHtml(draft.scriptAlert)}" placeholder="Mot d’alerte (défaut : VIVANT)">
              </div>
              <span class="muted" style="font-size:0.74rem">NEXUS lance ce script sur le texte (<span class="mono">node script fichier</span>) et te montre ce qu’il écrit. Il prévient, il ne bloque pas.</span>
            </div>
          </div>
        </details>` : ''}

        <div class="flex-gap"><button class="btn btn-primary btn-sm" type="button" id="pf-save-context">Enregistrer ce que les IA reçoivent</button></div>

        ${server.context.warnings.length ? `<div class="cmd-preview" style="color:var(--amber);white-space:pre-wrap">${server.context.warnings.map((w) => `⚠ ${escapeHtml(w)}`).join('\n')}</div>` : ''}
        <div class="field">
          <label>Aperçu exact de ce qui est écrit au début de la demande</label>
          <div class="cmd-preview" id="pf-preview" style="white-space:pre-wrap;max-height:320px;overflow-y:auto">${server.context.preview ? escapeHtml(server.context.preview) : '<span class="muted">Rien pour l’instant : ce projet n’a ni état, ni consignes, ni fichiers à lire. Les demandes partent comme avant.</span>'}</div>
        </div>
        </details>
        <details class="ux-project-fold" id="proj-modeles">
          <summary>Demandes prêtes <span class="muted">(${templates.length})</span></summary>
        <div class="field" id="pf-templates-field">
          <label>Demandes prêtes <span class="muted" style="font-weight:400">(12 au plus ; proposées dans l’Atelier T3 et dans « Nouvelle demande »)</span></label>
          <div id="pf-templates" style="display:grid;gap:0.6rem">
            ${templates.length === 0 ? '<div class="empty-state" style="padding:0.7rem">Aucune demande prête. Écris ici celles que tu refais souvent ; mets entre crochets ce qu’il faudra compléter, par exemple [colle le rapport].</div>' : templates.map((t, i) => `
              <div class="pf-template">
                <div class="flex-gap">
                  <input type="text" data-tpl-title="${i}" value="${escapeHtml(t.title)}" maxlength="60" placeholder="Titre court (ex. Analyser un plantage)" aria-label="Titre de la demande prête">
                  ${local ? `<button class="btn btn-ghost btn-sm" type="button" data-tpl-t3="${i}" title="Ouvrir dans l’Atelier T3 avec ce modèle pré-rempli"><span class="icon-slot" data-icon="terminal"></span> Atelier</button>` : ''}
                  <button class="btn btn-ghost btn-sm" type="button" data-tpl-del="${i}" title="Retirer cette demande prête"><span class="icon-slot" data-icon="trash"></span></button>
                </div>
                <textarea data-tpl-text="${i}" style="min-height:84px" maxlength="4000" placeholder="Le texte de la demande. Le contexte du projet est donné à part : inutile de le répéter." aria-label="Texte de la demande prête">${escapeHtml(t.text)}</textarea>
              </div>`).join('')}
          </div>
          <div class="flex-gap" style="flex-wrap:wrap">
            <button class="btn btn-ghost btn-sm" type="button" id="pf-add-template" ${templates.length >= 12 ? 'disabled' : ''}><span class="icon-slot" data-icon="plus"></span> Ajouter une demande prête</button>
            <button class="btn btn-primary btn-sm" type="button" id="pf-save-templates">Enregistrer les demandes prêtes</button>
          </div>
        </div>
        </details>
      </div>
    </section>`;
}

export function bindFiche(container, ctx, project, rerender) {
  const { ui, notify, refreshState } = ctx;
  const fiche = ui.projectFiches?.[project.id];
  if (!fiche?.draft) return;
  const d = fiche.draft;
  const q = (sel) => container.querySelector(sel);

  const limits = fiche.server?.state?.limits || { stateChars: STATE_MAX, stateLines: STATE_MAX_LINES, rulesChars: RULES_MAX };
  const counter = (input, out, max) => {
    const show = () => {
      const n = input.value.trim().length;
      out.textContent = `${n} / ${max} caractères`;
      out.style.color = n > max ? 'var(--danger, #f87171)' : '';
    };
    show();
    return show;
  };
  const etat = q('#pf-etat');
  const vault = connected(ctx, project.id);
  const vaultButton = (parent, label, action) => {
    const b = document.createElement('button');
    b.className = 'btn btn-sm btn-violet ob-export';
    b.type = 'button';
    b.textContent = label;
    b.onclick = action;
    parent.append(b);
  };
  const memory = q('#proj-memory') || q('#pf-heading').parentElement;
  if (ctx.state.obsidian && (!project.nodeId || project.nodeId==='local') && !project.privacyCheck) {
    const linked=ctx.state.obsidian.linked?.includes(project.id);
    vaultButton(memory, linked ?'Réglages Obsidian':'Relier à Obsidian',()=>ctx.manageNotes(project.id));
  }
  if (vault) {
    vaultButton(memory, 'Notes du projet', () => openLibrary(ctx, project.id));
    vaultButton(q('#pf-save-etat').parentElement, 'Vers Obsidian', () => newNote(ctx, project.id, {
      kind: 'etat', title: 'État — ' + project.name, text: etat.value,
    }));
  }
  const etatCount = q('#pf-etat-count');
  const showEtat = () => {
    const chars = etat.value.trimEnd().length;
    const lines = countStateLines(etat.value);
    const over = chars > limits.stateChars || lines > limits.stateLines;
    etatCount.textContent = `${chars} / ${limits.stateChars} car. · ${lines} / ${limits.stateLines} lignes`;
    etatCount.style.color = over ? 'var(--danger, #f87171)' : '';
  };
  showEtat();
  etat.addEventListener('input', () => { d.etat = etat.value; showEtat(); });
  q('#pf-etat-oublier')?.addEventListener('click', () => {
    const s = fiche.server.state;
    Object.assign(d, { etat: s.etatVide && !s.etat ? s.modele : s.etat, etatVersion: s.version, retrouve: '' });
    rerender();
  });
  const rules = q('#pf-rules');
  const showRules = counter(rules, q('#pf-rules-count'), limits.rulesChars || RULES_MAX);
  rules.addEventListener('input', () => { d.rules = rules.value; showRules(); });
  q('#pf-journal-text').addEventListener('input', (e) => { d.journalText = e.target.value; });

  // Historique des 20 dernières versions de l'état (consultation et rechargement dans l'éditeur).
  const versionsBox = q('#pf-etat-versions');
  q('#pf-etat-versions-btn')?.addEventListener('click', async () => {
    if (!versionsBox.hidden) { versionsBox.hidden = true; return; }
    versionsBox.hidden = false;
    versionsBox.innerHTML = '<div class="muted" style="font-size:0.78rem">Chargement de l’historique…</div>';
    try {
      const { versions = [] } = await api.listProjectStateVersions(project.id);
      if (!versions.length) {
        versionsBox.innerHTML = '<div class="empty-state" style="padding:0.6rem">Aucune ancienne version enregistrée pour l’instant.</div>';
        return;
      }
      versionsBox.innerHTML = `
        <div class="flex-between">
          <span class="muted" style="font-size:0.76rem">${versions.length} ancienne${versions.length > 1 ? 's' : ''} version${versions.length > 1 ? 's' : ''} gardée${versions.length > 1 ? 's' : ''} (cliquer pour voir)</span>
          <button class="btn btn-ghost btn-sm" type="button" id="pf-etat-versions-close">Fermer</button>
        </div>
        <div class="list-stack" style="max-height:180px;overflow-y:auto">
          ${versions.map((v, i) => `
            <button class="list-row" type="button" data-state-ver="${i}" style="text-align:left;cursor:pointer">
              <div class="list-row-main"><span class="list-row-title">${escapeHtml(v.le)}</span><span class="list-row-sub">${v.texte.length} car. · ${countStateLines(v.texte)} lignes · <span class="mono">${escapeHtml(v.nom)}</span></span></div>
            </button>`).join('')}
        </div>
        <div id="pf-etat-version-preview" hidden></div>`;
      versionsBox.querySelector('#pf-etat-versions-close')?.addEventListener('click', () => { versionsBox.hidden = true; });
      const preview = versionsBox.querySelector('#pf-etat-version-preview');
      versionsBox.querySelectorAll('[data-state-ver]').forEach((btn) => btn.addEventListener('click', () => {
        const v = versions[Number(btn.dataset.stateVer)];
        if (!v) return;
        preview.hidden = false;
        preview.innerHTML = `
          <div class="flex-between" style="margin-bottom:0.35rem">
            <span class="muted" style="font-size:0.76rem">Version du ${escapeHtml(v.le)}</span>
            <button class="btn btn-primary btn-sm" type="button" id="pf-etat-version-load">Charger dans l’éditeur</button>
          </div>
          <pre class="cmd-preview" style="white-space:pre-wrap;max-height:200px;overflow-y:auto;margin:0">${escapeHtml(v.texte)}</pre>`;
        preview.querySelector('#pf-etat-version-load')?.addEventListener('click', () => {
          etat.value = v.texte;
          d.etat = v.texte;
          showEtat();
          versionsBox.hidden = true;
          notify('Ancienne version chargée dans l’éditeur : relis, puis clique « Enregistrer l’état » pour la remettre en service.', 'info');
        });
      }));
    } catch (err) {
      versionsBox.innerHTML = `<div class="muted" style="font-size:0.78rem;color:var(--danger, #f87171)">${escapeHtml(err.message)}</div>`;
    }
  });

  // Recherche & pagination du journal sans perdre le brouillon en cours.
  const journalBox = q('#pf-journal');
  const journalTotalEl = q('#pf-journal-total');
  const bindJournalMore = () => {
    if (vault) journalBox.querySelectorAll('.pf-entry').forEach((row, i) => {
      const entry = fiche.server.state.journal[i];
      vaultButton(row, 'Vers Obsidian', () => newNote(ctx, project.id, {
        kind: 'journal', title: 'Journal — ' + entry.title, text: entry.text,
      }));
    });
    journalBox.querySelector('#pf-journal-more')?.addEventListener('click', async (ev) => {
      const nextLimit = Number(ev.currentTarget.dataset.nextLimit) || ((d.journalLimit || 20) + 20);
      d.journalLimit = nextLimit;
      await refreshJournalList();
    });
  };
  const refreshJournalList = async () => {
    try {
      const st = await api.getProjectState(project.id, { limit: d.journalLimit || 20, q: d.journalQuery || '' });
      fiche.server.state = { ...fiche.server.state, journal: st.journal, journalTotal: st.journalTotal, journalMatched: st.journalMatched, journalQuery: st.journalQuery };
      journalBox.innerHTML = journalListHtml(st, d.journalLimit || 20);
      if (journalTotalEl) {
        journalTotalEl.textContent = st.journalQuery
          ? `(${st.journalMatched} / ${st.journalTotal} entrée${st.journalTotal > 1 ? 's' : ''})`
          : `(${st.journalTotal} entrée${st.journalTotal > 1 ? 's' : ''})`;
      }
      bindJournalMore();
    } catch (err) {
      notify(err.message, 'err');
    }
  };
  bindJournalMore();
  let journalTimer = null;
  q('#pf-journal-search')?.addEventListener('input', (e) => {
    d.journalQuery = e.target.value.trim();
    d.journalLimit = 20;
    clearTimeout(journalTimer);
    journalTimer = setTimeout(refreshJournalList, 250);
  });
  q('#pf-dirs')?.addEventListener('input', (e) => { d.allowedDirs = e.target.value; });
  q('#pf-script')?.addEventListener('input', (e) => { d.script = e.target.value; });
  q('#pf-script-label')?.addEventListener('input', (e) => { d.scriptLabel = e.target.value; });
  q('#pf-script-alert')?.addEventListener('input', (e) => { d.scriptAlert = e.target.value; });
  q('#pf-effort').addEventListener('change', (e) => { d.effort = e.target.value; });
  q('#pf-model').addEventListener('change', (e) => { d.model = e.target.value; });
  q('#pf-agent').addEventListener('change', (e) => { d.agent = e.target.value; d.model = ''; rerender(); });

  container.querySelectorAll('[data-file-path]').forEach((el) => el.addEventListener('input', () => { d.files[Number(el.dataset.filePath)].path = el.value; }));
  container.querySelectorAll('[data-file-role]').forEach((el) => el.addEventListener('input', () => { d.files[Number(el.dataset.fileRole)].role = el.value; }));
  container.querySelectorAll('[data-file-when]').forEach((el) => el.addEventListener('change', () => { d.files[Number(el.dataset.fileWhen)].when = el.value; }));
  container.querySelectorAll('[data-file-del]').forEach((el) => el.addEventListener('click', () => { d.files.splice(Number(el.dataset.fileDel), 1); rerender(); }));
  q('#pf-add-file').addEventListener('click', () => {
    d.files.push({ path: '', role: '', when: 'always' });
    rerender();
    const inputs = container.querySelectorAll('[data-file-path]');
    inputs[inputs.length - 1]?.focus();
  });

  // Demandes prêtes (vague 5, B3).
  d.templates ||= [];
  container.querySelectorAll('[data-tpl-title]').forEach((el) => el.addEventListener('input', () => { d.templates[Number(el.dataset.tplTitle)].title = el.value; }));
  container.querySelectorAll('[data-tpl-text]').forEach((el) => el.addEventListener('input', () => { d.templates[Number(el.dataset.tplText)].text = el.value; }));
  container.querySelectorAll('[data-tpl-del]').forEach((el) => el.addEventListener('click', () => { d.templates.splice(Number(el.dataset.tplDel), 1); rerender(); }));
  container.querySelectorAll('[data-tpl-t3]').forEach((el) => el.addEventListener('click', () => {
    const tpl = d.templates[Number(el.dataset.tplT3)];
    if (!tpl) return;
    ctx.openT3?.({ projectId: project.id, compose: true, text: tpl.text || tpl.title || '' });
  }));
  q('#pf-add-template')?.addEventListener('click', () => {
    d.templates.push({ id: '', title: '', text: '' });
    rerender();
    const inputs = container.querySelectorAll('[data-tpl-title]');
    inputs[inputs.length - 1]?.focus();
  });
  q('#pf-save-templates')?.addEventListener('click', async (e) => {
    const button = e.currentTarget;
    const templates = d.templates.map((t) => ({ id: t.id, title: t.title.trim(), text: t.text.trim() })).filter((t) => t.title || t.text);
    button.disabled = true;
    try {
      const saved = await api.updateProject(project.id, { templates });
      d.templates = (saved.templates || []).map((t) => ({ ...t }));
      await refreshState();
      notify(templates.length ? 'Demandes prêtes enregistrées : elles sont proposées dans « Nouvelle demande ».' : 'Plus aucune demande prête pour ce projet.', 'ok');
      rerender();
    } catch (err) {
      notify(err.message, 'err');
      button.disabled = false;
    }
  });
  // Réponses gardées (vague 5, A5) : lecture dans la page, dossier dans l'Explorateur.
  const view = q('#pf-answer-view');
  container.querySelectorAll('[data-pf-answer]').forEach((el) => el.addEventListener('click', async () => {
    const name = el.getAttribute('data-pf-answer');
    if (!view.hidden && view.dataset.name === name) { view.hidden = true; return; }
    try {
      const res = await api.readProjectAnswer(project.id, name);
      view.dataset.name = name;
      view.className = 'pf-answer-view';
      view.innerHTML = `<div class="flex-between"><span class="mono" style="font-size:0.76rem">${escapeHtml(name)}</span><span class="flex-gap"><button class="btn btn-ghost btn-sm" type="button" id="pf-answer-copy">Copier</button><button class="btn btn-ghost btn-sm" type="button" id="pf-answer-close">Fermer</button></span></div><div class="md-body">${renderMarkdown(res.text)}</div>`;
      view.hidden = false;
      if (vault) {
        const title = fiche.server.answers.find(a => a.name === name)?.title || 'Réponse gardée';
        vaultButton(view.querySelector('#pf-answer-copy').parentElement, 'Vers Obsidian', () => newNote(ctx, project.id, {
          kind: 'reponse', title, text: res.text.replace(/^# [^\n]+\n+/, ''),
        }));
      }
      view.querySelector('#pf-answer-close').addEventListener('click', () => { view.hidden = true; });
      view.querySelector('#pf-answer-copy').addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(res.text); notify('Copié.', 'ok'); } catch { notify('Le navigateur a refusé de copier.', 'err'); }
      });
      view.scrollIntoView({ block: 'nearest' });
    } catch (err) {
      notify(err.message, 'err');
    }
  }));
  q('#pf-answers-open')?.addEventListener('click', async () => {
    try {
      await api.openProjectAnswers(project.id);
      notify('Dossier ouvert dans l’Explorateur de ce PC.', 'info');
    } catch (err) {
      notify(err.message, 'err');
    }
  });

  const reloadFiche = async (keepDraft) => {
    await refreshState();
    const fresh = ctx.state.projects.find((p) => p.id === project.id) || project;
    await loadFiche(ui, fresh, { keepDraft });
    rerender();
  };

  q('#pf-save-etat').addEventListener('click', async (e) => {
    const button = e.currentTarget;
    const text = etat.value.trimEnd();
    const lines = countStateLines(text);
    if (text.length > limits.stateChars) return notify(`État trop long : ${text.length} caractères, ${limits.stateChars} au plus. Garde l’essentiel, le détail va dans le journal.`, 'err');
    if (lines > limits.stateLines) return notify(`État trop long : ${lines} lignes, ${limits.stateLines} au plus. Garde l’essentiel, le détail va dans le journal.`, 'err');
    button.disabled = true;
    try {
      const saved = await saveWithCheck({
        text, button, box: q('#pf-etat-check'), notify,
        save: (extra) => api.saveProjectState(project.id, text, { base: d.etatVersion, ...extra }),
        relire: () => api.getProjectState(project.id),
      });
      if (saved) {
        notify('État du projet enregistré.', 'ok');
        const journalText = d.journalText;
        await loadFiche(ui, project);
        ui.projectFiches[project.id].draft = { ...ui.projectFiches[project.id].draft, journalText, files: d.files, rules: d.rules, agent: d.agent, model: d.model, effort: d.effort, allowedDirs: d.allowedDirs, script: d.script, scriptLabel: d.scriptLabel, scriptAlert: d.scriptAlert, templates: d.templates };
        rerender();
        return;
      }
    } catch (err) {
      notify(err.message, 'err');
    }
    button.disabled = false;
  });

  q('#pf-add-journal').addEventListener('click', async (e) => {
    const button = e.currentTarget;
    const text = q('#pf-journal-text').value.trim();
    if (!text) return notify('Écris d’abord l’entrée du journal.', 'err');
    button.disabled = true;
    try {
      const saved = await saveWithCheck({
        text, button, box: q('#pf-journal-check'), notify,
        save: (extra) => api.addProjectJournal(project.id, { text, author: 'Toi', ...extra }),
      });
      if (saved) {
        notify('Entrée ajoutée au journal.', 'ok');
        d.journalText = '';
        const keep = { ...d };
        await loadFiche(ui, project);
        ui.projectFiches[project.id].draft = keep;
        rerender();
        return;
      }
    } catch (err) {
      notify(err.message, 'err');
    }
    button.disabled = false;
  });

  q('#pf-save-context').addEventListener('click', async (e) => {
    const button = e.currentTarget;
    const files = d.files.map((f) => ({ path: f.path.trim(), role: f.role.trim(), when: f.when })).filter((f) => f.path);
    const payload = {
      context: {
        files,
        rules: d.rules,
        preferred: { agent: d.agent, model: d.agent ? d.model : '', effort: d.effort },
        allowedDirs: d.allowedDirs.split('\n').map((l) => l.trim()).filter(Boolean),
      },
    };
    if (projectNodeId(project) === 'local') payload.privacyCheck = { script: d.script.trim(), label: d.scriptLabel.trim(), alert: d.scriptAlert.trim() };
    button.disabled = true;
    try {
      await api.updateProject(project.id, payload);
      notify('Enregistré. L’aperçu montre ce que les IA recevront.', 'ok');
      const baseEtat = d.etatVersion;
      const keepJournal = d.journalText;
      const keepTemplates = d.templates;
      await reloadFiche(false);
      const fresh = ui.projectFiches[project.id];
      if (fresh?.draft) {
        // Le texte et la version d’origine restent indissociables, même après relecture du serveur.
        fresh.draft.etat = d.etat;
        fresh.draft.etatVersion = baseEtat;
        fresh.draft.journalText = keepJournal;
        fresh.draft.templates = keepTemplates;
        rerender();
      }
    } catch (err) {
      notify(err.message, 'err');
      button.disabled = false;
    }
  });
}
