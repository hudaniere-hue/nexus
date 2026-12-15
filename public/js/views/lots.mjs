import { api } from '../api.mjs';
import { escapeHtml } from '../markdown.mjs';
import { hydrateIcons } from '../icons.mjs';
import { formatClock } from '../format.mjs';
import { EFFORT_ORDER, EFFORT_SHORT } from '../models.mjs';

/**
 * Page « Lots » (vague 4 de l'audit, fiche C1) : le registre des lots préparés pour l'appli Gemini.
 * NEXUS n'envoie rien dans l'appli Gemini : c'est toujours toi qui envoies, et tu le dis ici d'un clic.
 * Rien n'est modifié dans Google Drive ; la réponse déposée est rangée dans les données de NEXUS.
 */

const STATUS = {
  'a-classer': ['à classer', 'badge-muted'],
  prepare: ['à envoyer', 'badge-amber'],
  envoye: ['envoyé, réponse attendue', 'badge-cyan'],
  recu: ['réponse à vérifier', 'badge-violet'],
  verifie: ['vérifié', 'badge-ok'],
  integre: ['intégré', 'badge-ok'],
};
const STEPS = [['prepare', 'préparé'], ['envoye', 'envoyé'], ['recu', 'réponse reçue'], ['verifie', 'vérifié'], ['integre', 'intégré']];
const FILTERS = [['tous', 'Tous'], ['prepare', 'À envoyer'], ['envoye', 'Envoyés, réponse attendue'], ['recu', 'Réponse à vérifier'], ['verifie', 'Vérifiés'], ['integre', 'Intégrés'], ['a-classer', 'À classer']];
const BY = { 'claude-code': 'Claude Code', utilisateur: 'toi', nexus: 'NEXUS' };

const content = (l) => (l.kind === 'images' ? `${l.images} image${l.images > 1 ? 's' : ''}${l.packets ? `, ${l.packets} paquet${l.packets > 1 ? 's' : ''}` : ''}` : 'texte');
const dateOf = (iso) => new Date(iso).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });

function stateText(l) {
  const [label] = STATUS[l.status] || STATUS['a-classer'];
  const last = (l.history || []).filter((h) => h.status === l.status).pop();
  const sent = l.status === 'envoye' && l.packets > 1 ? ` · ${l.packetsSent?.length || 0} paquet${(l.packetsSent?.length || 0) > 1 ? 's' : ''} sur ${l.packets}` : '';
  return `${label}${last && l.status !== 'a-classer' && l.status !== 'prepare' ? ` le ${dateOf(last.at)}` : ''}${sent}`;
}

export function renderLots(container, ctx) {
  const { ui } = ctx;
  if (!container.querySelector('#lots-page')) container.innerHTML = '<div class="card muted">Chargement…</div>';
  api.getLots().then((data) => {
    if (!container.isConnected || ctx.activeView?.() !== 'lots') return;
    ui.lots = data;
    draw(container, ctx);
  }).catch((err) => { container.innerHTML = `<div class="card">${escapeHtml(err.message)}</div>`; });
}

/** Contrôles à la réception de la dernière réponse déposée (vague 5, C3), et « Faire vérifier par Claude ». */
function checksHtml(l) {
  const last = (l.reports || []).at(-1);
  if (!last) return '';
  const cls = { ok: 'badge-ok', attention: 'badge-amber', info: 'badge-muted' };
  const word = { ok: 'bon', attention: 'à regarder', info: 'à savoir' };
  const rows = (last.controles || []).map((c) => `
          <div class="lot-check" data-lot-check="${escapeHtml(c.id)}" data-etat="${escapeHtml(c.etat)}"><span class="badge ${cls[c.etat] || 'badge-muted'}">${word[c.etat] || escapeHtml(c.etat)}</span><div><strong>${escapeHtml(c.label)}</strong><p class="lot-small">${escapeHtml(c.detail)}</p></div></div>`).join('');
  return `
        <div class="lot-checks" id="lot-checks">
          <h3>Contrôles à la réception <span class="muted lot-small">(${escapeHtml(String(last.path).split(/[\\/]/).pop())})</span></h3>
          ${rows || '<p class="muted lot-small" style="margin:0">Cette réponse a été déposée avant la version 1.6 : elle n’a pas encore été contrôlée.</p>'}
          <div class="flex-gap" style="flex-wrap:wrap">
            <button class="btn btn-ghost btn-sm" type="button" id="lot-recheck">${rows ? 'Relancer les contrôles' : 'Lancer les contrôles'}</button>
            <select id="lot-verify-effort" aria-label="Effort de Claude pour la vérification" style="width:auto">${EFFORT_ORDER.map((e) => `<option value="${e}" ${e === 'medium' ? 'selected' : ''}>Effort : ${EFFORT_SHORT[e].toLowerCase()}</option>`).join('')}</select>
            <button class="btn btn-primary btn-sm" type="button" id="lot-verify">Faire vérifier par Claude</button>
            ${l.verifyThreadId ? '<button class="btn btn-ghost btn-sm" type="button" id="lot-verify-open">Ouvrir la vérification</button>' : ''}
          </div>
          <p class="muted lot-small" style="margin:0">Les contrôles préviennent, ils ne bloquent rien. « Faire vérifier par Claude » ouvre une conversation avec Claude (lecture seule), la réponse et la consigne en fichiers joints. C’est toi qui passes ensuite le lot à « vérifié ».</p>
        </div>`;
}

function detailHtml(ctx, l) {
  const { state, ui } = ctx;
  const [label, cls] = STATUS[l.status] || STATUS['a-classer'];
  const idx = STEPS.findIndex(([s]) => s === l.status);
  const project = state.projects.find((p) => p.id === l.projectId);
  const first = (l.history || [])[0];
  const sent = new Set(l.packetsSent || []);
  const toSend = l.status === 'prepare' || l.status === 'a-classer' || l.status === 'envoye';
  const reportName = `${new Date().toISOString().slice(0, 10)}_${l.id}-rapport.md`;
  return `
    <section class="card lot-detail" id="lot-detail">
      <div class="card-header">
        <h2 class="card-title"><button class="btn btn-ghost btn-sm mobile-only" type="button" id="lot-back">← Lots</button>Lot ${escapeHtml(l.id)} : ${escapeHtml(l.title)}</h2>
        <div class="flex-gap">
          <button class="btn btn-ghost btn-sm" type="button" id="lot-open-apercu" title="Ouvrir ce lot dans le panneau Aperçu à droite de l’Atelier T3"><span class="icon-slot" data-icon="eye"></span> Dans Aperçu (T3)</button>
          <span class="badge ${cls}">${label}</span>
        </div>
      </div>
      <div class="lot-steps" aria-label="Avancement">${STEPS.map(([s, name], i) => `<span class="lot-step ${i < idx ? 'done' : i === idx ? 'now' : ''}">${name}</span>`).join('')}</div>
      <p class="muted lot-small">${[
        first ? `${first.status === 'a-classer' ? 'Trouvé dans Google Drive' : 'Inscrit'} le ${dateOf(first.at)}${first.by && first.by !== 'nexus' ? ` par ${BY[first.by] || first.by}` : ''}` : '',
        project ? `projet : ${escapeHtml(project.name)}` : 'aucun projet',
        l.leadId ? `piste liée : « ${escapeHtml(l.leadId)} »` : '',
        escapeHtml(content(l)),
      ].filter(Boolean).join(' · ')}</p>
      ${l.missing ? '<p style="color:var(--amber);margin:0">Dossier introuvable dans Google Drive : supprimé, renommé, ou Google Drive pour ordinateur n’est pas lancé.</p>' : ''}

      ${toSend ? `
      <div class="lot-block">
        <h3>À faire, dans l’ordre</h3>
        <ol>
          <li>Ouvre l’appli Gemini (jamais Gemini dans Google Drive pour une recherche).</li>
          <li>Copie la consigne et colle-la.</li>
          <li>${l.packets > 1 ? `Joins le paquet 1${l.packetImages?.[0] ? ` (${l.packetImages[0]} images)` : ''}, envoie, puis continue avec les suivants en cochant ci-dessous.` : 'Joins les fichiers du dossier et envoie.'}</li>
        </ol>
        <div class="flex-gap" style="flex-wrap:wrap">
          <button class="btn btn-primary btn-sm" type="button" id="lot-copy" ${l.consigne ? '' : 'disabled title="Ce lot n’a ni consigne.md ni prompt.md"'}><span class="icon-slot" data-icon="copy"></span> Copier la consigne</button>
          ${l.kind === 'images' && l.packets <= 1 ? `<button class="btn btn-primary btn-sm" type="button" data-lot-copy-pkt="1" title="Place les images dans le presse-papiers Windows pour faire Ctrl+V dans l’appli Gemini"><span class="icon-slot" data-icon="copy"></span> Copier les ${l.images} image${l.images > 1 ? 's' : ''} (Ctrl+V)</button>` : ''}
          <button class="btn btn-ghost btn-sm" type="button" id="lot-open"><span class="icon-slot" data-icon="folder"></span> Ouvrir le dossier</button>
        </div>
        <p class="muted lot-small">Dossier : <span class="mono">${escapeHtml(l.folder)}</span></p>
        ${l.packets > 1 ? `
        <h3>Paquets à envoyer</h3>
        <div class="list-stack" role="group" aria-label="Paquets envoyés">
          ${Array.from({ length: l.packets }, (_, i) => i + 1).map((n) => {
            const count = l.packetImages?.[n - 1];
            return `<div class="lot-packet-row ${sent.has(n) ? 'sent' : ''}">
              <label class="ap-lot-pkt-left"><input type="checkbox" data-lot-packet="${n}" ${sent.has(n) ? 'checked' : ''}> <span>Paquet ${n}</span>${count ? ` <span class="muted" style="font-weight:400">(${count} images)</span>` : ''}</label>
              <div class="flex-gap">
                <button class="btn btn-primary btn-sm" type="button" data-lot-copy-pkt="${n}" title="Place les fichiers du paquet ${n} dans le presse-papiers Windows (Ctrl+V dans Gemini)"><span class="icon-slot" data-icon="copy"></span> Copier${count ? ` les ${count} images` : ''}</button>
                <button class="btn btn-ghost btn-sm" type="button" data-lot-open-pkt="${n}" title="Ouvrir le paquet ${n} dans l’Explorateur"><span class="icon-slot" data-icon="folder"></span></button>
              </div>
            </div>`;
          }).join('')}
        </div>` : ''}
        ${l.status !== 'envoye' ? '<div><button class="btn btn-amber btn-sm" type="button" id="lot-all-sent">Tout est envoyé</button></div>' : ''}
      </div>` : ''}

      <div class="lot-block">
        <h3>Réponse de Gemini</h3>
        ${(l.reports || []).length ? `<p class="lot-small" style="margin:0">Déjà déposé : ${l.reports.map((r) => `<span class="mono">${escapeHtml(String(r.path).split(/[\\/]/).pop())}</span> (${dateOf(r.at)})`).join(', ')}.</p>` : ''}
        <textarea id="lot-report" style="min-height:90px" placeholder="Colle ici la réponse de Gemini, ou choisis le fichier de réponse.">${escapeHtml(ui.lotReport?.id === l.id ? ui.lotReport.text : '')}</textarea>
        <div class="flex-gap" style="flex-wrap:wrap">
          <input type="file" id="lot-report-file" accept=".md,.txt,.markdown,text/plain,text/markdown" class="lot-file">
          <button class="btn btn-primary btn-sm" type="button" id="lot-report-save">Ranger la réponse</button>
        </div>
        <p class="muted lot-small">Elle sera rangée dans les données de NEXUS sous le nom <span class="mono">${escapeHtml(reportName)}</span>, sans toucher au projet ni à Google Drive. Le lot passera à « réponse à vérifier ».</p>
        ${checksHtml(l)}
      </div>

      <div class="lot-block">
        <h3>État et notes</h3>
        <div class="form-row">
          <div class="field"><label for="lot-status">État</label>
            <select id="lot-status">${Object.entries(STATUS).map(([s, [name]]) => `<option value="${s}" ${s === l.status ? 'selected' : ''}>${name}</option>`).join('')}</select></div>
          <div class="field"><label for="lot-project">Projet</label>
            <select id="lot-project"><option value="">Aucun</option>${state.projects.map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === l.projectId ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('')}</select></div>
        </div>
        <div class="field"><label for="lot-notes">Notes (où reprendre, ce qui manque…)</label><textarea id="lot-notes" style="min-height:60px">${escapeHtml(l.notes || '')}</textarea></div>
        <div><button class="btn btn-ghost btn-sm" type="button" id="lot-notes-save">Enregistrer les notes</button></div>
        ${(l.history || []).length > 1 ? `<p class="muted lot-small">Historique : ${l.history.map((h) => `${(STATUS[h.status] || [h.status])[0]} (${dateOf(h.at)}, ${BY[h.by] || h.by})`).join(' → ')}</p>` : ''}
      </div>
    </section>`;
}

/* ---------- « Préparer un lot » (version 1.8.0, fiche C2) ---------- */

const PREP_FIELDS = [
  ['source', 'Source', 'Fonds, cote, images, écriture… (ex. album de 1950, images 0002 à 0101)'],
  ['contexte', 'Contexte', 'Ce qu’on sait déjà (actes lus, familles, dates)'],
  ['cherche', 'Ce que tu cherches (obligatoire)', 'Ce que Gemini doit trouver dans ces images'],
  ['format', 'Format', 'Comment rendre le relevé (un acte par ligne, tableau…)'],
  ['synthese', 'Synthèse finale', 'Ce que la synthèse doit dire à la fin'],
  ['regles', 'Règles', 'Vide : les règles par défaut (ne rien inventer, [illisible], distinguer lu et déduit, tout le lot, en français)'],
];
const isRemote = () => /\.ts\.net$/i.test(location.hostname);

function newPrep(lots, projectId = '') {
  return { id: '', titre: '', projectId, sourceDir: '', parPaquet: 10, consigne: Object.fromEntries(PREP_FIELDS.map(([k]) => [k, ''])), preview: null, previewKey: '', busy: false };
}
const prepKey = (d) => JSON.stringify([d.id, d.titre, d.projectId, d.sourceDir, d.parPaquet, d.consigne]);
const sizeOf = (o) => (o < 1024 * 1024 ? `${Math.round(o / 1024)} Ko` : `${(o / 1024 / 1024).toFixed(1).replace('.', ',')} Mo`);
/** Dernier lot préparé par NEXUS pour ce projet : sa consigne peut être reprise. */
const lastPrepared = (lots, projectId) => lots.filter((l) => projectId && l.projectId === projectId && l.prep?.consigne).sort((x, y) => String(y.createdAt).localeCompare(String(x.createdAt)))[0] || null;

function prepHtml(ctx, d, lots) {
  const prev = lastPrepared(lots, d.projectId);
  const pv = d.preview;
  const fresh = pv && d.previewKey === prepKey(d);
  return `
    <section class="card lot-detail lp-form" id="lot-prep">
      <div class="card-header" style="margin-bottom:0">
        <h2 class="card-title"><button class="btn btn-ghost btn-sm mobile-only" type="button" id="lp-back">← Lots</button>Préparer un lot</h2>
      </div>
      <p class="muted lot-small" style="margin:0">NEXUS crée le dossier du lot dans le dossier des lots (Google Drive), y COPIE les images par paquets et écrit la consigne, puis l’inscrit « à envoyer ». Il ne supprime ni ne remplace jamais rien : si le dossier existe déjà, il refuse. Commence par « Voir ce qui sera créé ».</p>
      <div class="form-row-3">
        <div class="field"><label for="lp-id">Identifiant</label><input type="text" id="lp-id" value="${escapeHtml(d.id)}" placeholder="ex. MA2" maxlength="40"></div>
        <div class="field" style="grid-column:span 2"><label for="lp-titre">Titre</label><input type="text" id="lp-titre" value="${escapeHtml(d.titre)}" placeholder="ex. Album de 1950" maxlength="160"></div>
      </div>
      <div class="form-row-3">
        <div class="field"><label for="lp-project">Projet</label><select id="lp-project"><option value="">Aucun</option>${ctx.state.projects.map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === d.projectId ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('')}</select></div>
        <div class="field" style="grid-column:span 2"><label for="lp-source">Dossier des images sur ce PC <span class="muted" style="font-weight:400">(vide : lot « texte », consigne seule)</span></label><input type="text" id="lp-source" value="${escapeHtml(d.sourceDir)}" placeholder="ex. C:\\Photos\\a-relever"></div>
      </div>
      <div class="field" style="max-width:220px"><label for="lp-per">Images par paquet</label><input type="number" id="lp-per" min="1" max="50" value="${escapeHtml(String(d.parPaquet))}"></div>
      ${prev ? `<div><button class="btn btn-ghost btn-sm" type="button" id="lp-reuse">Reprendre la consigne du lot ${escapeHtml(prev.id)}</button></div>` : ''}
      ${PREP_FIELDS.map(([k, label, ph]) => `<div class="field"><label for="lp-f-${k}">${label}</label><textarea id="lp-f-${k}" data-lp-field="${k}" placeholder="${escapeHtml(ph)}">${escapeHtml(d.consigne[k] || '')}</textarea></div>`).join('')}
      <div class="flex-gap" style="flex-wrap:wrap">
        <button class="btn btn-ghost btn-sm" type="button" id="lp-preview" ${d.busy ? 'disabled' : ''}>Voir ce qui sera créé</button>
        <button class="btn btn-primary btn-sm" type="button" id="lp-create" ${d.busy || !fresh ? 'disabled title="Regarde d’abord ce qui sera créé (et refais-le après une modification)"' : ''}>Créer le lot</button>
        <button class="btn btn-ghost btn-sm" type="button" id="lp-cancel" ${d.busy ? 'disabled' : ''}>Annuler</button>
      </div>
      ${pv ? `
        <div class="lp-preview" id="lp-preview-box" style="display:grid;gap:0.5rem;${fresh ? '' : 'opacity:0.55'}">
          ${fresh ? '' : '<div style="color:var(--amber);font-size:0.8rem">Tu as modifié quelque chose depuis : refais « Voir ce qui sera créé ».</div>'}
          <div style="font-size:0.82rem">Dossier : <span class="mono" style="word-break:break-all">${escapeHtml(pv.dossier)}</span></div>
          <div style="font-size:0.82rem">${pv.images ? `${pv.images} image${pv.images > 1 ? 's' : ''} en ${pv.paquets.length} paquet${pv.paquets.length > 1 ? 's' : ''}` : 'Lot « texte » : consigne seule'}</div>
          ${pv.paquets.length ? `<div class="lp-packets">${pv.paquets.map((x) => `<div><span class="mono">${escapeHtml(x.nom)}</span> · ${x.images.length} image${x.images.length > 1 ? 's' : ''} · ${sizeOf(x.octets)} <span class="muted">(${escapeHtml(x.images[0])} → ${escapeHtml(x.images[x.images.length - 1])})</span></div>`).join('')}</div>` : ''}
          ${pv.avertissements.length ? `<div class="cmd-preview" style="color:var(--amber);white-space:pre-wrap">${pv.avertissements.map((w) => `⚠ ${escapeHtml(w)}`).join('\n')}</div>` : ''}
          ${pv.confidentialite ? `<div class="cmd-preview" style="white-space:pre-wrap">${escapeHtml(pv.confidentialite.label || 'Contrôle')} :\n${escapeHtml(pv.confidentialite.output || '(aucune sortie)')}</div>` : ''}
          <label style="font-size:0.82rem">Consigne qui sera écrite (consigne.md)</label>
          <pre class="cmd-preview" id="lp-consigne" style="white-space:pre-wrap;max-height:320px;overflow:auto;margin:0">${escapeHtml(pv.consigne)}</pre>
        </div>` : ''}
    </section>`;
}

function bindPrep(container, ctx, redraw) {
  const { ui, notify } = ctx;
  const d = ui.lotPrep;
  const q = (s) => container.querySelector(s);
  const keep = () => {
    d.id = q('#lp-id').value.trim();
    d.titre = q('#lp-titre').value;
    d.projectId = q('#lp-project').value;
    d.sourceDir = q('#lp-source').value.trim();
    d.parPaquet = Number(q('#lp-per').value) || 10;
    container.querySelectorAll('[data-lp-field]').forEach((t) => { d.consigne[t.getAttribute('data-lp-field')] = t.value; });
  };
  container.querySelectorAll('#lot-prep input, #lot-prep textarea').forEach((el) => el.addEventListener('input', () => {
    const wasFresh = d.preview && d.previewKey === prepKey(d);
    keep();
    if (wasFresh && d.previewKey !== prepKey(d)) {
      q('#lp-create').disabled = true;
      q('#lp-preview-box')?.style.setProperty('opacity', '0.55');
    }
  }));
  q('#lp-project').addEventListener('change', () => { keep(); redraw(); });
  q('#lp-reuse')?.addEventListener('click', () => {
    keep();
    const prev = lastPrepared(ui.lots.lots, d.projectId);
    if (!prev) return;
    for (const [k] of PREP_FIELDS) if (k !== 'cherche') d.consigne[k] = prev.prep.consigne[k] || '';
    d.parPaquet = prev.prep.parPaquet || d.parPaquet;
    notify(`Consigne du lot ${prev.id} reprise (sauf « Ce que tu cherches »). Relis-la : la source et le contexte changent souvent.`, 'info');
    redraw();
  });
  const close = () => { ui.lotPrep = null; redraw(); };
  q('#lp-cancel').addEventListener('click', close);
  q('#lp-back')?.addEventListener('click', close);
  q('#lp-preview').addEventListener('click', async () => {
    keep();
    d.busy = true;
    redraw();
    try {
      d.preview = await api.prepareLot({ ...d, essai: true });
      d.previewKey = prepKey(d);
    } catch (err) {
      notify(err.message, 'err');
    }
    d.busy = false;
    redraw();
  });
  q('#lp-create').addEventListener('click', async () => {
    keep();
    if (!d.preview || d.previewKey !== prepKey(d)) return notify('Regarde d’abord ce qui sera créé.', 'err');
    d.busy = true;
    redraw();
    try {
      const res = await api.prepareLot({ ...d, essai: false });
      ui.lots = await api.getLots();
      ui.lotId = res.lot.id;
      ui.lotPrep = null;
      ctx.syncHash?.();
      notify(`Lot ${res.lot.id} créé dans le dossier des lots et inscrit « à envoyer ».`, 'ok');
    } catch (err) {
      notify(err.message, 'err');
      d.busy = false;
    }
    redraw();
  });
}

function draw(container, ctx) {
  const { ui, notify } = ctx;
  const data = ui.lots;
  const filter = ui.lotFilter || 'tous';
  const shown = data.lots.filter((l) => filter === 'tous' || l.status === filter);
  // Les lots à traiter d'abord : à envoyer, envoyés, à vérifier, à classer, puis le reste.
  const rank = { prepare: 0, envoye: 1, recu: 2, 'a-classer': 3, verifie: 4, integre: 5 };
  shown.sort((x, y) => (rank[x.status] ?? 9) - (rank[y.status] ?? 9) || x.id.localeCompare(y.id, 'fr', { numeric: true }));
  const current = ui.lotPrep ? null : data.lots.find((l) => l.id === ui.lotId) || null;

  container.innerHTML = `
    <div id="lots-page" class="home-page ${current || ui.lotPrep ? 'lot-open' : ''}">
      <section class="card lot-list">
        <div class="card-header" style="flex-wrap:wrap;gap:0.5rem">
          <h2 class="card-title" style="white-space:nowrap">Lots pour l’appli Gemini</h2>
          <span class="flex-gap" style="flex-wrap:wrap">
            ${isRemote() ? '' : '<button class="btn btn-primary btn-sm" type="button" id="lots-prepare" title="Créer un nouveau lot : consigne, paquets d’images, inscription"><span class="icon-slot" data-icon="plus"></span> Préparer un lot</button>'}
            <button class="btn btn-ghost btn-sm" type="button" id="lots-scan" title="Relit le dossier des lots dans Google Drive : inscrit les nouveaux dossiers, recompte les images"><span class="icon-slot" data-icon="refresh"></span> Relire le dossier</button>
          </span>
        </div>
        <p class="muted lot-small">Le quota de l’appli Gemini est à part : il ne touche pas celui de Gemini dans NEXUS, et plusieurs lots peuvent être envoyés en même temps. NEXUS n’envoie rien dans l’appli : c’est toi qui envoies, et tu le dis ici.</p>
        ${data.available ? '' : `<p style="color:var(--amber);margin:0" id="lots-absent">Dossier des lots introuvable (<span class="mono">${escapeHtml(data.root)}</span>) : Google Drive pour ordinateur n’est pas lancé sur ce PC. Le registre reste lisible.</p>`}
        <div class="choice-row lot-filters" role="group" aria-label="Filtrer les lots">
          ${FILTERS.filter(([key]) => key === 'tous' || data.counts[key] || key === filter).map(([key, name]) => `<button type="button" class="lot-chip ${filter === key ? 'active' : ''}" data-lot-filter="${key}" aria-pressed="${filter === key}">${name} : ${data.counts[key] ?? 0}</button>`).join('')}
        </div>
        ${shown.length ? `<div class="list-stack" id="lots-list">${shown.map((l) => `
          <button class="list-row" type="button" data-lot-id="${escapeHtml(l.id)}" style="text-align:left;cursor:pointer;${current?.id === l.id ? 'border-color:var(--cyan)' : ''}">
            <div class="list-row-main">
              <span class="list-row-title"><span class="mono">${escapeHtml(l.id)}</span> · ${escapeHtml(l.title)}</span>
              <span class="list-row-sub">${escapeHtml([ctx.state.projects.find((p) => p.id === l.projectId)?.name, content(l)].filter(Boolean).join(' · '))}</span>
            </div>
            <span class="badge ${(STATUS[l.status] || STATUS['a-classer'])[1]}">${escapeHtml(stateText(l))}</span>
          </button>`).join('')}</div>` : `<div class="empty-state" id="lots-list">${data.lots.length ? 'Aucun lot dans cet état.' : 'Aucun lot inscrit pour l’instant.'}</div>`}
      </section>
      ${ui.lotPrep ? prepHtml(ctx, ui.lotPrep, data.lots) : current ? detailHtml(ctx, current) : '<section class="card lot-detail muted" id="lot-detail-empty">Choisis un lot pour voir quoi faire.</section>'}
    </div>`;
  hydrateIcons(container);

  const redraw = () => draw(container, ctx);
  const apply = (res) => {
    const lot = res.lot || res;
    const i = data.lots.findIndex((l) => l.id === lot.id);
    if (i >= 0) data.lots[i] = lot;
    data.counts = Object.fromEntries([['tous', data.lots.length], ...Object.keys(STATUS).map((s) => [s, data.lots.filter((l) => l.status === s).length])]);
    redraw();
  };
  const save = async (payload, okMessage) => {
    try {
      apply(await api.updateLot(current.id, payload));
      if (okMessage) notify(okMessage, 'ok');
    } catch (err) {
      notify(err.message, 'err');
      redraw();
    }
  };

  container.querySelectorAll('[data-lot-filter]').forEach((b) => b.addEventListener('click', () => { ui.lotFilter = b.getAttribute('data-lot-filter'); redraw(); }));
  container.querySelectorAll('[data-lot-id]').forEach((b) => b.addEventListener('click', () => { ui.lotPrep = null; ui.lotId = b.getAttribute('data-lot-id'); ctx.syncHash?.(); redraw(); }));
  container.querySelector('#lots-prepare')?.addEventListener('click', () => {
    ui.lotPrep ||= newPrep(data.lots, current?.projectId || '');
    redraw();
  });
  if (ui.lotPrep) {
    bindPrep(container, ctx, redraw);
  }
  container.querySelector('#lots-scan').addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    try {
      const res = await api.scanLots();
      ui.lots = res;
      notify(res.added ? `${res.added} nouveau${res.added > 1 ? 'x' : ''} lot${res.added > 1 ? 's' : ''} inscrit${res.added > 1 ? 's' : ''} « à classer ».` : 'Dossier relu : rien de nouveau.', 'ok');
    } catch (err) {
      notify(err.message, 'err');
    }
    draw(container, ctx);
  });
  if (!current) return;

  container.querySelector('#lot-back')?.addEventListener('click', () => { ui.lotId = ''; ctx.syncHash?.(); redraw(); });
  container.querySelector('#lot-copy')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    try {
      const { text } = await api.getLotConsigne(current.id);
      await navigator.clipboard.writeText(text);
      notify('Consigne copiée : colle-la dans l’appli Gemini.', 'ok');
    } catch (err) {
      notify(err.name === 'NotAllowedError' ? 'Le navigateur a refusé de copier : ouvre le dossier et copie la consigne à la main.' : err.message, 'err');
    }
    btn.blur();
  });
  container.querySelector('#lot-open-apercu')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const created = await api.createApercu({ lotId: current.id, projectId: current.projectId || '', auteur: 'Toi' });
      ctx.openT3?.({ projectId: current.projectId || '', apercuId: created.id });
    } catch (err) {
      notify(err.message, 'err');
      btn.disabled = false;
    }
  });
  container.querySelector('#lot-open')?.addEventListener('click', async () => {
    try {
      await api.openLot(current.id);
      notify('Dossier ouvert dans l’Explorateur de ce PC.', 'info');
    } catch (err) {
      notify(err.message, 'err');
    }
  });
  container.querySelectorAll('[data-lot-copy-pkt]').forEach((btn) => btn.addEventListener('click', async () => {
    const n = Number(btn.getAttribute('data-lot-copy-pkt'));
    btn.disabled = true;
    try {
      const r = await api.copyLotImages(current.id, n);
      notify(`${r.copied} image${r.copied > 1 ? 's' : ''} (${r.nom}) copiée${r.copied > 1 ? 's' : ''} : fais Ctrl+V dans l’appli Gemini !`, 'ok');
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      btn.disabled = false;
    }
  }));
  container.querySelectorAll('[data-lot-open-pkt]').forEach((btn) => btn.addEventListener('click', async () => {
    const n = Number(btn.getAttribute('data-lot-open-pkt'));
    try {
      await api.openLot(current.id, n);
      notify(`Paquet ${n} ouvert dans l’Explorateur de ce PC.`, 'info');
    } catch (err) {
      notify(err.message, 'err');
    }
  }));
  container.querySelectorAll('[data-lot-packet]').forEach((box) => box.addEventListener('change', () => {
    const packetsSent = [...container.querySelectorAll('[data-lot-packet]')].filter((b) => b.checked).map((b) => Number(b.getAttribute('data-lot-packet')));
    // Premier paquet coché : le lot est en cours d'envoi. Tous cochés : rien de plus à faire, il attend la réponse.
    const status = packetsSent.length && ['a-classer', 'prepare'].includes(current.status) ? { status: 'envoye' } : {};
    save({ packetsSent, ...status });
  }));
  container.querySelector('#lot-all-sent')?.addEventListener('click', () => save({ status: 'envoye', packetsSent: Array.from({ length: current.packets || 0 }, (_, i) => i + 1) }, 'Lot noté « envoyé ».'));
  container.querySelector('#lot-status').addEventListener('change', (e) => save({ status: e.target.value }));
  container.querySelector('#lot-project').addEventListener('change', (e) => save({ projectId: e.target.value }));
  container.querySelector('#lot-notes-save').addEventListener('click', () => save({ notes: container.querySelector('#lot-notes').value }, 'Notes enregistrées.'));
  // Contrôles à la réception et vérification par Claude (vague 5, C3).
  container.querySelector('#lot-recheck')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await api.recheckLot(current.id);
      const n = res.controles.filter((c) => c.etat === 'attention').length;
      notify(n ? `Contrôles refaits : ${n} point${n > 1 ? 's' : ''} à regarder.` : 'Contrôles refaits : rien à signaler.', n ? 'info' : 'ok');
      apply(res);
    } catch (err) {
      notify(err.message, 'err');
      btn.disabled = false;
    }
  });
  const openVerification = (threadId) => { ui.threadId = threadId; ui.threadScrollEnd = true; ctx.navigate('threads'); };
  container.querySelector('#lot-verify')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await api.verifyLot(current.id, { effort: container.querySelector('#lot-verify-effort').value });
      const i = data.lots.findIndex((l) => l.id === res.lot.id);
      if (i >= 0) data.lots[i] = res.lot;
      notify(res.duplicate ? 'Cette réponse est déjà en cours de vérification : la conversation est rouverte.' : 'Claude vérifie la réponse : la conversation est ouverte.', 'ok');
      openVerification(res.threadId);
    } catch (err) {
      notify(err.message, 'err');
      btn.disabled = false;
    }
  });
  container.querySelector('#lot-verify-open')?.addEventListener('click', () => openVerification(current.verifyThreadId));
  const report = container.querySelector('#lot-report');
  report.addEventListener('input', () => { ui.lotReport = { id: current.id, text: report.value }; });
  container.querySelector('#lot-report-file').addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    if (f.size > 4 * 1024 * 1024) return notify('Fichier trop gros (4 Mo au plus) : c’est un fichier de texte qui est attendu.', 'err');
    report.value = await f.text();
    ui.lotReport = { id: current.id, text: report.value };
    notify(`« ${f.name} » lu : clique sur « Ranger la réponse ».`, 'info');
  });
  container.querySelector('#lot-report-save').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await api.saveLotReport(current.id, { text: report.value });
      ui.lotReport = null;
      notify(`Réponse rangée : ${String(res.file).split(/[\\/]/).pop()} (${formatClock(new Date().toISOString())}).`, 'ok');
      apply(res);
    } catch (err) {
      notify(err.message, 'err');
      btn.disabled = false;
    }
  });
}
