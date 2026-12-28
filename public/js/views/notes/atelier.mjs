// Le lecteur de livrables garde son état et son flux SSE en pleine page comme dans F10.
// Seul le projet confirmé par le lecteur peut afficher ses notes dans le panneau.
import { api } from '../../api.mjs';
import { createNoteIndex, noteKey } from '../../coffre.mjs';
import { newNote, openLibrary, connected } from '../obsidian.mjs';
import { $, $$, icon, button, esc, get, set, trigger, dialog, explain } from './ui.mjs';
import { renderNotebook, noteAction, updateVisibleNote } from './carnet.mjs';
import { mailbox, settings, references, quickSearch, recall, nativeGuide } from './dialogues.mjs';
import { memoryView, modeChoices } from './memoire.mjs';
import { decisionSheet, staticPreview } from './livrable.mjs';

const local = () => ['localhost', '127.0.0.1'].includes(location.hostname);
const guide = (chapter) =>
  `<a class="nv-btn" href="/guide-obsidian.html#${chapter}" target="_blank" rel="noopener" title="Guide Obsidian (nouvel onglet)" aria-label="Guide Obsidian (nouvel onglet)">${icon('help')}<span>Guide</span></a>`;
const usable = (p) => (!p.nodeId || p.nodeId === 'local') && !p.privacyCheck && p.editPolicy !== 'none';
const blank = () => ({ folders: {}, modes: {}, issues: {}, linked: [], suspended: [], revision: 0 });
let session;
export async function notesConfiguration() {
  if (!local()) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 2500);
  try {
    return await api.workshop('configuration', undefined, ctl.signal);
  } catch (e) {
    return {
      ...blank(),
      error: ctl.signal.aborted
        ? 'Le coffre est trop lent à répondre. Actualise NEXUS pour réessayer.'
        : e.message,
    };
  } finally {
    clearTimeout(timer);
  }
}
export function attachNotes(ctx) {
  if (!local()) return;
  if (!session) {
    session = new Notebook(ctx);
    session.install();
  }
  session.sync();
}
export const manageNotes = (id) => session?.manage(id);
export function preparerDecision(doc) {
  if (!session) return explain('Fiche de décision', '<p>Ouvre NEXUS sur le PC hôte et relie le projet à Obsidian dans Projets.</p>');
  return decisionSheet(session, doc);
}
export const noteCreated = (id, file) =>
  session?.openNote(file, id, { full: !session.open || session.id !== id });
export const previewChanged = ({ projectId, activeDoc, open }) => session?.preview(projectId, activeDoc, open);
export const revealReports = () => session?.switchPanel('reports');
export const readingNotes = () => !!session?.open;
export const notesEvent = (ev) => session?.onEvent(ev);
export function renderNotes(container, ctx) {
  container.classList.toggle('nv-notebook', ctx.activeView() === 'obsidian');
  document.body.classList.toggle('notes-view', ctx.activeView() === 'obsidian');
  if (ctx.activeView() !== 'obsidian') {
    if (session) session.leave();
    return;
  }
  if (!local() || !session) {
    container.textContent = 'Les notes sont accessibles depuis le Mac où fonctionne NEXUS.';
    return;
  }
  session.mount(container).catch((e) => session.handle(e));
}
export function notesPalette() {
  if (!session) return [];
  const w = session;
  const items = [];
  if (w.projects.length) {
    items.push({
      id: 'notes:inbox',
      label: 'À relire · Propositions et passages',
      badge: 'Obsidian',
      action: () => mailbox(w).catch((e) => w.handle(e)),
    });
    for (const n of w.notes)
      items.push({
        id: 'note:' + n.id + '/' + n.file,
        label: n.title,
        badge: 'Note · ' + w.folders[n.id],
        action: () => w.openNote(n.file, n.id, { full: true }).catch((e) => w.handle(e)),
      });
  }
  return items;
}
export async function refreshNotesPalette() {
  if (session?.projects.length) await session.refresh(null);
}

class Notebook {
  constructor(ctx) {
    this.ctx = ctx;
    this.mode = 'reports';
    this.id = '';
    this.panelId = '';
    this.notes = [];
    this.groups = new Map();
    this.index = createNoteIndex({}, []);
    this.inventory = 0;
    this.dirty = new Set();
    this.drafts = new Map();
    this.box = { proposals: [], passages: [] };
    this.tabs = get('tabs', []);
    if (!Array.isArray(this.tabs)) this.tabs = [];
    this.scroll = Object.create(null);
    this.chapter = Object.create(null);
    this.generation = 0;
    this.ticket = 0;
    this.received = new Map();
    this.classic = get('classic', false);
  }
  get view() {
    return this.ctx.activeView();
  }
  get full() {
    return this.view === 'obsidian';
  }
  get inPanel() {
    return this.view === 't3' || this.view === 'livrables';
  }
  get open() {
    return this.inPanel && this.visible && this.mode !== 'reports' && this.enabled;
  }
  get cfg() {
    return this.ctx.state?.obsidian || blank();
  }
  get folders() {
    return this.cfg.folders;
  }
  get projects() {
    return this.ctx.state.projects.filter((p) => Object.hasOwn(this.folders, p.id));
  }
  get story() {
    return this.ctx.state.projects.find((p) => p.id === this.id) || {};
  }
  get enabled() {
    return (this.view === 'livrables' || !this.classic) && connected(this.ctx, this.panelId);
  }
  get local() {
    return this.notes.filter((n) => n.id === this.id);
  }
  get boxCount() {
    return this.box.proposals.length + this.box.passages.length;
  }
  get prefs() {
    return (this.chapter[this.id] ||= get('project.' + this.id, { file: '' }));
  }
  get selected() {
    return this.index.byKey.get(noteKey(this.id, this.prefs.file));
  }
  get modeLabel() {
    return (
      { autonome: 'Autonome', assiste: 'Assisté', manuel: 'Manuel' }[
        this.groups.get(this.id)?.mode || this.cfg.modes[this.id]
      ] || 'Mémoire IA'
    );
  }
  notice(text, error = false) {
    this.ctx.notify(text, error ? 'err' : 'ok');
  }
  handle(e) {
    this.notice(e.message || 'Cette action est indisponible.', true);
  }
  isEditing() {
    return !!$(this.full ? '#view-container .nv-editor' : '#nc-panel .nv-editor');
  }
  draftFor(file, id = this.id) {
    if (!file) return null;
    const key = noteKey(id, file);
    return this.drafts.get(key) || get('draft.' + key, null, true);
  }
  install() {
    document.body.classList.add('nv');
    $('#nc-mark').innerHTML = icon('crystal');
    $('#nc-tabs').innerHTML = ['reports', 'notes', 'graph']
      .map((m, i) => button('mode-' + m, '', ['Livrables', 'Notes', 'Carte'][i]))
      .join('');
    $('#nc-archive').onclick = () => this.archive();
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-do]');
      if (!btn || btn.disabled || !btn.closest('#nc-tabs,#nc-panel,.nv-notebook,.nv-dialog')) return;
      trigger(btn, () => this.action(btn.dataset.do, btn))?.catch((e) => this.handle(e));
    });
    window.addEventListener('focus', () => {
      for (const p of this.projects) this.dirty.add(p.id);
      this.changed();
    });
    window.addEventListener('beforeunload', (event) => {
      if (this.drafts.size) {
        event.preventDefault();
        event.returnValue = '';
      }
    });
  }
  sync() {
    const connectedHere = (id) => Object.hasOwn(this.folders, id);
    this.tabs = this.tabs.filter((t) => t && connectedHere(t.id) && typeof t.file === 'string');
    for (const id of this.received.keys()) {
      if (!connectedHere(id)) {
        this.groups.delete(id);
        this.received.delete(id);
        this.dirty.delete(id);
      }
    }
    for (const p of this.projects) {
      const group = this.groups.get(p.id);
      if (!group || group.mode !== this.cfg.modes[p.id]) this.dirty.add(p.id);
    }
    const scope = JSON.stringify(this.folders);
    if (scope !== this.scope) {
      this.scope = scope;
      this.reindex();
    }
    if (!this.enabled) this.mode = 'reports';
    this.panelChrome();
    if (this.cfg.linked.length) this.inbox().catch(() => {});
    else this.clearBadge();
  }
  clearBadge() {
    this.box = { passages: [], proposals: [] };
    $('#nc-badge').hidden = true;
  }
  async inbox() {
    if (!this.cfg.linked.length) {
      this.clearBadge();
      return;
    }
    this.box = await api.workshop('boite');
    const pill = $('#nc-badge');
    pill.textContent = String(this.boxCount);
    pill.hidden = !this.boxCount;
    const count = $('#nc-count');
    if (count) count.textContent = this.boxCount ? ' · ' + this.boxCount : '';
    const follow = $('#nc-follow');
    if (follow)
      follow.innerHTML = this.box.active
        ? button('follow', 'crystal', this.box.active.title, 'Rejoindre la note indiquée par Obsidian')
        : '';
    this.updatePairing?.(this.box);
  }
  async configure() {
    const config = await notesConfiguration();
    this.ctx.state.obsidian = config;
    this.sync();
    return config;
  }
  onEvent(ev) {
    if (ev.bindings) {
      this.configure()
        .then(() => {
          if (this.full && !this.isEditing()) return this.mount($('#view-container'));
        })
        .catch((e) => this.handle(e));
    } else if (this.cfg.linked.length) {
      this.inbox().catch(() => {});
      if (ev.projectId && connected(this.ctx, ev.projectId)) this.dirty.add(ev.projectId);
      this.changed();
    }
  }
  changed() {
    clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      if ((!this.full && !this.open) || !this.id || document.hidden) return;
      const modal = $('dialog[open]');
      if (modal) {
        if (modal !== this.deferred) {
          this.deferred = modal;
          modal.addEventListener('close', () => {
            this.deferred = null;
            this.changed();
          }, { once: true });
        }
        return;
      }
      try {
        await this.refresh();
        await updateVisibleNote(this);
      } catch (e) {
        this.handle(e);
      }
    }, 300);
  }
  reindex() {
    this.notes = Array.from(this.groups.values()).flatMap((g) => g.notes);
    this.index = createNoteIndex(this.folders, this.notes);
    this.inventory++;
  }
  async refresh(onlyId = this.id) {
    const projects = this.projects.filter((p) => !onlyId || p.id === onlyId || this.dirty.has(p.id));
    let updated = false;
    for (const p of projects) {
      const turn = ++this.ticket;
      this.received.set(p.id, turn);
      this.dirty.delete(p.id);
      let result;
      try {
        result = await api.obsidianNotes(p.id);
      } catch (e) {
        result = { notes: [], references: [], error: e.message };
      }
      if (this.received.get(p.id) !== turn || !connected(this.ctx, p.id)) continue;
      const stamp = JSON.stringify([
        result.revision, result.mode, result.error, result.skipped, result.incomplete, this.folders[p.id],
        result.notes.map((n) => [n.version, n.revision, n.managed, n.linked, n.unavailable, n.modified]),
      ]);
      if (this.groups.get(p.id)?.stamp === stamp) continue;
      if (result.mode) this.cfg.modes[p.id] = result.mode;
      const notes = result.notes.map((n) => ({ ...n, id: p.id, key: noteKey(p.id, n.file) }));
      this.groups.set(p.id, { id: p.id, ...result, notes, stamp });
      updated = true;
    }
    if (updated) this.reindex();
    this.issue = this.groups.get(this.id)?.error;
    this.skipped = this.groups.get(this.id)?.skipped || 0;
  }
  preview(id, doc, visible) {
    const moved = this.panelId !== id;
    const opened = visible && !this.visible;
    this.panelId = id;
    this.doc = doc;
    this.visible = visible;
    if (moved || !this.enabled) this.mode = 'reports';
    this.panelChrome();
    if (!this.inPanel) return;
    if (moved) this.select(id);
    if (opened && this.open) this.switchPanel(this.mode);
  }
  panelChrome() {
    const panel = $('#t3-apercu-panel');
    if (!panel) return;
    const enabled = this.enabled;
    const showBook = enabled && this.mode !== 'reports';
    panel.classList.toggle('nc-integrated', enabled);
    panel.classList.toggle('nc-reading', showBook);
    $('#nc-tabs').hidden = !enabled;
    $('#nc-panel').hidden = !showBook;
    for (const b of $$('#nc-tabs button')) {
      const picked = b.dataset.do === 'mode-' + this.mode;
      b.classList.toggle('picked', picked);
      b.setAttribute('aria-pressed', String(picked));
    }
    const doc = this.doc;
    const allowed =
      enabled && doc && doc.format !== 'lot' && !doc.lotId && (!doc.projectId || doc.projectId === this.panelId);
    $('#nc-archive').hidden = !allowed;
    $('#nc-archive').textContent = doc?.projectId ? 'Garder en note' : 'Classer et garder';
    $('#nc-archive').title = allowed ? 'Conserver avec les annotations · ' + this.folders[this.panelId] : '';
    const label = $('#t3-apercu-btn .t3-apercu-label');
    const name = enabled ? 'Livrables et notes' : 'Livrables';
    if (label) label.textContent = name;
    panel.setAttribute('aria-label', name);
  }
  select(id) {
    if (this.id !== id) {
      this.filter = '';
      this.kind = '';
      this.current = null;
      this.generation++;
      this.id = id;
    }
  }
  leave() {
    this.generation++;
    if (!this.inPanel) return;
    if ($('#view-container').querySelector('.nc-tools')) $('#view-container').replaceChildren();
    this.select(this.panelId);
    if (this.open) this.switchPanel(this.mode);
  }
  async switchPanel(mode) {
    this.mode = this.enabled ? mode : 'reports';
    this.panelChrome();
    if (!this.open) {
      if (this.inPanel && this.visible) window.dispatchEvent(new CustomEvent('nexus:lecteur-visible'));
      return;
    }
    this.select(this.panelId);
    try {
      await this.show();
    } catch (e) {
      this.handle(e);
    }
  }
  async show() {
    const ticket = ++this.generation;
    const id = this.id;
    await this.refresh(id);
    if (ticket !== this.generation || id !== this.id || (!this.full && !this.open)) return;
    if (!this.prefs.file || (!this.selected && !this.draftFor(this.prefs.file) && !this.ctx.ui.noteRoute))
      this.prefs.file = this.local[0]?.file || '';
    await this.paint();
  }
  async mount(container) {
    $('#nc-panel').replaceChildren();
    const target = this.ctx.ui.selectedProjectId;
    const id = connected(this.ctx, target) ? target : !this.ctx.ui.noteRoute ? this.projects[0]?.id : '';
    if (!id) {
      this.select('');
      const options = this.ctx.state.projects.filter(usable);
      container.innerHTML = `<section class="nc-start">
        <div class="nc-intro">${icon('crystal')}<h2>${this.cfg.linked.length ? 'Vérifier la liaison' : 'Retrouve tes notes à côté du fil'}</h2>
        <p>${esc(this.cfg.error || this.cfg.issues[target] || Object.values(this.cfg.issues)[0] || (this.ctx.ui.noteRoute ? 'Cette note appartient à un projet indisponible.' : 'Relie un projet pour garder les rapports utiles, annoter tes idées et retrouver les méthodes de tes IA.'))}</p>
        <p>Tu peux travailler dans NEXUS seul ou ouvrir les mêmes fichiers Markdown dans Obsidian. Aucune extension nécessaire.</p>
        <div class="nc-setup">${options.length ? '<label>Projet local<select aria-label="Projet à relier" id="nc-choice">' + options.map((p) => '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>').join('') + '</select></label>' + button('connect', 'link', 'Configurer le coffre', 'Configurer Obsidian', 'nv-primary') : '<p>Ajoute un projet local autorisé en écriture pour essayer.</p>'}
        ${button('projects', 'folder', 'Projets')}${guide('coffre')}</div></div></section>`;
      if (options.some((p) => p.id === target)) $('#nc-choice').value = target;
      return;
    }
    this.select(id);
    this.ctx.ui.selectedProjectId = id;
    const selection = this.ctx.ui.vaultSelection;
    if (selection?.id === id && selection.file) this.prefs.file = selection.file;
    else if (this.ctx.ui.noteRoute) this.prefs.file = this.ctx.ui.noteRoute;
    this.ctx.ui.vaultSelection = null;
    this.mapFull = !!this.ctx.ui.mapFull;
    this.ctx.ui.mapFull = false;
    await this.show();
  }
  async paint() {
    if (!this.full && !this.open) return;
    const full = this.full,
      host = $(full ? '#view-container' : '#nc-panel');
    if (!connected(this.ctx, this.id)) {
      if (full) return this.mount(host);
      return;
    }
    const previous = $('.nv-page-scroll,.nv-editor', host);
    if (this.currentKey && previous) this.scroll[this.currentKey] = previous.scrollTop;
    this.currentKey = noteKey(this.id, this.prefs.file);
    this.current = null;
    set('project.' + this.id, this.prefs);
    const tools = full
      ? `<div class="nc-tools">
      <label class="nc-project">${icon('folder')}<select id="nv-project" aria-label="Projet des notes">${this.projects.map((p) => '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>').join('')}</select></label>
      ${button('recall', 'clock', 'État et journal')}<div class="nv-spacer"></div><div id="nc-follow"></div>
      ${button('memory', 'memory', 'Mémoire · ' + this.modeLabel, 'Mode et activité de la mémoire IA', 'nc-mode')}
      <button type="button" class="nv-btn" data-do="box" title="À relire" aria-label="À relire">${icon('mail')}<span>À relire</span><strong id="nc-count">${this.boxCount ? ' · ' + this.boxCount : ''}</strong></button>
      ${button('vault', 'crystal', 'Coffre', 'Ouvrir ou retrouver le coffre')}
      ${guide('debut')}
      ${button('manage', 'more', '', 'Réglages Obsidian')}</div>`
      : '';
    host.innerHTML = tools + '<div class="nv-work"></div>';
    if (full) {
      const select = $('#nv-project', host);
      select.value = this.id;
      select.onchange = () => openLibrary(this.ctx, select.value);
      this.inbox().catch(() => {});
    }
    await renderNotebook(this, $('.nv-work', host), full ? this.mapFull : this.mode === 'graph');
  }
  async openNote(file, id = this.id, { full = this.full, map = false } = {}) {
    if (!connected(this.ctx, id)) throw Error('Ce projet n’est plus relié.');
    if (full || !this.inPanel || id !== this.panelId || !this.enabled) {
      this.ctx.ui.mapFull = map;
      openLibrary(this.ctx, id, file);
    } else {
      this.select(id);
      this.prefs.file = file;
      await this.switchPanel(map ? 'graph' : 'notes');
    }
  }
  go(view) {
    if (this.id) this.ctx.ui.selectedProjectId = this.id;
    this.ctx.navigate(view);
  }
  async showReport(id) {
    const doc = await api.getApercu(id);
    if (doc.projectId !== this.id) throw Error('Le document ne correspond plus à ce projet.');
    if (this.inPanel) await this.switchPanel('reports');
    if (this.ctx.openLivrable) return this.ctx.openLivrable({ id });
    location.hash = '#/livrables/' + encodeURIComponent(id);
  }
  async compose(text, id = this.id) {
    if (!connected(this.ctx, id)) throw Error('Vérifie le projet de destination.');
    if (this.view !== 't3') this.ctx.navigate('t3');
    return this.ctx.prepareT3(id, text);
  }
  archive() {
    const doc = this.doc,
      id = this.panelId;
    if (!doc || !this.enabled || (doc.projectId && doc.projectId !== id)) return;
    const files =
      ['html', 'svg', 'image'].includes(doc.format) ||
      /!\[|<\s*(?:script|img|iframe|audio|video|style|link|embed|object|source)\b/i.test(doc.contenu || '') ||
      Number(doc.taille) > 110 * 1024;
    const d = dialog(
      'Garder en note',
      `<strong>${esc(doc.titre)}</strong>
      <p>${doc.projectId ? 'La note privée et les annotations seront conservées dans' : 'Le livrable sans projet sera classé dans'} <b>${esc(this.folders[id])}</b>. La révision ${esc(doc.revision || 1)} restera épinglée dans Livrables. Aucun partage avec les IA.</p>
      ${files ? '<label class="nv-opt"><input type="checkbox" id="nc-files" required> Copier les pièces jointes dans le coffre. Les sources HTML et SVG restent en texte. Un dessin SVG simple peut aussi être conservé en PNG.</label>' : ''}
      <label class="nv-opt"><input type="checkbox" id="nc-separate"> Si les annotations ont changé, conserver une note séparée.</label>`,
      'Garder en note',
      async (box) => {
        if (id !== this.panelId || !this.enabled || doc.id !== this.doc?.id || doc.majLe !== this.doc.majLe)
          throw Error('La sélection a changé. Vérifie le document et son projet.');
        const staticPng = doc.format === 'svg' ? await staticPreview(doc.contenu) : '';
        if (id !== this.panelId || !this.enabled || doc.id !== this.doc?.id || doc.majLe !== this.doc.majLe)
          throw Error('La sélection a changé. Vérifie la révision.');
        let current = this.doc;
        if (!current.projectId)
          current = await api.workshop('attribuer', { projectId: id, id: doc.id, version: doc.majLe });
        const result = await api.workshop('archiver', {
          projectId: id,
          id: current.id,
          version: current.majLe,
          staticPng,
          includeFiles: !!$('#nc-files', box)?.checked,
          separate: $('#nc-separate', box).checked,
        });
        this.notice(
          result.existing
            ? 'Cette version a déjà été conservée.'
            : doc.format === 'svg' && !staticPng ? 'Note privée et source texte conservées. Le dessin ne permet pas de copie PNG sûre.'
              : 'Note privée conservée. La révision reste dans Livrables.',
        );
        await this.openNote(result.file, id, { full: false });
      },
    );
    return d;
  }
  manage(id) {
    const p = this.ctx.state.projects.find((p) => p.id === id);
    if (!p || !local()) return;
    const cfg = this.cfg,
      linked = cfg.linked.includes(id),
      ready = connected(this.ctx, id);
    if (!linked) {
      if (!usable(p) || cfg.error)
        return this.notice(cfg.error || 'Choisis un projet local autorisé en écriture.', true);
      const useFinder = !cfg.vault && this.ctx.state.env?.platform?.startsWith('Darwin');
      const box = dialog(
        'Relier à Obsidian',
        `<p>Projet <strong>${esc(p.name)}</strong></p>
        ${cfg.vault ? '<p>Coffre de cette installation</p><pre>' + esc(cfg.vault) + '</pre>' : '<label>Emplacement du nouveau coffre<input id="nc-vault-path" type="text" required value="' + esc(cfg.suggestion) + '"></label><p>Choisis un dossier vide ou à créer, hors de tes projets. Aucun autre coffre ne sera importé.</p>'}
        ${useFinder ? '<button type="button" class="nv-btn" id="nc-pick">Choisir un dossier…</button>' : ''}
        ${cfg.suspended.includes(id) ? '<p>Tu retrouveras le mode et les partages de ce projet.</p>' : '<strong>Mémoire IA du projet</strong>' + modeChoices()}
        <p>Tes notes personnelles restent privées jusqu’à ce que tu partages une version.</p>
        <small>Tu peux changer de mode ou déconnecter ce projet à tout moment. Aucune installation supplémentaire.</small>`,
        'Relier ce projet',
        async (box) => {
          const result = await api.workshop('relier', {
            projectId: id,
            revision: cfg.revision,
            ...(cfg.suspended.includes(id) ? {} : { mode: $('[name=mode]:checked', box).value }),
            vault: cfg.vault || $('#nc-vault-path', box).value.trim(),
          });
          this.ctx.state.obsidian = result;
          this.sync();
          this.notice('Projet relié. Retrouve les notes dans F10 et dans Obsidian.');
          openLibrary(this.ctx, id);
        },
      );
      if (useFinder) {
        const pick = $('#nc-pick', box);
        const confirm = $('[type=submit]', box);
        pick.onclick = async () => {
          if (confirm.disabled) return;
          pick.disabled = confirm.disabled = true;
          const error = $('[role=alert]', box);
          error.textContent = '';
          try {
            const selected = await api.chooseMacFolder();
            if (selected.path && box.open) $('#nc-vault-path', box).value = selected.path;
          } catch (e) {
            error.textContent = e.message;
          } finally {
            pick.disabled = confirm.disabled = false;
          }
        };
      }
      return box;
    }
    const d = explain(
      'Obsidian · ' + p.name,
      `<p>${esc(cfg.issues[id] || 'Les deux applications travaillent sur les mêmes fichiers Markdown.')}</p>
      <pre>${esc(cfg.vault)}</pre>
      <label class="nv-opt"><input id="nc-classic" type="checkbox" ${this.classic ? 'checked' : ''}> Garder seulement les livrables dans le panneau F10 de ce navigateur</label>
      <div class="nv-choices">${ready ? button('vault', 'crystal', 'Retrouver le coffre') + button('memory', 'memory', 'Mode et historique des IA') + button('settings', 'link', 'Extension facultative') : ''}
      ${button('unlink', 'close', 'Déconnecter ce projet') + (cfg.linked.length > 1 ? button('stop-all', 'close', 'Déconnecter tous les projets') : '')}</div>`,
    );
    $('#nc-classic', d).onchange = (e) => {
      this.classic = e.target.checked;
      set('classic', this.classic);
      this.mode = 'reports';
      this.panelChrome();
    };
    $$('[data-do]', d).forEach(
      (b) =>
        (b.onclick = (e) => {
          e.stopPropagation();
          d.close();
          const action = b.dataset.do;
          if (['unlink', 'stop-all'].includes(action)) {
            const all = action === 'stop-all';
            const passages = this.box.passages.filter((p) => all || p.projectId === id);
            dialog(
              all ? 'Déconnecter tous les projets' : 'Déconnecter « ' + p.name + ' »',
              `<p>Les accès de NEXUS et des outils IA seront suspendus. Les fichiers, historiques et modes seront conservés. Seul un panneau associé aux projets déconnectés sera délié.</p>
              ${passages.length ? '<label class="nv-opt"><input type="checkbox" required> Effacer les passages temporaires en attente (' + passages.length + '). Pour les garder, annule et ouvre « À relire ».</label>' : ''}`,
              'Déconnecter',
              async () => {
                this.ctx.state.obsidian = await api.workshop('deconnecter', {
                  projectId: all ? '' : id,
                  revision: cfg.revision,
                  ...(!cfg.issues[id] ? { passages: passages.map((p) => p.id) } : {}),
                });
                this.sync();
                this.ctx.ui.noteRoute = '';
                this.ctx.navigate(this.view);
              },
            );
          } else {
            this.select(id);
            this.action(action, b).catch((e) => this.handle(e));
          }
        }),
    );
  }
  async action(key, btn) {
    if (key.startsWith('mode-')) return this.switchPanel(key.slice(5));
    switch (key) {
      case 'connect':
        return this.manage($('#nc-choice').value);
      case 'projects':
        return this.go('projects');
      case 'manage':
        return this.manage(this.id);
      case 'memory':
        return memoryView(this);
      case 'vault':
        return nativeGuide(this);
      case 'refresh':
        await this.configure();
        await this.refresh(null);
        return this.paint();
      case 'new':
        return newNote(this.ctx, this.id);
      case 'settings':
        return settings(this);
      case 'references':
        return references(this);
      case 'box':
        return mailbox(this);
      case 'recall':
        return recall(this);
      case 'search':
        return quickSearch(this);
      case 'follow':
        if (this.box.active) return this.openNote(this.box.active.file, this.box.active.projectId);
        return;
    }
    if (key.startsWith('n-')) return noteAction(this, key, btn);
  }
}
