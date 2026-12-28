import { newContextState, readingFiles } from './attachments-ui.mjs';
import { enregistrer, garder, retrouver } from './brouillons-gardes.mjs';
import { escapeHtml as esc } from './markdown.mjs';

// Chaque formulaire conserve ses réglages et ses pièces, y compris pour la destination sans projet.
// Le texte est gardé dans ce navigateur ; les fichiers et les réglages restent dans l'onglet.
const nomGarde = (advanced) => (advanced ? 'echange' : 'demande');

function aGarder(d) {
  if (!d.text.trim() && !d.title.trim() && !d.pieces.context.trim()) return null;
  const fichiers = d.pieces.files.length ? d.pieces.files.map((f) => f.name) : d.aRejoindre || [];
  return { title: d.title, text: d.text, context: d.pieces.context, ...(fichiers.length ? { fichiers } : {}) };
}

/** À appeler une fois au démarrage de la page. */
export function garderLesDemandes(ui) {
  for (const advanced of [false, true]) garder(nomGarde(advanced), () => [...registry(ui, advanced).values()].map((d) => [d.projectId, aGarder(d)]));
}

function registry(ui, advanced) {
  ui.requestDrafts ||= { simple:new Map(), advanced:new Map() };
  return advanced ? ui.requestDrafts.advanced : ui.requestDrafts.simple;
}

export function projectTarget(p) {
  return p ? { path:p.path || '', nodeId:p.nodeId || 'local' } : null;
}

export function targetChanged(d, projects) {
  if (!d.projectId) return false;
  const target = projectTarget(projects.find(p => p.id === d.projectId));
  return !target || target.path !== d.destination?.path || target.nodeId !== d.destination?.nodeId;
}

export function formDraft(ctx, id = '', advanced = false, init) {
  const store = registry(ctx.ui,advanced);
  if (!store.has(id)) {
    const p = ctx.state.projects.find(p => p.id === id);
    const d = { projectId:id, destination:projectTarget(p), text:'', title:'', pieces:newContextState(),
      timeoutSec:0, noProjectContext:false, revision:0, busy:false };
    if (advanced) {
      const pref = p?.context?.preferred;
      if (pref?.agent) { d.aAgent = pref.agent; d.aModel = pref.model || ''; }
      if (pref?.effort) d.aEffort = pref.effort;
    } else {
      d.rights = 'plan';
      init?.(d,p);
    }
    const garde = retrouver(nomGarde(advanced), id);
    if (garde) {
      d.title = String(garde.title || '');
      d.text = String(garde.text || '');
      d.pieces.context = String(garde.context || '');
      if (Array.isArray(garde.fichiers)) d.aRejoindre = garde.fichiers.map(String);
    }
    store.set(id,d);
  }
  return store.get(id);
}

export function useDraft(ui, d, advanced = false) {
  if (advanced) {
    ui.threadDraft = d;
    ui.threadContext = d.pieces;
  } else {
    if (ui.demande !== d) {
      d.confirmed = false;
      d.checks = null;
      d.armedTemplate = '';
    }
    ui.demande = d;
    ui.demandeContext = d.pieces;
  }
  return d;
}

export function touchDraft(d) {
  d.revision++;
  d.checks = null;
  d.confirmed = false;
  d.armedTemplate = '';
}

export function discardSent(ui, d, revision, advanced = false) {
  const store = registry(ui, advanced);
  if (store.get(d.projectId) !== d || d.revision !== revision || readingFiles(d.pieces)) return false;
  store.delete(d.projectId);
  if (advanced && ui.threadDraft === d) {
    ui.threadDraft = null;
    ui.threadContext = null;
  } else if (!advanced && ui.demande === d) {
    ui.demande = null;
    ui.demandeContext = null;
  }
  enregistrer(); // parti : ne pas le retrouver comme brouillon
  return true;
}

export function occupied(d) {
  return Boolean(d && (d.title.trim() || d.text.trim() || d.pieces.context.trim() || d.pieces.files.length || readingFiles(d.pieces)));
}

export function describeParts(d) {
  const { files, context } = d.pieces;
  const manquants = (d.aRejoindre || []).filter((nom) => !files.some((f) => f.name === nom));
  return [
    d.projectId && (d.noProjectContext ? 'contexte du projet exclu' : 'contexte du projet inclus'),
    context.trim() && 'contexte ajouté',
    readingFiles(d.pieces) ? 'lecture des fichiers…' :
      files.length ? `${files.length} fichier${files.length === 1 ? '' : 's'} joint${files.length === 1 ? '' : 's'} · ${files.map(f=>f.name).join(', ')}` : 'aucun fichier joint',
    manquants.length && `à joindre de nouveau · ${manquants.join(', ')}`,
  ].filter(Boolean).join(' · ');
}

// Copie volontaire. Aucune reprise implicite d'un autre projet, des droits,
// d'un dossier Drive, de la machine ou des validations du formulaire d'origine.
export function copyParts(src, dst, {question,context,files}, advanced = false) {
  if (src === dst || dst.busy || readingFiles(dst.pieces) || readingFiles(src.pieces)) return false;
  dst.text = question ? src.text : '';
  dst.title = question ? src.title : '';
  dst.pieces = { context:context ? src.pieces.context : '',
    files:src.pieces.files.filter((_,i)=>files.includes(i)).map(f=>({...f})) };
  if (advanced) {
    dst.noProjectContext = src.noProjectContext;
    dst.aAgent = src.agent;
    dst.aNode = src.nodeId;
    dst.aModel = src.model;
    dst.aEffort = src.effort;
    dst.target = 'a';
    dst.autoTurns = 0;
  }
  touchDraft(dst);
  return true;
}

export function transferRequest(ctx, d, advanced, init, onSelected, fromAdvanced = false) {
  const projects = ctx.state.projects;
  const sameProject = advanced || fromAdvanced;
  const targets = [{id:'',name:'Aucun projet'}, ...projects].filter(p=>sameProject ? p.id === d.projectId : p.id !== d.projectId);
  if (!targets.length || readingFiles(d.pieces) || d.busy) return;
  const name = projects.find(p=>p.id === d.projectId)?.name || (d.projectId ? 'Projet introuvable' : 'Aucun projet');
  const options = targets.map(p=>`<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  const question = d.text.trim() || d.title.trim();
  const revision = d.revision;
  ctx.openModal(`
    <div class="ux-copy">
      <h2 class="card-title">${advanced ? 'Passer à un échange à deux IA' : fromAdvanced ? 'Passer à une nouvelle demande' : 'Copier la demande'}</h2>
      <p class="muted">L’original reste dans « ${esc(name)} ». Rien ne sera envoyé.</p>
      ${sameProject ? '<strong>Projet · ' + esc(name) + '</strong>' :
        '<label class="field">Destination<select id="dm-copy-project">' + options + '</select></label>'}
      <fieldset><legend>Éléments à reprendre</legend>
        ${question ? '<label><input id="dm-copy-question" type="checkbox" checked> Question et titre</label>' : ''}
        ${d.pieces.context.trim() ? '<label><input id="dm-copy-context" type="checkbox"> Contexte ajouté</label>' : ''}
        ${d.pieces.files.map((file,i)=>`<label><input data-copy-file="${i}" type="checkbox"> ${esc(file.name)}</label>`).join('')}
      </fieldset>
      ${advanced ? '<p class="muted">Vérifie les deux destinataires et la machine avant le démarrage. Avec Gemini Drive, les pièces sont copiées vers Drive.</p>' : ''}
      <p id="dm-copy-note" role="status"></p>
      <div class="flex-gap">
        <button type="button" class="btn btn-ghost" data-close-modal>Annuler</button>
        ${sameProject ? '<button type="button" class="btn btn-ghost" id="dm-advanced-only">Ouvrir sans copier</button>' : ''}
        <button type="button" class="btn btn-primary" id="dm-copy-apply">Copier</button>
      </div>
    </div>`, (card,close) => {
    const q = s=>card.querySelector(s);
    const target = () => q('#dm-copy-project')?.value ?? d.projectId;
    const apply = q('#dm-copy-apply');
    const note = q('#dm-copy-note');
    const refresh = () => {
      const dest = registry(ctx.ui,advanced).get(target());
      const blocked = dest && (dest.busy || readingFiles(dest.pieces) || targetChanged(dest,ctx.state.projects));
      const replace = occupied(dest);
      note.textContent = blocked ? 'La destination est occupée ou a changé. Vérifie son brouillon.' :
        replace ? 'Cette destination a déjà un brouillon. Son texte et ses fichiers seront remplacés.' :
          'Seuls les éléments cochés seront copiés.';
      apply.textContent = replace ? 'Remplacer le brouillon' : 'Copier et ouvrir';
      apply.disabled = Boolean(blocked || !q('fieldset input:checked'));
    };
    q('.ux-copy').addEventListener('change',refresh);
    refresh();
    q('#dm-advanced-only')?.addEventListener('click',()=>{ close(); onSelected(formDraft(ctx,d.projectId,advanced,init)); });
    apply.addEventListener('click',()=>{
      const dest = formDraft(ctx,target(),advanced,init);
      const fields = { question:q('#dm-copy-question')?.checked, context:q('#dm-copy-context')?.checked,
        files:[...card.querySelectorAll('[data-copy-file]:checked')].map(e=>Number(e.dataset.copyFile)) };
      const current = fromAdvanced ? ctx.ui.threadDraft : ctx.ui.demande;
      if (current !== d || revision !== d.revision || targetChanged(dest,ctx.state.projects) ||
        !copyParts(d,dest,fields,advanced)) {
        note.textContent = 'Le brouillon a changé. Ferme cette fenêtre et vérifie la destination.';
        return;
      }
      if (fromAdvanced) {
        dest.noProjectContext = d.noProjectContext;
        const slot = d.target === 'b' ? 'b' : 'a';
        if (d[slot + 'Agent'] === 'local') {
          dest.agent = 'local';
          dest.nodeId = 'local';
          dest.model = d[slot + 'Model'] || '';
          dest.effort = d[slot + 'Effort'] || 'medium';
          dest.localTools = [];
        }
      }
      close();
      onSelected(dest);
    });
  });
}
