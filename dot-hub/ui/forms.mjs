import { h, icon, btn, number, opt, checkbox, date, mini, warningLines, empty } from './components.mjs';
import { grantLabel } from './panels.mjs';

export const ok = (text, extra = '') => `<button type="submit" class="primary" ${extra}>${h(text)}</button>`;
export function form(id, body, save = 'Enregistrer', extra = '') {
  return `<form id="${id}" class="dialog-body">${body}<div class="dialog-actions">${extra}${btn('close', 'Annuler', '', '', 'secondary')}${ok(save)}</div></form>`;
}
export function wrapper(head, body) {
  return `<div class="dialog-top"><h2 id="modal-heading">${h(head)}</h2>${btn('close', '', 'close', '', 'iconbtn', 'Fermer')}</div>
    <div class="dialog-content">${body}</div><div id="modalError" role="alert"></div>`;
}
export function scopes(config, selected) {
  return form(
    'scopeForm',
    `<p>Les sources restent attachées à cette discussion. Un changement de périmètre ouvre une nouvelle discussion.</p>
    <div class="check-list">${
      config.grants
        .map((g) =>
          checkbox(
            'source',
            g.key,
            g.name,
            selected.includes(g.key),
            g.share ? 'Envoi sur accord' : 'Lecture sur le PC',
          ),
        )
        .join('') || '<p>Aucune source autorisée. Tu peux aussi discuter sans projet.</p>'
    }</div>
    <div class="actions">${btn('selectAll', 'Tout sélectionner', 'check', '', 'quiet small')}${btn('selectNone', 'Sans source', 'close', '', 'quiet small')}</div>`,
    'Ouvrir',
    btn('addSource', 'Relier', 'add', '', 'quiet'),
  );
}
export function catalog(s, list, warning) {
  const remaining = list.filter((x) => !s.config.grants.some((g) => g.key === x.key));
  return `<p>Choisis un accès. Dot ne modifie ni tes projets ni les services reliés.</p>${warningLines([warning])}
    <div class="choices">${
      remaining
        .map(
          (x) => `<button data-do="chooseSource" data-id="${h(x.key)}">
      ${icon(x.kind === 'project' ? 'folder' : x.key === 'github' ? 'web' : x.key === 'agenda' ? 'calendar' : 'inbox', 20)}
      <span><b>${h(x.name)}</b><small>${h(x.detail || 'NEXUS · projet local')}</small></span>${icon('right')}</button>`,
        )
        .join('') || '<p>Toutes les sources éligibles sont déjà reliées.</p>'
    }</div>`;
}
export function sourceForm(row, prior) {
  const project = row.kind === 'project',
    gh = row.key === 'github';
  return form(
    'sourceForm',
    `<h3>${h(row.name)}</h3>
    ${
      project
        ? `<p>L’état et les dernières entrées du journal deviennent lisibles sur ce PC. Les accès supplémentaires restent facultatifs.</p>
      ${checkbox('sessions', '1', 'Sessions de travail', !!prior?.sessions, 'Bilan de NEXUS, avec les réponses qu’il permet de lire. Pour un suivi demandé, Dot recoupe les statuts T3 du projet. Les sessions restent fermées si la V5 est en pause.')}
      ${checkbox('docs', '1', 'Sources et notes Obsidian', !!prior?.docs, 'Versions partagées et extraits indexés, sur demande et sur le PC uniquement.')}
      ${checkbox('git', '1', 'Historique Git local', !!prior?.git, 'Trois derniers commits. Ni lecture des fichiers, ni requête au dépôt distant.')}`
        : ''
    }
    ${gh ? `<label class="field">Dépôt public<input name="repo" required maxlength="140" placeholder="nodejs/node" value="${h(prior?.repo || '')}"></label><p>Le nom du dépôt sera envoyé à GitHub à la lecture. Aucun compte n’est utilisé. Les notes de version et tickets peuvent être incomplets.</p>` : ''}
    ${!project && !gh ? `<p>${h(row.detail)} Après autorisation, choisis les fichiers dans l’onglet Sources. Tu peux retirer la source et effacer ses données à tout moment. Aucune connexion au compte.</p>` : ''}
    ${
      project || gh
        ? checkbox(
            'share',
            '1',
            'Permettre un envoi sur accord',
            !!prior?.share,
            project
              ? !row.allowSend
                ? 'Partage fermé dans NEXUS. Le bilan local reste disponible.'
                : 'État et journal seulement, après aperçu. L’analyse automatique a son propre accord.'
              : 'Autorise un extrait du dépôt dans le contexte d’un modèle ou du bilan Antigravity.',
            project && !row.allowSend,
          )
        : ''
    }
    ${prior ? '<p class="footnote">Un retrait de droits effacera les discussions et les données de cette source. Une confirmation sera demandée.</p>' : ''}`,
    prior ? 'Enregistrer' : 'Autoriser la lecture',
  );
}
export function memoryForm(s, { item, text, key, quote, scope = [] } = {}) {
  const linked = !!(quote || item?.quote),
    keys = item?.scope || scope;
  return form(
    'memoryForm',
    `<p>Conserve seulement ce que Dot devra retrouver plus tard. Évite les secrets.</p>
    <label class="field">Souvenir<textarea name="text" rows="5" required maxlength="550" placeholder="Je préfère un bilan court avant les détails.">${h(item?.text || text || '')}</textarea></label>
    ${
      linked
        ? '<p>Extrait privé. ' +
          (keys.length
            ? 'Il reste lié aux sources de cette discussion et sera effacé si tu en retires une. ' +
              h(keys.map((k) => grantLabel(s.config, [k])).join(' · '))
            : 'Il reste sur le PC.') +
          '</p>'
        : `<label class="field">Périmètre<select name="key" ${item ? 'disabled' : ''}>${opt('', 'Personnel · toutes les discussions', item?.key ?? key ?? '')}${s.config.grants.map((g) => opt(g.key, g.name, item?.key ?? key)).join('')}</select></label>`
    }
    ${checkbox('share', '1', 'Proposer ce souvenir dans les aperçus en ligne', !!item?.share, 'Uniquement s’il est pertinent et si la source l’autorise. Jamais en veille ni pour une recherche Web.', s.demo || linked)}`,
    'Mémoriser',
  );
}
export function reminderForm(task) {
  const d = new Date(Date.now() + 3600000);
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  return form(
    'taskForm',
    `<label class="field">Rappel<input name="title" value="${h(task?.title)}" maxlength="200" required ${task ? 'readonly' : ''} placeholder="Relire le compte rendu"></label>
    <label class="field">Heure du PC<input type="datetime-local" name="due" required value="${local}"></label>
    <p>Le rappel apparaît dans Dot sur ce PC, au prochain affichage si le programme est fermé.</p>`,
    task ? 'Reporter' : 'Ajouter le rappel',
  );
}
export function watchForm(s) {
  const c = s.config;
  const list = c.grants.filter((g) => ['project', 'github'].includes(g.kind));
  return form(
    'watchForm',
    `<p>Lorsque Dot est ouvert, la veille locale cherche des changements toutes les deux minutes. Le connecteur GitHub actualise son cache au bout de quinze minutes.</p>
    <label class="field">Veille<select name="mode" id="watch-mode">
      ${opt('off', 'Désactivée', c.observe)}${opt('local', 'Locale · sans modèle', c.observe)}
      ${opt('qwen', 'Locale + Qwen sur ce PC', c.observe, !c.qwen || !list.length)}
      ${opt('helium', 'Locale + Helium · Antigravity', c.observe, !c.online || !list.some((g) => g.share))}
      ${opt('luna', 'Locale + Luna sur abonnement', c.observe, !c.online || !list.some((g) => g.share))}</select></label>
    <div id="analysisOptions" ${['off', 'local'].includes(c.observe) ? 'hidden' : ''}>
      <label class="field">Source unique<select name="source">${list.map((g) => opt(g.key, g.name, c.backgroundSource)).join('')}</select></label>
      <label class="field">Demandes automatiques par jour<select name="limit">${[1, 2, 3].map((n) => opt(n, String(n), c.budget)).join('')}</select></label>
      <p>Analyse après un changement, au plus une fois toutes les deux heures. Le premier relevé établit un repère. Seuls l’état et le journal ou des éléments publics GitHub sont concernés.</p>
      ${checkbox('approve', '1', 'J’autorise ces analyses sans confirmation à chaque fois.', false, 'Helium transmet les extraits autorisés à Google. Luna les envoie à OpenAI avec les consignes globales Codex. À 25 % de quota ou moins, la veille reste locale.')}
    </div>
    <small>La veille n’envoie rien à tes contacts et ne modifie aucun projet.</small>`,
  );
}
export function previewForm(p) {
  const hub = p.type === 'transfer' && window.parent !== window;
  if (hub)
    p = {
      ...p,
      label: 'Bilan pour Antigravity',
      note: 'Relis cet extrait avant de le copier dans le presse-papiers de Windows. Tu choisiras ensuite quand le coller et l’envoyer dans le Hub.',
    };
  return `<div class="dialog-body review"><h3>${h(p.label)}</h3><p>${h(p.note)}</p>
    ${warningLines([...(p.warnings || []), p.filtered ? (p.filtered === 1 ? 'Un extrait reste sur ce PC.' : p.filtered + ' extraits restent sur ce PC.') : ''])}
    <pre class="packet">${h(p.text)}</pre>
    ${p.stats.memory || p.stats.history ? btn('lean', 'Retirer les souvenirs et l’historique', 'memory', '', 'quiet small') : ''}
    ${p.instructions ? '<details><summary>Consigne du modèle</summary><p>' + h(p.instructions) + '</p></details>' : ''}
    <small>${number(p.stats.chars)} caractères de contexte ajouté, dont ${number(p.stats.memory)} de souvenirs. ${p.type === 'transfer' ? '' : 'Estimation du texte préparé, environ ' + number(p.stats.estimated) + ' jetons, hors protocole et réponse.'} Accord valable deux minutes.</small>
    <div class="dialog-actions">${btn('close', 'Annuler', '', '', 'secondary')}${hub ? btn('copyBrief', 'Copier et revenir à Dot', 'check', '', 'primary') : `${p.type === 'transfer' ? btn('copyBrief', 'Copier pour Antigravity', '', '', 'secondary') : ''}${btn('approve', p.type === 'transfer' ? 'Créer le code' : p.model === 'astra' ? 'Autoriser Astra une fois' : 'Autoriser cet envoi', 'check', '', 'primary')}`}</div></div>`;
}
export function costView(m) {
  const u = m.usage || {},
    q = m.stats;
  return `<div class="numbers">${mini('Entrée', number(u.input))}${mini('Sortie', number(u.output))}${mini('Total', number(u.total))}</div>
    <p>${number(u.cached)} jetons d’entrée en cache. ${number(u.reasoning)} jetons de réflexion inclus quand le fournisseur les indique.</p>
    <p>Dot a sélectionné ${number(q.evidence)} caractères de preuves, ${number(q.memory)} de souvenirs et ${number(q.history)} d’historique.</p>
    <small>Les totaux incluent le fonctionnement interne du fournisseur. Aucune équivalence fiable entre jetons et pourcentage de l’abonnement.</small>`;
}
export function usageView(reply) {
  const q = reply.quota;
  if (!q?.known)
    return empty('Jauge indisponible', 'Les demandes en ligne restent bloquées pour ce fournisseur.');
  return `<div class="stack">${[q.fiveHour, q.weekly]
    .map((x, i) =>
      x
        ? `<div><div class="row"><strong>${i ? 'Semaine' : 'Cinq heures'}</strong><b>${number(x.remainingPct)} % restants</b></div>
      <progress max="100" value="${Number(x.remainingPct)}"></progress>
      <small>Réinitialisation prévue le ${h(date(x.resetAt, true))}</small></div>`
        : '',
    )
    .join('')}
    <p>La jauge inclut les autres usages du compte. Aucun modèle n’a été interrogé pour cette lecture.</p></div>`;
}

export function vocabularyForm(s) {
  const rules = s.config.vocabulary.map(({ from, to }) => from + ' = ' + to).join('\n');
  return form(
    'vocabularyForm',
    `<p>Corrige les mots souvent mal transcrits. Une variante par ligne, 40 au maximum. Dot proposera le résultat avant de l’insérer dans ton brouillon. Rien ne sera envoyé automatiquement.</p>
    <label class="field">Variantes personnelles<textarea name="terms" rows="5" maxlength="4500" placeholder="t trois = T3&#10;hélium = Helium">${h(rules)}</textarea></label>
    <label class="field">Essayer au clavier<input type="text" name="sample" maxlength="1100" placeholder="Fais le point sur t trois"></label>
    ${btn('testWords', 'Essayer sans micro', 'play', '', 'secondary small')}
    <output id="dictationPreview" hidden></output>
    <small>Sur ce PC uniquement. Vide les variantes et enregistre pour les retirer.</small>`,
  );
}
export function correctionForm(r) {
  return `<div class="stack">
    <div><small>Dictée originale</small><p>${h(r.text)}</p></div>
    <div class="proof"><small>Avec ton vocabulaire</small><p>${h(r.suggestion)}</p></div>
    <small>Le texte choisi sera ajouté au brouillon. Tu pourras le modifier avant de l’envoyer.</small>
    <div class="dialog-actions">${btn('dictated', 'Garder l’original', '', 'original', 'secondary')}${btn('dictated', 'Utiliser la correction', 'check', 'corrected', 'primary')}</div>
  </div>`;
}
