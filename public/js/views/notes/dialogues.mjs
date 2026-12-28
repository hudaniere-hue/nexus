import { $, $$, icon, esc, button, dt, dialog, explain } from './ui.mjs';
import { bindNoteSearch } from './recherche.mjs';
import { api } from '../../api.mjs';
import { noteBody } from '../../obsidian-format.mjs';
import { newNote } from '../obsidian.mjs';
import { resultHTML } from './carnet.mjs';

export function nativeGuide(w) {
  const vault = w.ctx.state.obsidian.vault;
  const d = explain(
    'Ouvrir le coffre dans Obsidian',
    '<p>Dans le gestionnaire de coffres, choisis « Ouvrir un dossier comme coffre », puis sélectionne ce chemin.</p><pre>' +
      esc(vault) +
      '</pre><p>Le mode restreint suffit. Tu retrouveras les mêmes fichiers Markdown. Les vues Canvas et Bases restent dans Obsidian.</p><div class="nv-row"><button type="button" class="nv-btn" id="nv-path">Copier le chemin</button><a class="nv-btn nv-primary" href="obsidian://choose-vault">Gestionnaire de coffres</a></div>',
  );
  $('#nv-path', d).onclick = async (e) => {
    try {
      await navigator.clipboard.writeText(vault);
      e.target.textContent = 'Chemin copié';
    } catch {
      e.target.textContent = 'Sélectionne le chemin ci-dessus';
    }
  };
}
export function quickSearch(w) {
  const d = explain(
    'Rechercher une note',
    `<label class="nv-field">${icon('search')}<input type="search" aria-label="Titre ou contenu" placeholder="Titre ou contenu…" autofocus></label>
    <div class="nv-row"><label class="nv-opt"><input type="checkbox" > Tous les projets reliés</label>
    <div class="nv-spacer"></div><button type="button" class="nv-btn" id="nv-create">${icon('plus')} Nouvelle note</button></div>
    <div class="nv-choices"></div><small>Entrée ouvre le premier résultat.</small>`,
  );
  const search = $('[type=search]', d),
    all = $('[type=checkbox]', d),
    list = $('.nv-choices', d);
  bindNoteSearch(search, all, list, {
    async read(value) {
      const ids = all.checked ? w.projects.map((p) => p.id) : [w.id];
      const data = await Promise.all(ids.map(async (id) => {
        const { notes } = await api.obsidianNotes(id, { q: value });
        return notes.map((n) => ({ ...n, id, key: id + '/' + n.file }));
      }));
      return data.flat();
    },
    render(rows) {
      list.innerHTML =
        rows.map((n, i) => resultHTML(w, n, 'data-at="' + i + '"')).join('') ||
        '<p class="nv-hint">Aucun résultat.</p>';
      list.onclick = async (e) => {
        const btn = e.target.closest('[data-at]');
        if (!btn) return;
        const row = rows[+btn.dataset.at];
        try {
          d.close();
          await w.openNote(row.file, row.id, { full: !w.inPanel || row.id !== w.id });
        } catch (e) {
          w.handle(e);
        }
      };
    },
  });
  $('#nv-create', d).onclick = () => {
    d.close();
    newNote(w.ctx, w.id, { title: search.value });
  };
}
export async function recall(w) {
  const id = w.id;
  const state = await api.getProjectState(id, { limit: 3 });
  const d = explain(
    'État et journal · ' + w.story.name,
    `<div class="nv-row"><strong>Où reprendre</strong><div class="nv-spacer"></div>
    <button class="nv-btn" type="button" id="nv-pin-state">${icon('crystal')} Vers Obsidian</button></div>
    <pre>${esc(state.etat || 'Aucun état.')}</pre>
    <strong>Dernières étapes</strong>
    ${
      state.journal
        .slice(0, 3)
        .map(
          (j, i) =>
            `<article class="nv-mark"><small>${esc(j.title)}</small><p>${esc(j.text)}</p><button class="nv-btn" type="button" data-j="${i}">${icon('crystal')} Vers Obsidian</button></article>`,
        )
        .join('') || '<p>Journal vide.</p>'
    }
    <button class="nv-btn nv-primary" type="button" id="nv-fiche">Ouvrir la fiche et modifier ${icon('arrow')}</button>`,
  );
  $('#nv-fiche', d).onclick = () => {
    d.close();
    w.go('projects');
  };
  $('#nv-pin-state', d).onclick = () => {
    d.close();
    newNote(w.ctx, id, { kind: 'etat', title: 'État · ' + w.story.name, text: state.etat });
  };
  $$('[data-j]', d).forEach(
    (b) =>
      (b.onclick = () => {
        const j = state.journal[+b.dataset.j];
        d.close();
        newNote(w.ctx, id, { kind: 'journal', title: j.title, text: j.text });
      }),
  );
}

// Le mode et les références sont indépendants des brouillons de la fiche projet.
export async function invalidate(w, id) {
  await w.refresh(id);
  if (w.full || w.open) await w.paint();
}
export function referenceChoice(w, n, remove = false) {
  const id = n.id;
  const replace = !remove && n.revision;
  const d = dialog(
    remove
      ? 'Retirer cette référence'
      : replace
        ? 'Actualiser la référence'
        : 'Autoriser cette version sur demande',
    `<strong>${esc(n.title)}</strong>
    ${replace ? '<p>Les IA disposent toujours de la copie précédente. Tu peux arrêter le partage ou approuver le texte actuel.</p><button class="nv-btn" type="button" id="nc-withdraw">Retirer l’ancienne version</button>' : ''}
    ${
      remove
        ? '<p>Le contexte et les outils ne proposeront plus cette version. La note et les anciennes copies restent sur ce PC.</p>'
        : '<p>Seule cette version ira dans les références du projet. Les modifications futures devront être approuvées à nouveau. Aucun envoi à une IA.</p><pre>' +
          esc(n.text) +
          '</pre>'
    }`,
    remove ? 'Retirer du contexte' : replace ? 'Remplacer la référence' : 'Ajouter sur demande',
    async () => {
      await api.obsidianWrite(id, {
        action: remove ? 'retirer' : 'lier',
        version: remove ? n.revision || n.version : n.version,
        file: n.file,
        revision: n.revision,
      });
      await invalidate(w, id);
      w.notice(remove ? 'Référence retirée.' : 'Version enregistrée dans les références du projet.');
    },
  );
  if (replace)
    $('#nc-withdraw', d).onclick = () => {
      if ($('[type=submit]', d).disabled) return;
      d.close();
      referenceChoice(w, n, true);
    };
  return d;
}
export async function references(w) {
  const id = w.id;
  const { references: refs } = await api.obsidianNotes(id, { references: 1 });
  const d = explain(
    'Références IA · ' + w.story.name,
    `<p>Les outils de notes consultent les versions que tu partages et les fiches créées par les IA. Une version modifiée reste privée tant que tu ne renouvelles pas le partage.</p>
    ${refs.map((r, i) => `<div class="nv-mark"><strong>${esc(r.title)}</strong><small>${r.date ? (r.managed ? 'Fiche IA' : 'Copie du ' + dt(r.date)) + ' · ' + esc(r.status) : 'Version absente ou altérée'}${r.stale ? ' · La version partagée est figée.' : ''}</small><div class="nv-row">${r.date ? '<button type="button" class="nv-btn" data-read="' + i + '">Relire</button>' : ''}<button type="button" class="nv-btn" data-remove="${i}">Retirer</button></div></div>`).join('') || '<div class="nv-hint">Aucune référence. Ouvre une note, puis choisis « Partager une version » dans son menu.</div>'}
    <button class="nv-btn" id="nv-preview" type="button">Voir le contexte du projet ${icon('arrow')}</button>`,
  );
  $$('[data-read]', d).forEach(
    (b) =>
      (b.onclick = async () => {
        try {
          const ref = refs[+b.dataset.read];
          const copy = await api.obsidianNotes(id, { reference: ref.version });
          explain(ref.title, '<pre>' + esc(copy.text) + '</pre>');
        } catch (e) {
          w.handle(e);
        }
      }),
  );
  $$('[data-remove]', d).forEach(
    (b) =>
      (b.onclick = () => {
        d.close();
        referenceChoice(w, { ...refs[+b.dataset.remove], id }, true);
      }),
  );
  $('#nv-preview', d).onclick = () => {
    d.close();
    w.ctx.ui.scrollContext = true;
    w.go('projects');
  };
}
export async function mailbox(w) {
  await w.inbox();
  const { passages, proposals } = w.box;
  const d = explain(
    'À relire',
    `<p>Les propositions attendent ton accord. Un passage envoyé depuis Obsidian peut rejoindre le brouillon du projet associé.</p>
    ${!w.boxCount ? '<div class="nv-hint">Tout est à jour.</div>' : ''}
    ${passages
      .map(
        (
          p,
          i,
        ) => `<article class="nv-mark"><strong>${esc(p.title)}</strong><small>Passage depuis Obsidian · ${esc(w.folders[p.projectId])}</small><pre>${esc(p.text)}</pre><div class="nv-row">
      <button type="button" class="nv-btn nv-primary" data-pass="${i}">Préparer dans T3</button><button type="button" class="nv-btn" data-ignore="${i}">Écarter</button></div></article>`,
      )
      .join('')}
    ${proposals
      .map(
        (
          p,
          i,
        ) => `<article class="nv-mark"><strong>${esc(p.title)}</strong><small>${p.version ? 'Complément proposé' : 'Nouvelle note'} · ${esc(w.folders[p.projectId])} · ${esc(p.author || 'IA')} · ${esc(p.reason || 'Relecture demandée')}</small>
      ${p.reviewVersion ? '<p class="nc-stale">Un autre complément a été ajouté depuis cette proposition. Vérifie que le passage reste utile.</p>' : ''}
      <pre class="nv-added">${esc(p.text)}</pre><small>${p.version ? 'Le passage sera ajouté à la fin de la note. Seule une fiche IA intacte renouvelle automatiquement son partage.' : 'Si tu acceptes, la fiche rejoindra les références IA de ce projet.'}</small><div class="nv-row"><button type="button" class="nv-btn nv-primary" data-accept="${i}">${p.version ? 'Ajouter ce passage' : 'Créer la note'}</button>
      <button type="button" class="nv-btn" data-reject="${i}">Refuser</button></div></article>`,
      )
      .join('')}
    `,
  );
  $$('[data-accept],[data-reject],[data-pass],[data-ignore]', d).forEach(
    (b) =>
      (b.onclick = async () => {
        if (b.disabled) return;
        b.disabled = true;
        try {
          const action = b.dataset;
          if (action.pass !== undefined || action.ignore !== undefined) {
            const p = passages[Number(action.pass ?? action.ignore)];
            if (action.pass !== undefined) await w.compose(p.text, p.projectId);
            await api.workshop('passage', { id: p.id });
            d.close();
            await w.inbox();
          } else {
            const p = proposals[Number(action.accept ?? action.reject)];
            const result = await api.workshop('decision', {
              projectId: p.projectId,
              id: p.id,
              seenVersion: p.reviewVersion || p.version,
              action: action.accept !== undefined ? 'accepter' : 'refuser',
            });
            d.close();
            await w.inbox();
            await w.refresh();
            if (result.file)
              await w.openNote(result.file, p.projectId, { full: w.full || w.view === 'projects' });
            else w.notice('Proposition refusée. La note reste intacte.');
            if (result.statut === 'Déjà conservé')
              w.notice('Ce passage figurait déjà dans la note. Aucun ajout.');
          }
        } catch (e) {
          $('[role=alert]', d).textContent = e.message;
          b.disabled = false;
        }
      }),
  );
}
export async function settings(w) {
  await w.inbox();
  const id = w.id,
    vaultPath = w.ctx.state.obsidian.vault;
  const d = explain(
    'Extension Obsidian facultative',
    `<p>Les notes, les liens et l’éditeur fonctionnent déjà. L’extension ajoute un panneau NEXUS dans Obsidian et permet de lui transmettre une sélection.</p>
    <details class="nv-open-vault"><summary>Première ouverture du coffre dans Obsidian</summary>
      <p>Dans le gestionnaire, choisis « Ouvrir un dossier comme coffre ». Sélectionne ce dossier et garde le mode restreint pour essayer les notes seules.</p>
      <pre>${esc(vaultPath)}</pre><a class="nv-btn nv-primary" href="obsidian://choose-vault">Ouvrir le gestionnaire de coffres</a></details>
    <ol><li>Si tu veux le panneau, vérifie le code du dossier <code>extensions/nexus-atelier</code> de NEXUS. Copie ce dossier dans <code>.obsidian/plugins</code> du coffre et active le module « NEXUS · Atelier ».</li>
    <li>Pour le seul projet <strong>${esc(w.story.name)}</strong>, saisis le port ${esc(location.port)} puis le code temporaire dans le volet NEXUS d’Obsidian.</li></ol>
    <p>Un module tiers dispose des droits de l’application. Le suivi facultatif signale le nom de la note active. Le texte sélectionné est transmis uniquement sur commande.</p>
    <strong id="nv-link-state" role="status" aria-live="polite"></strong>
    <p id="nv-link-info" hidden></p>
    <div class="nv-row"><button type="button" id="nv-pair" class="nv-btn nv-primary">Créer un code</button>
    <button type="button" id="nv-revoke" class="nv-btn">Annuler et délier</button></div><div id="nv-code"></div>`,
  );
  let timer, linked;
  const pair = $('#nv-pair', d),
    codeBox = $('#nv-code', d),
    info = $('#nv-link-info', d);
  function showState({ paired, passages, projectId }) {
    if (!d.open) return;
    if (paired !== linked) {
      clearTimeout(timer);
      codeBox.replaceChildren();
      linked = paired;
      $('#nv-link-state', d).textContent = paired
        ? 'Projet relié pour cette session · ' + (w.folders[projectId] || projectId)
        : 'Extension non reliée';
      pair.hidden = paired;
      $('#nv-revoke', d).textContent = paired ? 'Délier l’extension' : 'Annuler et délier';
    }
    info.hidden = !paired;
    info.textContent = passages.length
      ? 'Tu as des passages dans « À relire ». La déconnexion les efface.'
      : 'Dans Obsidian, essaie « Consulter l’état et le journal » ou propose un passage à relire.';
  }
  // L’événement d’association arrive pendant que le dialogue est encore ouvert.
  // Le retour au premier plan couvre aussi une reconnexion du flux local.
  w.updatePairing = showState;
  showState(w.box);
  const refresh = () => w.inbox().catch((e) => w.handle(e));
  window.addEventListener('focus', refresh);
  d.addEventListener(
    'close',
    () => {
      clearTimeout(timer);
      window.removeEventListener('focus', refresh);
      if (w.updatePairing === showState) delete w.updatePairing;
      codeBox.replaceChildren();
    },
    { once: true },
  );
  pair.onclick = async () => {
    pair.disabled = true;
    try {
      const { code, deadline } = await api.workshop('code', { projectId: id });
      if (!d.open || linked) return;
      codeBox.innerHTML =
        '<pre>' +
        esc(code) +
        '</pre><small>Usage unique · Valable deux minutes sur ce PC. La liaison expire à l’arrêt du serveur ou après douze heures.</small>';
      clearTimeout(timer);
      timer = setTimeout(
        () => {
          codeBox.textContent = 'Ce code a expiré.';
        },
        Math.max(0, deadline - Date.now()),
      );
    } catch (e) {
      w.handle(e);
    } finally {
      pair.disabled = false;
    }
  };
  $('#nv-revoke', d).onclick = () => {
    const { projectId, paired, passages } = w.box;
    const unlink = async () => {
      await api.workshop('delier', {
        ...(paired ? { projectId } : {}), passages: passages.map((p) => p.id),
      });
      d.close();
      await w.inbox();
      w.notice('Liaison terminée.');
    };
    if (!passages.length) return unlink().catch((e) => w.handle(e));
    dialog('Délier l’extension',
      '<p>La déconnexion effacera ' + passages.length + ' passage(s) temporaire(s). Pour les conserver, annule et ouvre « À relire ».</p>',
      'Délier et effacer les passages', unlink);
  };
}
