import { latencyPanel } from './latency.mjs';
import { escapeHtml as esc } from '../markdown.mjs';
import { localDate } from './commands.mjs';
import { plansCard } from './missions.mjs';
import { mobileForm } from './mobile.mjs';
import { categories, memoryNav, habitsPage, digestsPage, budgetForm, searchPage } from './insights.mjs';
import {
  button,
  mini,
  date,
  days,
  input,
  select,
  toggle,
  opts,
  profiles,
  model,
  levels,
  hands,
  efforts,
  kinds,
  triggers,
  taskRow,
} from './render.mjs';

const save = (label) =>
  `<button type="submit" class="dn-btn dn-primary">${esc(label || 'Enregistrer')}</button>`;
const editText = (key, label, value, max = 1200, placeholder = '') =>
  `<label class="dn-field"><span>${esc(label)}</span><textarea rows="3" name="${key}" maxlength="${max}" placeholder="${esc(placeholder)}">${esc(value)}</textarea></label>`;
const choices = (list) => Object.fromEntries(list);
const dayOptions = choices(days.map((day, i) => [i, day]));
const bool = (v, text) => (v ? text : '');
export const taskForm = (d, project, info, seed = {}) => {
  const all = { ...kinds };
  if (project) delete all.review;
  return `<div class="dn-page">
    <h2>Missions et planning</h2><p>Le serveur travaille même si tu fermes l’onglet. Ton PC doit rester allumé.</p>
    ${project && !d.remote ? plansCard(d) : ''}
    <form class="dn-card dn-form" data-form="task">
      <div class="dn-pair">${select('kind', 'Mission', all, seed.kind || 'brief')}${select('when', 'Déclenchement', triggers, seed.when || 'now')}</div>
      <div data-kind="review" class="dn-stack">
        <h3>Projets à inclure</h3>
        ${
          d.projects
            .filter((p) => !p.confidential)
            .map(
              (p) =>
                `<label class="dn-check"><input type="checkbox" name="targets" value="${esc(p.id)}"><span>${esc(p.name)}</span></label>`,
            )
            .join('') || '<p>Aucun projet disponible.</p>'
        }
        <small>Jusqu’à 12 projets. Le bilan reste dans la discussion générale, uniquement sur ce PC. Consulte un projet confidentiel dans sa propre discussion.</small>
      </div>
      <div data-priority>${select('priority', 'Priorité si le quota est bas', { secondary: 'Secondaire', normal: 'Normale', priority: 'Prioritaire' }, seed.priority || 'normal')}</div>
      <div data-when="finish">${select('watchAgent', 'Agent à suivre', { '': 'Tous les fils en cours', Claude: 'Claude', Codex: 'Codex', Gemini: 'Gemini', Qwen: 'Qwen', Astra: 'Astra', Luna: 'Luna' }, seed.watchAgent || '')}<small>Dot vérifie les fils actifs à la confirmation. Un arrêt ne veut pas dire que le résultat est validé. Pour un agent précis, choisis un rappel ou un bilan sans IA.</small></div>
      <small data-when="return">Le prochain « Je suis rentré » déclenche un rappel ou un bilan local sur le PC. Aucune géolocalisation.</small>
      <small data-when="studio">Rappel ou bilan sans IA une fois le calcul détecté terminé et la carte disponible. Aucun nouveau calcul.</small>
      <div data-when="waiting">${input('delay', 'Minutes d’attente avant déclenchement', seed.delay ?? 0, 'type="number" min="0" max="1440" required')}<small>Pour T3, le délai part de la première détection. Les demandes d’accord NEXUS expirent après dix minutes. Choisis un délai plus court pour être prévenu à temps.</small></div>
      <div data-when="once">${input('at', 'Date et heure locales', localDate(seed.at), 'type="datetime-local" required')}</div>
      <div data-when="daily weekly">${input('clock', 'Heure sur le PC NEXUS', seed.clock || '08:00', 'type="time" required')}</div>
      <div data-when="weekly">${select('weekday', 'Jour', dayOptions, seed.weekday ?? 1)}</div>
      <div data-when="idle">${input('days', 'Jours sans activité', 7, 'type="number" min="1" max="365"')}</div>
      <div data-when="after">${select('after', 'Mission à terminer', choices([['', 'Choisir…'], ...d.tasks.map((t) => [t.id, t.text.slice(0, 65)])]), '')}
        <div data-transfer>${toggle('useResult', 'Joindre sa réponse à la consigne de cette IA (4 000 caractères maximum)')}</div></div>
      <div data-kind="action">${select('actionId', 'Action du projet', choices([['', 'Choisir…'], ...(info.actions || []).map((a) => [a.id, a.label])]), '')}
        <p data-action-detail></p></div>
      ${editText('text', 'Consigne ou titre', seed.text ?? 'Bilan de mes travaux', 4000)}
      <p data-task-help></p>
      <div data-kind="ask reminder">${toggle('private', 'Uniquement sur le PC, sans cloud', !!seed.private)}</div>
      <div data-kind="action agy claude codex panel">${toggle('confirm', 'Je confirme cette mission et son périmètre.')}</div>
      <div class="dn-row">${save('Enregistrer la mission')}${button('rights', 'Autorisations', '', 'dn-text')}</div>
    </form>
    <h3>Suivi des missions</h3><div class="dn-stack" data-task-list>${taskList(d)}</div>
  </div>`;
};
export const taskList = (d) =>
  d.tasks.map(taskRow).join('') || '<p>Aucune mission pour cette conversation.</p>';
export function changeTask(form, d, info) {
  const f = form.elements,
    kind = f.kind.value,
    when = f.when.value;
  for (const attr of ['kind', 'when'])
    for (const div of form.querySelectorAll('[data-' + attr + ']')) {
      div.hidden = !div.dataset[attr].split(' ').includes(f[attr].value);
      div.querySelectorAll('input,select').forEach((el) => {
        el.disabled = div.hidden;
      });
    }
  const action = info.actions?.find((a) => a.id === f.actionId.value);
  form.querySelector('[data-transfer]').hidden = !['ask', 'codex', 'agy', 'claude', 'panel'].includes(kind);
  const desc = form.querySelector('[data-action-detail]');
  desc.textContent = action
    ? (action.effect === 'modifie' ? 'Modifie des fichiers · uniquement maintenant. ' : 'Lecture seule. ') +
      action.command
    : 'Seules les actions déclarées et autorisées pour le projet sont utilisables.';
  const needs =
    when === 'after' ? 4 : kind === 'action' ? 3 : ({ brief: 0, review: 0, reminder: 0, ask: 1 }[kind] ?? 2);
  form.querySelector('[data-priority]').hidden =
    when === 'now' || !['ask', 'agy', 'codex', 'panel'].includes(kind);
  form.querySelector('[data-task-help]').textContent =
    (d.rights.level < needs ? 'Niveau ' + needs + ' requis. ' : '') +
    (kind === 'brief'
      ? 'État du projet sélectionné et fils récents. Sans projet, tu obtiens uniquement les compteurs globaux. Aucun appel IA.'
      : kind === 'review'
        ? 'État, journal, prochaines étapes et demandes d’accord pour ta sélection. Sans appel IA.'
        : kind === 'reminder'
          ? 'Le rappel apparaîtra dans cette discussion et dans Activité.'
          : kind === 'ask'
            ? 'Dot suivra le profil actif au moment de la demande. Les données privées restent sur le PC.'
            : kind === 'action'
              ? 'Aucune commande libre. Une modification nécessite ton accord immédiat.'
              : 'Partage avec les IA choisies de la consigne, de l’état, des derniers extraits du journal et des titres des fils du projet. Les avis portent sur ces éléments, sans accès direct au dossier. Active le partage dans Autorisations.');
  f.confirm.required = !f.confirm.disabled;
}

export function memoryPage(d, project, seed = {}, section = 'notes') {
  const head = `<div class="dn-page"><h2>Mémoire</h2>${memoryNav(section)}`;
  if (section === 'habits') return head + habitsPage(d) + '</div>';
  if (section === 'digests') return head + digestsPage(d) + '</div>';
  if (section === 'search') return head + searchPage(d) + '</div>';
  return `${head}
    <p>Les souvenirs locaux sont utilisés en mode Local ou Confidentiel. Tu choisis ce que Dot peut transmettre.</p>
    <form class="dn-card dn-form" data-form="memory" data-id="${esc(seed.id || '')}" data-turn="${esc(seed.turnId || '')}" data-habit="${esc(seed.habitId || '')}">
      ${select('category', 'Type de souvenir', categories, seed.category || 'note')}
      ${editText('text', seed.id ? 'Modifier le souvenir' : 'À retenir', seed.text || '', 1200, 'Ex. Je préfère recevoir une synthèse courte le matin.')}
      <div class="dn-pair">${select('projectId', 'Portée', choices([...(seed.projectId || (seed.turnId && project) ? [] : [['', 'Tous mes projets']]), ...d.projects.filter((p) => p.id === project).map((p) => [p.id, p.name])]), seed.projectId ?? project)}
        ${input('expires', 'Expiration facultative', localDate(seed.expires), 'type="datetime-local"')}</div>
      ${seed.protected ? '<small>Souvenir issu d’une réponse privée. Réservé au PC.</small>' : toggle('private', 'Local uniquement', seed.private !== false)}${toggle('pin', 'Prioritaire', seed.pin)}
      <div class="dn-row">${save(seed.id ? 'Modifier' : 'Retenir')}${seed.id || seed.turnId ? button('tab-memory', 'Annuler') : button('export', 'Exporter mes souvenirs', '', 'dn-text')}</div>
    </form>
    <h3>Souvenirs de cette discussion</h3><div class="dn-stack">
    ${
      d.memory
        .map(
          (m) => `<div class="dn-card" data-id="${esc(m.id)}">
      <small>${m.pin ? 'Prioritaire · ' : ''}${esc(categories[m.category] || 'Note')} · ${m.projectId ? 'Ce projet' : 'Global'} · ${m.private ? 'Local' : 'Partage autorisé'} · ${esc(m.source)} · ${date(m.at)}</small>
      <p class="dn-body">${esc(m.text)}</p>${m.expires ? '<small>' + (Date.parse(m.expires) < Date.now() ? 'Expiré' : 'Expire le') + ' ' + date(m.expires) + '</small>' : ''}
      <div class="dn-row">${button('mem-edit', 'Modifier', '', 'dn-text')}${button('mem-delete', 'Oublier', '', 'dn-text')}</div>
    </div>`,
        )
        .join('') || '<p>Aucun souvenir enregistré.</p>'
    }
    </div></div>`;
}
const sections = {
  general: 'Identité',
  models: 'Modèles',
  budget: 'Quotas',
  profiles: 'Profils',
  rights: 'Autorisations',
  links: 'Sources',
  mobile: 'Mobile',
  voice: 'Appel',
};
export function settingsPage(d, r, section, project, info, audio) {
  const s = d.settings,
    p = s.projects?.[project] || {},
    pref = audio.prefs;
  const cloud = choices(
    [
      ...new Set([
        s.cloud,
        s.power,
        'gpt-6-luna',
        'gpt-6.1-terra',
        'gpt-6.2-sol',

        ...(r?.cloudModels || []).map((m) => m.name),
      ]),
    ]
      .filter((k) => !/astra/i.test(k))
      .map((k) => [k, model(k)]),
  );
  const local = choices(
    [...new Set([s.local, 'qwen3.5:9b', 'gemma4:12b', ...(r?.models || []).map((m) => m.name)])].map((k) => [
      k,
      k,
    ]),
  );
  let content = '';
  if (d.remote && section !== 'mobile') section = 'voice';
  if (section === 'mobile') content = mobileForm(d);
  if (section === 'general')
    content = `<form class="dn-card dn-form" data-form="general">
    <div class="dn-pair">${input('name', 'Prénom', s.name, 'maxlength="32" required')}${select('color', 'Couleur', { iris: 'Iris', ocean: 'Océan', copper: 'Cuivre', rose: 'Rose', jade: 'Jade' }, s.color)}</div>
    ${editText('style', 'Style de réponse', s.style, 900, 'Ex. Tutoie-moi et commence par les décisions importantes.')}
    <small>Le prénom et le style accompagnent les questions, y compris dans le cloud.</small>
    ${toggle('memory', 'Utiliser la mémoire, les habitudes et les résumés', s.memory)}
    <div class="dn-row dn-wrap dn-pack">${button('memory-habits', 'Habitudes', '', 'dn-text')}${button('memory-digests', 'Résumés', '', 'dn-text')}</div>
    ${toggle('monitor', 'Prévenir quand un travail se termine ou attend une décision', s.monitor)}
    ${input('waitMinutes', 'Attendre avant une alerte d’accord (minutes)', s.waitMinutes, 'type="number" min="0" max="1440" required')}
    <small>0 pour une alerte immédiate. Les demandes d’accord NEXUS expirent au bout de dix minutes.</small>
    ${toggle('watchResources', 'Signaler le retour des quotas et la fin des travaux graphiques', s.watchResources)}
    ${toggle('spokenEvents', 'Annoncer les événements pendant les appels, sauf en jeu ou la nuit', s.spokenEvents)}
    <div>${button('quiet', s.quietUntil > Date.now() ? 'Réactiver les annonces' : 'Silence pendant une heure', 'clock', 'dn-text')}</div>
    ${toggle('enabled', 'Activer mon assistant', s.enabled)}
    <div class="dn-row dn-wrap">${save()}${button('erase', 'Effacer cette conversation', '', 'dn-danger dn-text')}</div>
    <small>Effacer la discussion retire aussi les résumés et habitudes associés. Tes souvenirs et missions restent enregistrés séparément.</small></form>`;
  if (section === 'models')
    content = `<form class="dn-card dn-form" data-form="models">
    <h3>Qui te répond ?</h3>
    <p>En mode GPT + soutien local, GPT tient la conversation. Le PC prend les travaux de fond en priorité et répond quand le quota devient faible. Le mode Économie garde les réponses sur ce PC. Choisis Confidentiel pour exclure tes messages des prochains contextes cloud.</p>
    ${toggle('support', 'Préparer les synthèses en arrière-plan avec le modèle local', s.support)}
    <small>Sur le PC uniquement, hors jeu et sur carte disponible, à partir du niveau Assistant. Les synthèses restent liées à leur discussion. La préparation cède la place à tes demandes.</small>
    ${select('local', 'Modèle sur le PC', local, s.local)}
    ${toggle('cpuBackup', 'Accepter le secours sur processeur pour les conversations', s.cpuBackup)}
    <small>${esc(r?.cpuReady ? 'Qwen3 1,7 B disponible sur le processeur.' : r?.cpuBlock || 'Vérification du modèle CPU en cours.')} Il prend le relais quand le GPU et GPT sont indisponibles, y compris si tu imposes le local. Contexte réduit, réponses plus simples. Le mode Processeur seul permet aussi de le choisir directement.</small>
    <small>${r?.ollama ? 'Ollama est disponible. Les modèles absents ne seront pas téléchargés.' : 'Ollama sera lancé à la demande sur le PC si la carte est disponible.'}</small>
    <div class="dn-pair">${select('cloud', 'Cloud avec ChatGPT', cloud, s.cloud)}${select('power', 'Performance', cloud, s.power)}</div>
    ${select('effort', 'Effort de Codex', efforts, s.effort)}
    ${toggle('smart', 'Utiliser Performance pour les questions complexes en mode GPT ou Auto', s.smart)}
    <p><b>GPT-6.3 Astra</b> est disponible pour un avis ponctuel. Dis « Demande à Astra… » ou choisis-le avec l’étoile. Vérifie la question puis confirme à l’écran. Seule cette question est transmise, sans historique ni document.</p>
    <small>Estimation locale par indices dans la demande. Les profils Travail, Gaming, Nuit et Confidentiel gardent la priorité. Dot respecte tes choix manuels et le seuil d’économie.</small>
    <p>${r?.cloudModels?.length ? 'Modèles annoncés par Codex et choix habituels.' : 'Les modèles seront revérifiés avant le premier envoi.'} Dot refuse les clés API.</p>
    <div>${button('section-budget', 'Gérer les quotas', '', 'dn-text')}</div>
    <div class="dn-row">${save()}${button('refresh-models', 'Actualiser', 'rotate', 'dn-text')}</div>
  </form>`;
  if (section === 'budget') content = budgetForm(s, r);
  if (section === 'profiles')
    content = `<form class="dn-card dn-form" data-form="profiles">
    ${select('profile', 'Profil par défaut', profiles, s.profile)}
    <p>Dis « Je vais au travail » pour privilégier le PC si les ressources sont disponibles. « Je suis rentré » laisse la carte libre. « Je vais jouer » suspend les modèles de conversation locaux et les annonces. « Reprends le planning habituel » annule le profil temporaire. Les créneaux confidentiels restent prioritaires.</p>
    ${input('cooldown', 'Attente après un jeu (secondes)', s.cooldown, 'type="number" min="0" max="1800" required')}
    <h3>Raccourcis vocaux</h3><p>« Je suis rentré » pour Maison, « je vais jouer » pour Gaming, « je pars au travail », « je vais me coucher », « je suis en réunion ». Précise une durée, par exemple « pour deux heures ». « Économise mes quotas aujourd’hui » bloque les réponses cloud jusqu’à minuit.</p>
    <h3>Créneaux automatiques</h3>
    <small>Heure du PC NEXUS. Le premier créneau correspondant gagne. Le profil Confidentiel manuel est prioritaire.</small>
    <div data-periods class="dn-stack">${s.schedule.map(period).join('')}</div>
    <div class="dn-row">${button('add-period', 'Ajouter un créneau', 'plus', 'dn-text')}${save()}</div>
    ${bool(s.overrideUntil > Date.now(), '<small>Le choix manuel s’applique ' + (s.overrideUntil === Number.MAX_SAFE_INTEGER ? 'jusqu’au prochain changement' : 'jusqu’au ' + date(s.overrideUntil)) + '. Enregistrer ici réactive le calendrier.</small>')}
  </form>`;
  if (section === 'rights')
    content = `<form class="dn-card dn-form" data-form="rights">
    ${select('autonomy', 'Plafond pour tous les projets', levels, s.autonomy)}
    ${toggle('sessionNotes', 'Préparer des fiches de sessions locales en mode Travail ou Nuit (niveau 1)', s.sessionNotes)}
    ${toggle('remote', 'Autoriser le chat et les appels via mon accès Tailscale existant', s.remote)}
    ${toggle('mobileProfiles', 'Autoriser les profils temporaires depuis mon téléphone', s.mobileProfiles)}
    ${toggle('mobileReports', 'Partager sur mobile le bilan des projets sélectionnés', s.mobileReports)}
    ${toggle('mobileAstra', 'Permettre une demande Astra confirmée depuis la page mobile', s.mobileAstra)}
    <small>Depuis un autre appareil, les réglages, les actions et les échanges privés sont indisponibles. L’accès distant se coupe en mode local strict.</small>
    ${
      project
        ? `<hr><h3>${esc(d.projects.find((x) => x.id === project)?.name)}</h3>
      ${select('level', 'Plafond de ce projet', levels, p.level ?? 1)}
      ${toggle('private', 'Forcer le mode confidentiel pour tout ce projet', p.private)}
      ${toggle('readSessions', 'Lire localement les dernières réponses des fils de ce projet pour les bilans', p.readSessions)}
      ${toggle('mobileSummary', 'Inclure le nom du projet et son avancement sur mobile, sans messages', p.mobileSummary)}
      ${toggle('share', 'Autoriser le contexte du projet dans le cloud', p.share)}
      ${toggle('t3', 'Autoriser les plans T3 avec confirmation sur ce PC', p.t3)}
      <small>Niveau Enchaînement et partage requis. Un agent T3 peut modifier le projet selon les droits de son fil. Dot ne répond jamais aux demandes de permission.</small>
      <small>État du projet, 3 extraits du journal et titres récents. Un fil joint ajoute ses derniers échanges. Sans autorisation, tes nouveaux messages cloud restent possibles sans ce contexte. Le mode confidentiel bloque tout envoi.</small>
      ${info.actions?.length ? '<h4>Actions de projet autorisées</h4>' + info.actions.map((a) => toggle('action-' + a.id, a.label + ' · ' + a.effect, p.actions?.includes(a.id))).join('') : ''}`
        : '<p>Choisis un projet en haut pour régler ses droits. Les actions et les avis sont désactivés dans la discussion générale.</p>'
    }
    <p>Le plafond le plus bas s’applique. Les modifications nécessitent un clic de confirmation pour chaque lancement.</p>${save()}
  </form>`;
  if (section === 'links') {
    const sources = {
      off: 'Désactivé',
      files: 'Dossier dédié sur ce PC',
      outlook: 'Outlook classique déjà ouvert',
    };
    content = `<form class="dn-card dn-form" data-form="links">
       <h3>Calendrier et messagerie</h3>
       <p>Lecture à la demande sur ce PC. Aucun envoi, aucun marquage comme lu. La liste ne rejoint ni la conversation ni le contexte des modèles.</p>
       ${select('agenda', 'Agenda', sources, s.agenda)}
       ${select('courrier', 'Boîte de réception', sources, s.courrier)}
       <small>Dans data/.local/dot-sources, place les fichiers .ics dans agenda et les fichiers .eml dans courrier. Outlook classique sur Windows peut aussi fournir les événements et les en-têtes de la boîte de réception principale.</small>
       <div>${save('Enregistrer les sources')}</div>
       <div class="dn-row dn-wrap">${s.agenda !== 'off' ? button('read-agenda', 'Voir mon agenda', '', 'dn-text') : ''}${s.courrier !== 'off' ? button('read-courrier', 'Voir mes mails', '', 'dn-text') : ''}</div>
       <small>En appel sur le PC, dis « Montre mon agenda » ou « Montre mes mails ». Dot annonce le nombre à l’oral et affiche les détails uniquement à l’écran.</small></form>`;
  }
  if (section === 'voice')
    content = `<form class="dn-card dn-form" data-form="voice">
    <h3>${d.voice ? 'Voix françaises sur processeur' : 'Voix non installées'}</h3>
    ${select('dictation', 'Dictée sur le PC', { precise: 'Précise · Whisper Small', light: 'Légère · Base puis Small si besoin' }, pref.dictation || 'precise')}
    <small>La dictée précise peut prendre un peu plus de temps. Les deux options utilisent le processeur du PC. Pour vérifier ce que Dot entend sans lancer de commande ni interroger un modèle de conversation, choisis « Essai de dictée » dans Écoute.</small>
    ${toggle('longPause', 'Attendre 0,9 seconde de silence avant de répondre', pref.longPause)}
    ${toggle('fast', 'Réponse rapide en appel', pref.fast)}
    <small>La transcription commence pendant la pause. En hybride, les questions simples et courtes à Luna passent d’Équilibré à Rapide, y compris sur mobile. Les choix ponctuels restent prioritaires.</small>
    ${d.remote ? '' : input('dictionary', 'Vocabulaire de la dictée sur PC', s.dictionary || '', 'maxlength="300" placeholder="Nexus, Dot, Astra, Qwen…"') + '<small>Ajoute des noms et des sigles publics séparés par des virgules. Ce réglage aide la reconnaissance locale. Le texte dicté peut ensuite être transmis selon le mode sélectionné.</small>'}
    <div class="dn-pair">${select('voice', 'Voix', { siwis: 'Siwis', tom: 'Tom' }, pref.voice)}${select('mode', 'Écoute', hands, pref.mode)}</div>
    <p>En mode mot d’appel, commence chaque phrase par « ${esc(s.name)} ». La transcription reste sur le PC NEXUS jusqu’à la détection du prénom. Avec F8 dans l’onglet, coupe le micro ou maintiens la touche pour parler.</p>
    <div class="dn-pair">${input('rate', 'Vitesse', pref.rate, 'type="number" min="0.7" max="1.5" step="0.05" required')}${input('volume', 'Volume (%)', Math.round(pref.volume * 100), 'type="range" min="0" max="100"')}</div>
    <div class="dn-pair">${select('mic', 'Micro', { '': 'Par défaut' }, '')}${select('output', 'Sortie audio', { '': 'Par défaut' }, '')}</div>
    <small>Les périphériques apparaissent après autorisation du micro. Les changements de périphérique s’appliquent au prochain appel. Le son reste en mémoire. Les échanges de discussion sont conservés comme messages. L’essai affiche seulement la dernière dictée jusqu’au changement de mode ou au raccrochage.</small>
    <div class="dn-row">${save()}${button('test-voice', 'Écouter la voix', 'play', 'dn-text')}</div>
  </form>${latencyPanel()}`;
  return `<div class="dn-page"><h2>Réglages</h2><div class="dn-subnav">
    ${Object.entries(sections)
      .filter(([id]) => !d.remote || id === 'voice' || id === 'mobile')
      .map(([id, label]) => button('section-' + id, label, '', section === id ? 'dn-selected' : 'dn-text'))
      .join('')}</div>${content}</div>`;
}
export function period(p = { profile: 'work', start: '08:00', end: '17:00', days: [1, 2, 3, 4, 5] }) {
  return `<div class="dn-period"><div class="dn-row dn-wrap">
    ${select('dayProfile', 'Profil', profiles, p.profile)}${input('from', 'De', p.start, 'type="time" required')}
    ${input('to', 'À', p.end, 'type="time" required')}${mini('remove-period', 'Enlever le créneau', 'close')}
  </div><div class="dn-days">${[1, 2, 3, 4, 5, 6, 0].map((i) => toggle('day-' + i, days[i].slice(0, 3), p.days.includes(i))).join('')}</div></div>`;
}
export function profileForm(d) {
  return `<form class="dn-form" data-form="quick">
    ${select('profile', 'Profil actif', profiles, d.rights.profile)}
    ${select('duration', 'Durée', d.settings.profile === 'private' ? { 0: 'Changer le profil par défaut' } : { 0: 'Profil par défaut et créneaux', 1: 'Une heure', 4: 'Quatre heures', 8: 'Huit heures', 999: 'Jusqu’au prochain changement' }, d.settings.profile !== 'private' && d.settings.schedule.length ? 4 : 0)}
    <div class="dn-row">${save('Appliquer')}${button('section-profiles', 'Créneaux', '', 'dn-text')}</div>
  </form>`;
}
export function brainForm(d) {
  return `<form class="dn-form" data-form="turn">
    ${select('mode', 'Pour une réponse', { '': 'Réglage habituel', local: 'Local uniquement', cpu: 'Processeur seul', private: 'Confidentiel', cloud: 'Cloud', power: 'Performance', astra: 'GPT-6.3 Astra · sur accord' }, '')}
    ${select('effort', 'Effort pour cette réponse', { '': 'Effort habituel', ...efforts }, '')}
    <small>Ce choix vaut pour la prochaine question, écrite ou dictée. Les modes Local, Processeur seul et Confidentiel restent prioritaires.</small>
    <div class="dn-row">${save('Appliquer')}${button('models', 'Modèles', '', 'dn-text')}</div>
  </form>`;
}
