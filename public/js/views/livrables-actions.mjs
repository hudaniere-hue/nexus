import { api } from '../api.mjs';
import { escapeHtml as esc } from '../markdown.mjs';
import { cibleAtelier, insererBrouillon, capaciteAtelier } from '../atelier-pont.mjs';

export const nomProjet = (ctx, id) => id
  ? ctx.state?.projects?.find(p => p.id === id)?.name || 'Projet indisponible (' + id + ')'
  : 'Sans projet';

export const nomSource = o => ({
  t3: 'Atelier T3', nexus: 'Échanges IA', run: 'Historique', file: 'Fichier du projet', manual: 'Import',
})[o?.kind] || 'Import';

export function cibleSource(doc) {
  const o = doc?.origin;
  if (!o?.threadId) return null;
  return { kind: o.kind, projectId: doc.projectId || '', threadId: o.threadId,
    environmentId: o.environmentId || '', projetT3: o.projetT3 || '' };
}

export function correspond(target, source) {
  return Boolean(target?.projectId && source?.threadId && target.threadId === source.threadId
    && target.projectId === source.projectId && (target.environmentId || '') === (source.environmentId || '')
    && (!source.projetT3 || source.projetT3 === target.projetT3));
}

// Une source décrit un résultat déjà choisi par la personne. Pas de lecture de chemin dans un message.
export function publication(args) {
  const { projectId = '', threadId, runId, environmentId, messageId, attachmentId, slot, projetT3 } = args;
  const kind = args.kind || (threadId ? 'nexus' : runId ? 'run' : 'manual');
  return {
    projectId, titre: args.titre || 'Réponse IA', auteur: args.auteur || nomSource({kind}),
    format: args.format || 'markdown', contenu: args.contenu, epingle: true,
    sourcePath: args.sourcePath || (attachmentId ? args.titre : '') || '',
    origin: { kind, threadId, runId, environmentId, messageId, attachmentId, slot, projetT3 },
  };
}

export async function dernierResultat(target) {
  if (!target?.threadId) throw Error('Sélectionne un fil de discussion.');
  if (target.kind === 't3') {
    const r = await api.t3Reponse(target);
    if (!correspond(r, target) || !r.texte?.trim()) {
      throw Error('La réponse ne correspond plus au fil choisi.');
    }
    return publication({ ...target, projetT3:r.projetT3, titre:r.titre, runId:r.runId, contenu:r.texte });
  }
  const fil = await api.getThread(target.threadId);
  if (fil.id !== target.threadId || (fil.projectId || '') !== target.projectId) throw Error('Vérifie le projet du fil.');
  const msg = [...fil.messages].reverse().find(m => ['a','b'].includes(m.author) && m.text?.trim()
    && !['running','queued','error','cancelled','skipped'].includes(m.status));
  if (!msg) throw Error('Ce fil n’a pas encore de réponse disponible.');
  let texte = msg.text;
  if (msg.answerEnd > texte.length) {
    const r = await api.getRun(msg.runId);
    const entry = r?.entries?.[0];
    if (r.threadId !== fil.id || (r.projectId || '') !== target.projectId || (r.messageId && r.messageId !== msg.id)
      || (entry?.answerEnd ?? entry?.stdout?.length) !== msg.answerEnd || !entry?.stdout?.startsWith(texte) || entry.stdout.length < msg.answerEnd) {
      throw Error('La réponse complète est indisponible.');
    }
    texte = entry.stdout;
  }
  texte = texte.slice(0, msg.answerEnd ?? texte.length);
  if (!texte.trim()) throw Error('Ouvre le fichier produit directement depuis la réponse.');
  return publication({ ...target, titre: fil.title, messageId: msg.id, runId: msg.runId,
    slot: msg.author.toUpperCase(), contenu: texte, auteur: fil.participants?.[msg.author]?.agent || 'IA' });
}

export async function fichierLocal(file) {
  const ext = file.name.split('.').pop().toLowerCase();
  const image = ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext);
  const supported = 'md markdown txt log html htm csv svg json js mjs cjs ts tsx jsx py ps1 css yml yaml xml toml sql sh bat ini'.split(' ');
  if (!image && !supported.includes(ext)) throw Error('Format non pris en charge. Choisis un rapport, du code ou une image.');
  if (!file.size || file.size > (image ? 15 : 4) * 1024 * 1024) throw Error('Fichier vide ou trop volumineux (4 Mio de texte ou 15 Mio d’image).');
  const data = { titre: file.name.replace(/\.[^.]+$/, ''), sourcePath: file.name, auteur: 'Toi' };
  if (image) {
    const contenuB64 = await new Promise((ok, fail) => {
      const reader = new FileReader();
      reader.onload = () => ok(String(reader.result).split(',')[1]);
      reader.onerror = reader.onabort = () => fail(Error('Lecture du fichier interrompue.'));
      reader.readAsDataURL(file);
    });
    return { ...data, contenuB64, format:'image' };
  }
  const contenu = await file.text();
  if (contenu.includes('\0')) throw Error('Ce fichier contient des données binaires.');
  return { ...data, contenu };
}

export function libelleZone(zone) {
  const pct = n => Math.round(n * 100) + ' %';
  return 'Zone à ' + pct(zone.x) + ' de la gauche et ' + pct(zone.y) + ' du haut · ' + pct(zone.w) + ' × ' + pct(zone.h);
}

export function texteCorrections(doc, notes) {
  return [
    'Corrections proposées pour « ' + doc.titre + ' » · V' + doc.revision + ' (' + doc.id + ')',
    ...notes.map((n,i) => [
      (i+1) + '. ' + n.texte,
      n.extrait ? '> ' + n.extrait.replace(/\n/g, '\n> ') : '',
      n.zone ? libelleZone(n.zone) : '',
      n.aReplacer ? 'Repère à vérifier sur cette version.' : '',
    ].filter(Boolean).join('\n')),
    'Prépare une nouvelle version en gardant la précédente. Identifiant de la version de départ : ' + doc.id + '.',
  ].join('\n\n');
}

function modal(titre, html) {
  const el = document.createElement('dialog');
  el.className = 'lv-dialog';
  const heading = document.createElement('h2');
  heading.textContent = titre;
  const body = document.createElement('div');
  body.className = 'lv-dialog-body';
  body.innerHTML = html;
  const error = document.createElement('p');
  error.role = 'alert';
  error.className = 'lv-error';
  error.hidden = true;
  const close = document.createElement('button');
  close.className = 'ap-icon-btn ap-only-icon';
  close.type = 'button';
  close.textContent = '×';
  close.setAttribute('aria-label','Fermer');
  close.addEventListener('click', () => el.close());
  const top = document.createElement('div');
  top.className = 'flex-between';
  top.append(heading, close);
  el.setAttribute('aria-label',titre);
  el.append(top, body, error);
  document.body.append(el);
  el.addEventListener('close', () => el.remove(), {once:true});
  el.showModal();
  const select = s => body.querySelector(s);
  function action(s, fn) {
    const btn = select(s);
    if (!btn) return;
    btn.addEventListener('click', async () => {
      error.hidden = true;
      btn.disabled = true;
      try { await fn(btn); }
      catch (err) {
        error.textContent = err.message || 'Action impossible.';
        error.hidden = false;
      } finally { btn.disabled = false; }
    });
  }
  return { el, select, action };
}

export function classerLivrable(doc, ctx, accepter) {
  const projets = ctx.state.projects.filter(p => !p.nodeId || p.nodeId === 'local');
  if (!projets.length) return ctx.notify('Ajoute un projet local depuis Projets pour classer ce livrable.', 'info');
  const { el, select, action } = modal('Classer dans un projet',
    '<p><strong>' + esc(doc.titre) + '</strong> et toutes ses versions seront rattachés au projet choisi.</p>' +
    '<label>Projet de destination<select><option value="">Choisir un projet…</option>' +
    projets.map(p => '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>').join('') +
    '</select></label><p class="lv-sub">Aucune note ne sera créée et aucun fichier du projet ne sera modifié.</p>' +
    '<div class="lv-actions"><button class="btn btn-primary" data-assign>Classer</button></div>');
  action('[data-assign]', async () => {
    const projectId = select('select').value;
    if (!projectId) throw Error('Choisis le projet de destination.');
    const item = await api.updateApercu(doc.id, { projectId, version:doc.majLe });
    el.close();
    accepter(item);
    ctx.notify('Livrable classé dans « ' + nomProjet(ctx,projectId) + ' ».','ok');
  });
}

export async function ouvrirSource(doc, ctx, toujoursActif = () => true) {
  const o = doc.origin;
  if (o.kind === 't3') {
    const [list, etat] = await Promise.all([api.t3Fils(doc.projectId),api.t3Etat()]);
    if (!toujoursActif()) return;
    const fil = list.find(f => f.id === o.threadId && f.projetId === doc.projectId);
    if (!fil?.page || (o.environmentId && o.environmentId !== etat.environmentId)) {
      throw Error('Fil T3 indisponible dans cet environnement. Le livrable reste accessible.');
    }
    return ctx.openT3({ projectId: doc.projectId, threadUrl: fil.page });
  }
  if (o.kind === 'nexus') {
    const fil = await api.getThread(o.threadId);
    if (!toujoursActif()) return;
    if (fil.id !== o.threadId || (fil.projectId || '') !== doc.projectId) throw Error('Le fil ne correspond plus à ce projet.');
    ctx.ui.livrableMessageId = o.messageId || '';
    ctx.ui.livrableRunId = o.runId || '';
    return ctx.openThread(o.threadId);
  }
  if (o.kind === 'run') {
    ctx.ui.livrableRunId = o.runId;
    return ctx.openRunInHistory(o.runId);
  }
  if (o.kind === 'file') {
    if (!ctx.state.projects.some(p => p.id === doc.projectId)) throw Error('Ce projet n’est plus relié.');
    ctx.ui.selectedProjectId = doc.projectId;
    ctx.ui.livrableSection = 'documents';
    ctx.navigate('projects');
  }
}

export function preparerCorrections(doc, ctx) {
  const notes = doc.notes.filter(n => n.statut !== 'traitee').reverse();
  if (!notes.length) return;
  const source = cibleSource(doc);
  const t3 = source?.kind === 't3';
  const nexus = source?.kind === 'nexus';
  const cible = [nomProjet(ctx,doc.projectId), nomSource(doc.origin), source?.threadId].filter(Boolean).join(' · ');
  const { el, select, action } = modal('Préparer mes corrections',
    '<p class="lv-sub">' + esc(cible) + '</p><fieldset><legend>Remarques à inclure</legend>' +
    notes.map((n,i) => '<label><input type="checkbox" checked value="' + i + '"><span>' + esc(n.texte) + '</span></label>').join('') +
    '</fieldset><label>Message à relire<textarea rows="9" spellcheck="true"></textarea></label>' +
    '<p class="lv-sub" data-count></p><p data-info>Le message restera en brouillon. Tu gardes la main sur l’envoi.</p>' +
    '<div class="lv-actions"><button class="btn btn-ghost" data-copy>Copier le texte</button>' +
    (t3 || nexus ? '<button class="btn btn-primary" data-prepare>' +
      (t3 ? 'Insérer dans le fil T3' : 'Préparer dans le fil') + '</button>' : '') + '</div>');
  const text = select('textarea'), button = select('[data-prepare]');
  let edited = false;
  const update = () => {
    const n = text.value.length;
    select('[data-count]').textContent = n.toLocaleString('fr-FR') + ' caractères';
    if (button) button.disabled = !text.value.trim() || (t3 && n > 48000);
    select('[data-copy]').disabled = !text.value.trim();
  };
  const rebuild = () => {
    const selected = [...el.querySelectorAll('input:checked')].map(i => notes[Number(i.value)]);
    text.value = selected.length ? texteCorrections(doc, selected) : '';
    edited = false;
    update();
  };
  text.oninput = () => { edited = true; update(); };
  for (const input of el.querySelectorAll('input')) input.onchange = () => {
    if (edited && !confirm('Remplacer tes retouches par le texte des remarques sélectionnées ?')) input.checked = !input.checked;
    else rebuild();
  };
  rebuild();
  const live = t3 && cibleAtelier();
  if (t3 && !(capaciteAtelier() === 'native' && correspond(live,source))) {
    button.hidden = true;
    select('[data-copy]').className = 'btn btn-primary';
    select('[data-info]').textContent = 'Copie puis colle ce texte dans le fil d’origine. L’insertion directe nécessite ce même fil ouvert avec le pont T3 actif.';
  } else if (!source) {
    select('[data-info]').textContent = 'Aucun fil associé. Copie le texte pour le coller dans la discussion de ton choix.';
    select('[data-copy]').className = 'btn btn-primary';
  }
  action('[data-copy]', async () => {
    await navigator.clipboard.writeText(text.value);
    ctx.notify('Corrections copiées. Aucun envoi.', 'ok');
    el.close();
  });
  action('[data-prepare]', async () => {
    const texte = text.value;
    if (!texte.trim()) throw Error('Aucune correction sélectionnée.');
    const current = await api.getApercu(doc.id);
    if (!el.open || texte !== text.value) return;
    if (current.majLe !== doc.majLe || current.projectId !== doc.projectId) throw Error('Les remarques ont changé. Rouvre leur liste.');
    if (t3) {
      if (!correspond(cibleAtelier(),source)) throw Error('Le fil affiché a changé. Rien n’a été inséré.');
      const r = await insererBrouillon({ ...source, texte });
      if (!r?.ok) throw Error('Insertion non confirmée. Vérifie le brouillon avant de copier manuellement.');
      if (ctx.activeView() === 'livrables') ctx.navigate('t3');
    } else {
      const fil = await api.getThread(source.threadId);
      if (!el.open || texte !== text.value) return;
      if (fil.id !== source.threadId || (fil.projectId || '') !== source.projectId || fil.archivedAt || fil.status === 'running') {
        throw Error('Le fil n’est pas disponible pour ce brouillon. Tu peux copier les corrections.');
      }
      ctx.prepareReply(source.threadId, texte, doc.origin.slot);
    }
    ctx.notify('Brouillon préparé. Relis-le avant l’envoi.', 'ok');
    el.close();
  });
}

export function ajouterVersion(doc, ctx, save) {
  const target = cibleSource(doc);
  const file = doc.origin.kind === 'file' && doc.sourcePath && doc.projectId;
  const { el, select, action } = modal('Nouvelle version',
    '<p><strong>' + esc(doc.titre) + '</strong> · après V' + doc.revision + ' · ' + esc(nomProjet(ctx,doc.projectId)) + '</p>' +
    '<p class="lv-sub">Les versions précédentes resteront disponibles.</p>' +
    (doc.notes.some(n => n.statut !== 'traitee') ? '<label class="lv-check"><input type="checkbox" data-notes checked> Reprendre les remarques ouvertes</label>' : '') +
    '<div class="lv-actions">' +
    (target ? '<button class="btn btn-primary" data-latest>Dernière réponse du fil</button>' : '') +
    (file ? '<button class="btn btn-primary" data-file>Relire le fichier du projet</button>' : '') +
    '</div><label>Importer un fichier<input type="file" data-import></label>' +
    '<button data-send class="btn btn-ghost">Ajouter le fichier</button>' +
    '<details><summary>Coller du texte ou du code</summary><select aria-label="Format du texte">' +
    ['markdown','html','svg','code','text'].map(f=>'<option value="'+f+'" '+(f===doc.format?'selected':'')+'>'+f.toUpperCase()+'</option>').join('') +
    '</select><textarea rows="7" placeholder="Contenu de la nouvelle version…" aria-label="Contenu de la version"></textarea>' +
    '<button class="btn btn-primary" data-paste>Ajouter cette version</button></details>');
  const apply = async (data, replay = true) => {
    if (!el.open) return;
    if (!replay) { await save(data, true); el.close(); return; }
    await save({ ...data, projectId: doc.projectId, parentId: doc.id, titre: doc.titre,
      reporterNotes: select('[data-notes]')?.checked !== false });
    el.close();
  };
  action('[data-latest]', async () => apply(await dernierResultat(target)));
  action('[data-send]', async () => {
    const f = select('[data-import]').files[0];
    if (!f) throw Error('Choisis un fichier.');
    await apply(await fichierLocal(f));
  });
  action('[data-file]', async () => apply(await api.pushProjectFileToApercu(doc.projectId,doc.sourcePath,doc.titre,
    { parentId:doc.id, reporterNotes:select('[data-notes]')?.checked !== false }), false));
  action('[data-paste]', async () => {
    const contenu = select('textarea').value;
    if (!contenu.trim()) throw Error('Colle d’abord le contenu de cette version.');
    await apply({ format: select('select').value, contenu, auteur:'Toi' });
  });
}

export function confirmerCapture(detail, ctx, save) {
  const target = cibleAtelier();
  if (!correspond(target,detail) || !detail.contenu || ctx.activeView() !== 't3') return;
  const { el, action } = modal('Conserver dans NEXUS',
    '<p><strong>' + esc(detail.titre || 'Résultat du fil') + '</strong></p><p class="lv-sub">' +
    esc(nomProjet(ctx,detail.projectId)) + ' · ' + esc(detail.format || 'markdown') + ' · ' +
    detail.contenu.length.toLocaleString('fr-FR') + ' caractères</p>' +
    '<pre>' + esc(detail.contenu.slice(0,600)) + (detail.contenu.length > 600 ? '…' : '') + '</pre>' +
    '<p>Cette copie sera conservée dans les livrables locaux du projet.</p>' +
    '<button class="btn btn-primary" data-save>Conserver et ouvrir</button>');
  action('[data-save]', async () => {
    if (!correspond(cibleAtelier(),detail)) throw Error('Le fil affiché a changé.');
    await save(publication({ ...detail, kind:'t3' }));
    el.close();
  });
}
