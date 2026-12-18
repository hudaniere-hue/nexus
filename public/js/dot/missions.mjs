import { escapeHtml as esc } from '../markdown.mjs';
import { localDate } from './commands.mjs';
import { button, select, input, toggle, date } from './render.mjs';
export const agents = { local: 'Qwen', codex: 'GPT', claude: 'Claude', agy: 'Gemini' };
const open = (p) => ['pending', 'tracking', 'approval', 'sending', 'publishing'].includes(p.status);
const labels = {
  pending: 'Planifié',
  tracking: 'Dans T3',
  approval: 'Accord requis',
  sending: 'En cours',
  publishing: 'Publication',
  done: 'Terminé',
  stopped: 'Arrêté',
  blocked: 'À vérifier',
};
const submit = (text) => `<button type="submit" class="dn-btn dn-primary">${esc(text)}</button>`;
const list = (p) => p.steps.map((t) => agents[t.agent]).join(' · ');
const time = (p) =>
  p.reportAt ? 'Bilan ou point d’étape le ' + date(p.reportAt) : 'Bilan dès la fin des étapes';
const targetName = (d, id) => d.projects.find((i) => i.id === id)?.name || 'Projet indisponible';
export function plansCard(data) {
  const granted = data.rights.level >= 2 && !data.rights.confidential;
  return `<section class="dn-card dn-missions" data-plans>
 <div class="dn-row"><h3>Coordination</h3>${granted ? button('plan-new', 'Répartir une mission', 'plus', 'dn-primary') : button('plan-rights', 'Autorisations', '', 'dn-text')}</div>
 <p>${granted ? 'Prépare une mission, choisis les participants et relis leurs consignes avant tout lancement.' : 'Pour demander des avis, autorise le niveau 2 pour Dot et le projet. Un projet confidentiel reste exclu.'}</p>
 ${(data.plans || []).map((p) => `<div class="dn-plan-row" data-id="${esc(p.id)}"><div><strong>${esc(p.text.slice(0, 100))}</strong><small>${esc(list(p))} · ${esc(labels[p.status] || '')} · ${p.index}/${p.steps.length}</small><small>${esc(p.note)}</small></div>${button('plan-see', p.report ? 'Lire le bilan' : p.interim ? 'Point d’étape' : 'Détails', '', 'dn-text')}</div>`).join('')}
 </section>`;
}
export function builder(data, project, options, seed = {}) {
  const chosen = seed.agents || ['local', 'codex'];
  const cloudAllowed = data.rights.share && !data.rights.localOnly && data.settings.mode !== 'eco';
  const share = !!options.threads,
    available = data.rights.level >= 4;
  return `<form class="dn-form dn-plan" data-form="build-plan">
 <p>${esc(targetName(data, project))} · Les avis portent sur un extrait du projet et de son journal.</p>
 ${seed.original ? '<details open><summary>Ta demande d’origine · sur ce PC</summary><p>' + esc(seed.original) + '</p><small>Dot a isolé la consigne de travail. Vérifie que toutes tes limites figurent dans l’objectif ci-dessous avant de le transmettre.</small></details>' : ''}
 <label class="dn-field"><span>Objectif commun</span><textarea rows="3" maxlength="3500" required name="objective" placeholder="Préparer la livraison et vérifier les blocages">${esc(seed.text || '')}</textarea></label>
 ${Object.entries(agents)
   .filter(([a]) => cloudAllowed || a === 'local')
   .map(([a, label]) => {
     const threads = (options.threads || []).filter((f) => f.agent === a);
     const target = seed.reuse && chosen.includes(a) && threads.length === 1 ? threads[0].id : '';
     return `<div class="dn-plan-row">${toggle('choose-' + a, a === 'local' ? data.settings.local : label, chosen.includes(a))}${a !== 'local' && share ? select('via-' + a, 'Intervention de ' + label, Object.fromEntries([['', 'Avis en lecture seule'], ['new', 'Nouveau fil T3'], ...threads.map((f) => [f.id, 'Reprendre · ' + f.title + ' · ' + date(f.at)])]), target) : '<small>' + esc(a === 'local' ? 'Sur la carte graphique' : 'Avis en lecture seule') + '</small>'}</div>`;
   })
   .join('')}
 ${options.note ? `<small>${esc(options.note)}</small>` : ''}
 ${seed.reuse ? (share ? '<p>Vérifie le fil à reprendre. En cas de doute, choisis-le dans la liste. Une demande d’avis seule ne modifie aucun fichier.</p>' : '<p>La reprise de fil est indisponible. Ce plan pourra seulement donner des avis en lecture seule.</p>') : ''}
 ${!cloudAllowed ? '<p>Mode local ou partage désactivé. Seul le modèle local est proposé.</p>' : ''}
 <div class="dn-pair">${select('planner', 'Répartition', cloudAllowed ? { gpt: 'GPT · un appel', standard: 'Rôles prédéfinis' } : { standard: 'Rôles prédéfinis' }, cloudAllowed && !seed.work ? 'gpt' : 'standard')}
 ${select('writer', 'Bilan', { plain: 'Réunir les contributions', local: 'Synthèse locale', ...(cloudAllowed ? { codex: 'Synthèse GPT' } : {}) }, 'local')}</div>
 ${available ? toggle('chain', 'Transmettre les résultats précédents à chaque participant suivant') : ''}
 ${input('reportAt', 'Heure du bilan · facultative', localDate(seed.reportAt), 'type="datetime-local"')}
 ${data.rights.share ? toggle('publish', 'Publier dans Aperçu le bilan et tout point d’étape à l’heure choisie', seed.publish) : ''}
 ${seed.work ? toggle('work', 'Activer le profil Travail jusqu’à minuit sur le PC', true) : ''}
 <details ${seed.review ? 'open' : ''}><summary>Inclure une revue d’autres projets</summary><small>Ces extraits sont ajoutés au bilan après les interventions. Ils ne sont jamais envoyés aux modèles. Choisis au plus douze projets.</small>
 ${data.projects
   .filter((p) => !p.confidential && p.id !== project)
   .map((p) => toggle('review-' + p.id, p.name))
   .join('')}</details>
 ${submit('Préparer le plan')}
 <small>La répartition par GPT lui transmet uniquement ton objectif et les rôles choisis pour cette étape. Aucun agent n’est lancé avant ta confirmation.</small><p data-plan-error role="alert"></p></form>`;
}
function steps(p, showResult = false) {
  return p.steps
    .map(
      (t, i) => `<div class="dn-step"><strong>${i + 1} · ${esc(agents[t.agent])} — ${esc(t.model)}</strong>
 <small>${t.t3 ? esc((t.title ? 'Fil · ' + t.title : 'Nouveau fil T3') + ' · ' + t.mode) : t.agent === 'local' ? 'Sur ce PC' : 'Avis en lecture seule'}</small>
 <p>${esc(t.instruction)}</p>
 ${showResult && t.page ? `<a href="${esc(t.page)}" target="_blank" rel="noopener noreferrer">Ouvrir dans T3</a>` : ''}
 ${showResult && t.result ? `<details><summary>Contribution</summary><div class="dn-report">${esc(t.result)}</div></details>` : ''}</div>`,
    )
    .join('');
}
export const voiceAllowed = (p) =>
  p && !p.chain && !p.publish && !p.work && !p.targets.length && p.steps.every((t) => !t.t3);
export function revision(p) {
  return `<form class="dn-form dn-plan" data-form="revise-plan" data-id="${esc(p.id)}">
  <strong>${esc(p.text)}</strong>
  <small>Corrige chaque consigne. Les participants, les fils et les droits restent identiques. Aucun modèle ne sera sollicité.</small>
  ${p.steps.map((t, i) => `<label class="dn-field"><span>${i + 1} · ${esc(agents[t.agent])} · ${esc(t.model)}</span><textarea rows="4" name="instruction" maxlength="3500" required>${esc(t.instruction)}</textarea></label>`).join('')}
  <div class="dn-row">${submit('Relire le plan corrigé')}${button('plan-cancel', 'Abandonner', '', 'dn-text')}</div>
  <p data-plan-error role="alert"></p></form>`;
}
export function review(d, p) {
  const n = p.steps.length + (p.writer === 'plain' ? 0 : 1);
  const t3 = p.steps.some((t) => t.t3);
  return `<form class="dn-form dn-plan" data-form="accept-plan" data-id="${esc(p.id)}">
 <strong>${esc(targetName(d, p.projectId))}</strong><p>${esc(p.text)}</p>${steps(p)}
 <p>${esc(time(p))} · ${p.writer === 'plain' ? 'Contributions réunies' : 'Synthèse par ' + esc(p.writerModel || agents[p.writer])}${p.publish ? ' · Publication dans Aperçu' : ''}</p>
 ${p.targets.length ? '<p>Revue jointe · ' + p.targets.map((id) => esc(targetName(d, id))).join(', ') + '</p>' : ''}
 ${p.reportAt ? '<p>Si des étapes restent en attente, Dot donnera un point provisoire puis le bilan définitif à la fin de la mission.' + (p.publish ? ' Ces deux documents seront publiés dans Aperçu.' : '') + '</p>' : ''}
 ${p.work ? '<p>Le profil Travail sera actif jusqu’à minuit.</p>' : ''}
 ${p.chain ? '<p>Les résultats sont transmis aux participants suivants.</p>' : ''}
 <small>${n === 1 ? 'Un appel prévu' : n + ' appels prévus'}, hors outils internes à T3. Les quotas sont contrôlés au départ de chaque étape. Ce plan expire dans cinq minutes.</small>
 ${t3 ? `<p>Les agents T3 conservent les droits de leurs fils et peuvent modifier des fichiers. Arrêter le suivi ne les interrompt pas.</p><label class="dn-check"><input type="checkbox" name="confirmT3" required><span>Je valide ces interventions, les droits indiqués et l’usage des seuls comptes sur abonnement dans T3.</span></label>` : ''}
 ${voiceAllowed(p) ? '<small>En appel sur ce PC, dis « confirme la coordination » pour ces avis uniquement.</small>' : ''}
 <div class="dn-row">${submit('Valider et lancer')}${button('plan-revise', 'Ajuster les consignes', '', 'dn-text')}${button('plan-cancel', 'Abandonner', '', 'dn-text')}</div><p data-plan-error role="alert"></p>
 </form>`;
}
export function report(p) {
  return `<div class="dn-plan dn-form" data-id="${esc(p.id)}"><strong>${esc(p.text)}</strong><small>${esc(time(p))}</small><p>${esc(p.note)}</p>
 ${p.report ? ' <div class="dn-report">' + esc(p.report) + '</div>' : ''}
 ${p.interim ? '<details' + (p.report ? '' : ' open') + '><summary>Point d’étape</summary><div class="dn-report">' + esc(p.interim) + '</div>' + (p.interimApercu ? button('plan-interim', 'Ouvrir le point dans Aperçu', '', 'dn-text') : '') + '</details>' : ''}
 ${steps(p, true)}
 <div class="dn-row">${p.apercu ? button('plan-display', 'Ouvrir Aperçu', '', 'dn-primary') : ''}${open(p) ? button('plan-stop', 'Arrêter le suivi', '', 'dn-text') : button('plan-delete', 'Oublier cette mission', '', 'dn-text')}</div>
 <small>${open(p) ? 'Les fils T3 déjà lancés continueront dans T3.' : 'L’oubli ne supprime ni les fils T3 ni les documents Aperçu.'}</small></div>`;
}
export function readPlan(form, d, projectId) {
  const f = form.elements,
    checked = (k) => f[k]?.checked === true;
  const participants = Object.keys(agents).filter((a) => checked('choose-' + a));
  return {
    projectId,
    text: f.objective.value.trim(),
    agents: participants,
    threads: Object.fromEntries(participants.map((a) => [a, f['via-' + a]?.value || ''])),
    planner: f.planner.value,
    writer: f.writer.value,
    publish: checked('publish'),
    work: checked('work'),
    chain: checked('chain'),
    targets: d.projects.filter((p) => checked('review-' + p.id)).map((p) => p.id),
    reportAt: f.reportAt.value ? new Date(f.reportAt.value).toISOString() : '',
  };
}
export const currentPlan = (data) => data.plans?.find(open);
export const spokenPlan = (p) =>
  p.steps.map((t) => agents[t.agent]).join(' puis ') +
  '. ' +
  (voiceAllowed(p)
    ? 'Dis confirme la coordination pour lancer les avis, ou annule le plan.'
    : 'Relis le plan et valide sur le PC.');

// Lecture demandée explicitement depuis un appel sur le PC, sans nouvelle synthèse.
export function readReport(p) {
  const clean = (x) =>
    String(x || '')
      .replace(/\s+/gu, ' ')
      .trim();
  if (!p.report && !p.interim) return 'Le bilan n’est pas encore prêt. ' + p.note;
  const provisional = !p.report;
  const summary = !provisional && p.summary;
  const highlights =
    summary ||
    p.steps
      .filter((t) => t.status === 'done' && t.result)
      .map((t) => agents[t.agent] + '. ' + clean(t.result).slice(0, 240))
      .join(' ');
  return [
    provisional ? 'Bilan provisoire. ' + p.note : 'Bilan des agents.',
    clean(highlights).slice(0, 1000),
    'Le détail est à l’écran.',
  ]
    .filter(Boolean)
    .join(' ');
}
