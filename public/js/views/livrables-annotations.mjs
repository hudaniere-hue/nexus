import { escapeHtml as esc } from '../markdown.mjs';
import { api } from '../api.mjs';
import { declarerTextes } from '../texte-en-attente.mjs';
import { garder, retrouverTous } from '../brouillons-gardes.mjs';
import { activerZone, montrerZone } from '../livrables-rendu.mjs';
import { preparerCorrections, libelleZone } from './livrables-actions.mjs';

const $ = id => document.getElementById(id);
const node = () => $('ap-note-input');

// Un brouillon distinct par version, gardé dans ce navigateur.
// Les annotations ne sont envoyées au serveur qu'au clic sur Enregistrer.
export function annotations(state, onChange, onToggle) {
  const drafts = new Map(retrouverTous('remarque')), pending = new Set();
  let zone = null, removeZone = null, replacer = null, generation = 0;
  declarerTextes(() => (drafts.size || node()?.value?.trim() ? ['une remarque sur un livrable'] : []));
  garder('remarque', () => {
    const tenus = new Map(drafts);
    if (state.activeId) tenus.set(state.activeId, node()?.value?.trim() || state.noteQuote || zone ? { text:node()?.value || '', quote:state.noteQuote || '', zone } : null);
    return tenus;
  });
  const notify = (s,type) => state.ctx?.notify(s,type);
  const isCurrent = doc => state.activeId === doc.id && state.activeDoc?.id === doc.id;
  const clearZone = () => {
    const cancel = removeZone;
    removeZone = null;
    cancel?.();
  };
  function switchDraft(nextId) {
    generation++;
    const old = state.activeId;
    if (old) {
      if (node().value || state.noteQuote || zone) drafts.set(old, { text:node().value, quote:state.noteQuote, zone });
      else drafts.delete(old);
    }
    clearZone();
    replacer = null;
    const draft = drafts.get(nextId);
    node().value = draft?.text || '';
    zone = draft?.zone || null;
    state.noteQuote = draft?.quote || '';
    state.notesOpen = Boolean(draft);
  }
  function show() {
    const d = state.activeDoc;
    const count = d?.notes?.length || 0;
    const open = d?.notes.filter(n => n.statut !== 'traitee').length || 0;
    const drawer = $('ap-notes-drawer');
    drawer.hidden = !d || !state.notesOpen || Boolean(state.comparing);
    $('t3-apercu-panel').classList.toggle('lv-annotating', !drawer.hidden);
    $('ap-notes-btn').classList.toggle('active', !drawer.hidden);
    $('ap-notes-btn').classList.toggle('ux-decision', !open && drawer.hidden && !state.comparing);
    $('ap-note-save').classList.toggle('ux-decision', !open && !drawer.hidden);
    $('ap-notes-btn').setAttribute('aria-expanded',String(!drawer.hidden));
    $('ap-notes-btn').querySelector('[data-ap-notes-label]').textContent = count ? 'Annoter (' + count + ')' : 'Annoter';
    for (const id of ['lv-prepare','lv-corrections']) {
      const btn = $(id);
      btn.hidden = !open || Boolean(state.comparing) || (id === 'lv-corrections' && !drawer.hidden);
      btn.classList.toggle('ux-decision', !btn.hidden);
      btn.textContent = open > 1 ? 'Préparer les ' + open + ' corrections' : 'Préparer la correction';
    }
    if (drawer.hidden) return;
    $('ap-note-save').disabled = pending.has(d.id);
    $('lv-zone').hidden = !['html','image','svg'].includes(d.format);
    $('lv-quote').hidden = !['markdown','text','code'].includes(d.format);
    $('ap-note-quote').hidden = !state.noteQuote && !zone;
    $('ap-note-quote-text').textContent = zone ? libelleZone(zone) : state.noteQuote;
    $('ap-notes-list').innerHTML = !count
      ? '<p class="lv-sub">Sélectionne un passage, repère une zone sur un visuel ou écris une remarque générale.</p>'
      : d.notes.map(n => {
        const done = n.statut === 'traitee';
        return '<article class="ap-note-item' + (done ? ' lv-done' : '') + '" data-id="' + esc(n.id) + '">' +
          '<div class="ap-note-item-top"><strong>' + esc(n.auteur || 'Toi') + (n.provenance ? ' · de V' + Number(n.provenance.revision) : '') +
          '</strong><span>' + (n.aReplacer ? 'Repère à vérifier' : done ? 'Traitée' : 'Ouverte') + '</span></div>' +
          (n.extrait ? '<blockquote>' + esc(n.extrait) + '</blockquote>' : '') +
          '<div class="lv-note-text">' + esc(n.texte) + '</div><div class="lv-note-actions">' +
          (n.zone || n.extrait ? '<button data-job="anchor">Repérer</button>' : '') +
          ((n.zone || n.extrait) && d.format !== 'lot' ? '<button data-job="move">Replacer</button>' : '') +
          '<button data-job="status">' + (done ? 'Rouvrir' : 'Marquer traitée') + '</button>' +
          '<button data-job="copy">Copier</button><button data-job="delete">Supprimer</button></div></article>';
      }).join('');
  }

  function selected() {
    const s = state.controller?.getSelectionText?.()?.trim() || '';
    if (s.length > 600) notify('L’extrait est limité aux 600 premiers caractères.', 'info');
    return s.slice(0,600);
  }
  const quote = () => {
    const text = selected();
    if (!text) { notify('Sélectionne un passage du document.', 'info'); return; }
    zone = null;
    state.noteQuote = text;
    show();
  };
  async function reanchor(d,n,payload) {
    const result = await api.updateApercuNote(d.id,n.id,{...payload,version:d.majLe});
    onChange(result);
  }
  function chooseZone(note) {
    const d = state.activeDoc;
    if (!d || state.comparing) return;
    clearZone();
    replacer = note;
    const ticket = generation;
    const host = $('ap-stage');
    removeZone = activerZone(host, area => {
      if (ticket !== generation || !area || !isCurrent(d)) return;
      if (replacer) {
        const n = replacer;
        replacer = null;
        reanchor(d, n, {zone:area}).catch(e => notify(e.message,'err'));
        return;
      }
      zone = area;
      state.noteQuote = '';
      show();
      node().focus();
    });
  }
  async function save() {
    const d = state.activeDoc;
    if (!d || pending.has(d.id)) return;
    const text = node().value, excerpt = state.noteQuote, area = zone;
    if (!text.trim()) { node().focus(); return; }
    const ticket = generation;
    pending.add(d.id);
    show();
    try {
      const res = await api.addApercuNote(d.id,{texte:text, extrait:excerpt, zone:area, auteur:'Toi'});
      const old = drafts.get(d.id);
      if (old?.text === text && old.quote === excerpt && old.zone === area) drafts.delete(d.id);
      if (isCurrent(d) && ticket === generation && node().value === text && state.noteQuote === excerpt && zone === area) {
        node().value = '';
        state.noteQuote = '';
        zone = null;
        clearZone();
      }
      onChange(res.apercu);
      notify('Annotation enregistrée sur « ' + d.titre + ' » · V' + d.revision + '.', 'ok');
    } catch (e) { notify(e.message,'err'); }
    finally { pending.delete(d.id); if (isCurrent(d)) show(); }
  }

  async function perform(btn) {
    const d = state.activeDoc;
    const n = d?.notes.find(n => n.id === btn.closest('[data-id]')?.dataset.id);
    if (!n) return;
    switch (btn.dataset.job) {
      case 'delete':
        if (confirm('Supprimer cette annotation de la version V' + d.revision + ' ?')) onChange(await api.deleteApercuNote(d.id,n.id,d.majLe));
        break;
      case 'status':
        onChange(await api.updateApercuNote(d.id,n.id,{version:d.majLe,statut:n.statut === 'traitee' ? 'ouverte' : 'traitee'}));
        break;
      case 'copy':
        await copy(d,n.texte,n.extrait,n.zone);
        break;
      case 'move':
        if (!$('lv-zone').hidden) chooseZone(n);
        else {
          const s = selected();
          if (!s) throw Error('Sélectionne un nouveau passage dans cette version, puis clique sur Replacer.');
          await reanchor(d,n,{extrait:s});
        }
        break;
      case 'anchor':
        if (n.zone && !$('lv-zone').hidden) {
          clearZone();
          removeZone = montrerZone($('ap-stage'),n.zone);
        } else if (n.extrait && state.controller?.search) {
          if (!$('ap-search-btn').hidden && !state.searchOpen) $('ap-search-btn').click();
          const search = $('ap-search-input');
          search.value = n.extrait;
          search.dispatchEvent(new Event('input'));
          if (!state.searchHits.length) notify('Passage introuvable. Tu peux replacer cette annotation.', 'info');
        } else notify('Ce repère correspond à une autre version.', 'info');
    }
  }
  async function copy(d, texte, extrait, area) {
    const value = ['Retour sur « ' + d.titre + ' » · V' + d.revision, extrait && '> ' + extrait,
      area && libelleZone(area), texte].filter(Boolean).join('\n');
    await navigator.clipboard.writeText(value);
    notify('Annotation copiée.', 'ok');
  }

  function toggle(open, restoreFocus = true) {
    if (!state.activeDoc || state.comparing) return;
    if (open) {
      const s = selected();
      if (s && !zone) state.noteQuote = s;
    } else clearZone();
    state.notesOpen = open;
    show();
    onToggle?.(open);
    if (open) node().focus();
    else if (restoreFocus) $('ap-notes-btn').focus({ preventScroll:true });
  }
  $('ap-notes-btn').onclick = () => toggle(!state.notesOpen);
  $('ap-notes-close').onclick = () => toggle(false);
  $('ap-note-quote-clear').onclick = () => { state.noteQuote = ''; zone = null; clearZone(); show(); };
  $('ap-note-save').onclick = save;
  $('ap-note-copy').onclick = () => {
    if (state.activeDoc && (node().value.trim() || zone || state.noteQuote)) {
      copy(state.activeDoc,node().value,state.noteQuote,zone).catch(e=>notify(e.message,'err'));
    } else node().focus();
  };
  $('ap-notes-list').onclick = ev => {
    const btn = ev.target.closest('[data-job]');
    if (btn) perform(btn).catch(e => notify(e.message,'err'));
  };
  $('lv-quote').onclick = quote;
  $('lv-zone').onclick = () => chooseZone(null);
  for (const id of ['lv-prepare','lv-corrections']) {
    $(id).onclick = () => { if (state.activeDoc) preparerCorrections(state.activeDoc,state.ctx); };
  }
  return { switchDraft, show, toggle, clearZone, busy: () => Boolean(node().value.trim() || state.noteQuote || zone || pending.size) };
}
