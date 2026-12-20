import {
  h,
  icon,
  btn,
  opt,
  pill,
  title,
  mini,
  date,
  number,
  warningLines,
  toggle,
  empty,
  bulletin,
} from './components.mjs';

export const views = {
  chat: 'Discussion',
  focus: 'À suivre',
  sources: 'Sources',
  memory: 'Mémoire',
  settings: 'Réglages',
};
export const effortNames = { low: 'Rapide', medium: 'Équilibré', high: 'Approfondi', xhigh: 'Très poussé' };
const modes = {
  off: 'Désactivée',
  local: 'Locale',
  qwen: 'Locale + Qwen',
  luna: 'Locale + Luna',
  helium: 'Locale + Helium',
};
const configLabel = (g) =>
  g.kind === 'project'
    ? [
        'État et journal',
        g.sessions ? 'sessions autorisées' : '',
        g.docs ? 'Obsidian' : '',
        g.git ? 'Git local' : '',
      ]
        .filter(Boolean)
        .join(' · ')
    : g.kind === 'github'
      ? 'Versions et tickets publics'
      : 'Import local uniquement';
const iconSource = (g) =>
  ({ project: 'folder', github: 'web', agenda: 'calendar', courrier: 'inbox' })[g.kind] || 'sources';
export const grantLabel = (c, scope) =>
  scope.length > 1
    ? scope.length + ' sources'
    : c.grants.find((x) => x.key === scope[0])?.name || 'Choisir les sources';

export function side(s, view, chat) {
  const count = s.observation.proposals.length;
  const item = (k) =>
    `<button data-do="nav" data-id="${k}" class="nav ${k === view ? 'on' : ''}" ${k === view ? 'aria-current="page"' : ''}>${icon(k, 19)}<span>${views[k]}</span>${k === 'focus' && count ? '<b>' + count + '</b>' : ''}</button>`;
  return `<div class="brand"><img src="/icon.svg" width="32" height="32" alt="">Dot<span>6</span>${btn('menu', '', 'close', '', 'iconbtn mobile', 'Fermer le menu')}</div>
    ${btn('new', 'Nouvelle discussion', 'add', '', 'new')}
    <nav>${Object.keys(views).slice(0, 4).map(item).join('')}</nav>
    <div class="rail-h">Discussions ${!s.config.keep ? icon('clock', 14) : ''}</div>
    <div class="threads">${s.chats
      .map(
        (c) => `<div class="thread ${chat.id === c.id && view === 'chat' ? 'selected' : ''}">
      ${btn('openChat', c.title, '', c.id, 'thread-name', c.title)}
      ${btn('deleteChat', '', 'trash', c.id, 'iconbtn', 'Supprimer cette discussion')}</div>`,
      )
      .join('')}</div>
    <div class="rail-foot">${item('settings')}<div class="localmark"><span></span>${s.demo ? 'Données fictives' : 'Sur ce PC'}<small>v6.0</small></div></div>`;
}
export function header(s, view, chat) {
  return `<div class="bar-title">${btn('menu', '', 'menu', '', 'iconbtn mobile', 'Ouvrir le menu')}
    <b>${views[view]}</b>${view === 'chat' && chat.scope.length ? '<span class="sep">/</span><span class="ellipsis">' + h(grantLabel(s.config, chat.scope)) + '</span>' : ''}
    ${s.demo ? pill('Démo', 'lilac') : ''}</div>
    <div class="actions">
      ${s.demo && !s.config.paused ? btn('demoStep', 'Simuler un changement', 'play', '', 'secondary small sim') : ''}
      ${!s.config.paused ? btn('scan', '', 'refresh', '', 'iconbtn', 'Actualiser les preuves') : ''}
      ${btn('pause', s.config.paused ? 'Reprendre' : 'Pause', s.config.paused ? 'play' : 'pause', '', s.config.paused ? 'primary small' : 'quiet small')}</div>`;
}
export function splash(s, chat) {
  const n = s.observation.notice;
  if (s.config.paused)
    return empty(
      'Dot est en pause',
      'Lecture des sources, veille et modèles sont suspendus.',
      btn('pause', 'Reprendre', 'play', '', 'primary'),
    );
  return `<div class="splash ${n ? 'hasNotice' : ''}">
    <div class="orb" aria-hidden="true"><div></div></div>
    <p class="eyebrow">${s.demo ? 'DÉMONSTRATION · DONNÉES FICTIVES' : 'DOT · ASSISTANT PERSONNEL'}</p>
    <h1>${n ? 'Un point mérite ton attention.' : chat.scope.length ? 'On fait le point ?' : 'Par où on commence ?'}</h1>
    ${
      n
        ? bulletin(n, true)
        : `<p class="intro">${
            chat.scope.length
              ? 'Je peux vérifier les dernières preuves de tes sources ou suivre un engagement.'
              : 'Choisis un projet à suivre, un modèle pour discuter ou demande-moi un rappel. Tu gardes la main sur ce qui quitte ce PC.'
          }</p>`
    }
    ${!chat.scope.length ? `<div class="start">${btn(s.config.grants.length ? 'scope' : 'addSource', s.config.grants.length ? 'Choisir les sources' : 'Relier une source', 'sources', '', 'primary')}${btn('nav', 'Voir mes réglages', 'settings', 'settings', 'secondary')}</div>` : ''}
    <div class="questions">
      ${chat.scope.length ? btn('sample', 'Fais le point', 'focus', 'Fais le point sur mes projets', 'suggestion') + btn('sample', 'Qui attend ma réponse ?', 'chat', 'Qui attend ma réponse ?', 'suggestion') : ''}
      ${btn('sample', 'Créer un rappel', 'clock', 'Rappelle-moi de tester Dot demain à huit heures', 'suggestion')}
    </div>
    ${s.demo ? '<p class="sim-help">Essaie « Tu me dis quand Codex a fini ? » puis simule un changement.</p>' : ''}</div>`;
}
export function compose(s, chat, web, deep) {
  const c = s.config,
    disabled = c.paused ? 'disabled' : '';
  const spec = s.models[chat.model];
  return `<div class="composer-wrap"><div id="activity" aria-live="polite"></div><form id="messageForm" class="composer">
    <textarea id="question" name="question" maxlength="3400" rows="2" ${disabled} aria-label="Message pour Dot" placeholder="${c.paused ? 'Dot est en pause' : web ? 'Que veux-tu vérifier sur le Web public ?' : 'Écris à Dot…'}"></textarea>
    <div class="toolbar">
      <div class="toolbar-left">
        <button type="button" class="source-chip" data-do="scope" title="Choisir les sources">${icon('sources', 16)}<span>${h(web ? 'Web isolé' : grantLabel(c, chat.scope))}</span>${icon('chevron', 13)}</button>
        ${btn('web', 'Web', 'web', '', 'tool ' + (web ? 'active' : ''), 'Recherche Web publique', 'aria-pressed="' + web + '"')}
        ${btn('details', '', 'book', '', 'iconbtn ' + (deep ? 'active' : ''), 'Joindre davantage de contexte', 'aria-pressed="' + deep + '"')}
      </div>
      <div class="toolbar-right">
        <label class="picker"><span class="tiny-dot"></span><select id="model" aria-label="Modèle" ${disabled}>
         ${Object.entries(s.models)
           .map(([v, m]) => opt(v, m.name, chat.model, s.demo && v !== 'local'))
           .join('')}</select>${icon('chevron', 13)}</label>
        ${spec.efforts.length > 1 ? `<label class="picker effort"><select id="effort" aria-label="Effort">${spec.efforts.map((k) => opt(k, effortNames[k], chat.effort)).join('')}</select>${icon('chevron', 13)}</label>` : ''}
        ${!s.demo ? btn('mic', '', 'mic', '', 'iconbtn', 'Dicter sur le PC', disabled) : ''}
        <button id="submit" class="round" type="submit" aria-label="Envoyer" title="Envoyer" ${disabled}>${icon('arrow', 21)}</button>
      </div>
    </div>
  </form>
  <div class="under">${icon('shield', 14)}<span>${
    web
      ? 'Question seule, sans historique ni pièce privée.'
      : chat.model === 'local'
        ? 'Bilan local · aucun quota IA'
        : chat.model === 'qwen'
          ? 'Calcul sur le PC après contrôle des ressources'
          : 'Aperçu avant chaque envoi · ' + (chat.model === 'helium' ? 'forfait Gemini' : 'forfait Codex')
  }</span>
    ${chat.model !== 'local' && !web && chat.scope.length ? btn('local', 'Bilan local', '', '', 'once', 'Utiliser les sources du PC pour cette question, sans changer le modèle', disabled) : ''}
    ${!c.keep ? '<span class="temporary">Discussion temporaire</span>' : ''}</div></div>`;
}
export function focus(s) {
  const f = s.observation,
    c = s.config;
  return (
    title(
      'À suivre',
      'Une suggestion en tête, les autres points à consulter quand tu veux.',
      btn('scan', 'Actualiser', 'refresh', '', 'secondary'),
    ) +
    `<div class="card slim row"><div><strong>Veille · ${modes[c.observe]}</strong><small>${f.at ? 'Dernier relevé le ' + date(f.at) : 'Aucun relevé depuis l’ouverture.'}</small></div>${btn('watch', 'Configurer', 'settings', '', 'quiet')}</div>
    ${warningLines([f.problem, ...f.warnings])}
    <div class="section-title"><h2>Signaux ${pill(f.proposals.length)}</h2>${s.demo ? btn('demoStep', 'Simuler', 'play', '', 'secondary small') : ''}</div>
    ${f.proposals.map((x) => bulletin(x)).join('') || empty('Aucun signal en attente', 'Les alertes liées à des preuves apparaîtront ici.')}
    <div class="section-title"><h2>Engagements</h2>${btn('addTask', 'Nouveau rappel', 'add', '', 'secondary')}</div>
    <div class="card stack">${s.tasks.map((t) => `<div class="row"><span><strong>${h(t.title)}</strong><small>${t.due ? date(t.due, true) : t.observed ? 'Résultat à consulter · ' + date(t.observed.at, true) : t.runKey ? 'Suivi d’un tour précis' : 'Suivi du fil · tour non vérifiable'}</small></span><div class="actions">${t.due ? btn('deferTask', '', 'clock', t.id, 'iconbtn', 'Reporter') : ''}${btn('removeTask', '', 'trash', t.id, 'iconbtn', 'Supprimer le suivi')}</div></div>`).join('') || '<p>Aucun rappel en cours.</p>'}</div>
    <p class="footnote">La veille fonctionne tant que le programme est ouvert sur le PC. Les suivis demandés restent actifs même sans veille générale. Les rappels échus réapparaissent au retour. Aucune action chez un tiers.</p>`
  );
}
export function sources(s) {
  const grants = s.config.grants;
  return (
    title(
      'Sources',
      'Chaque accès est indépendant. Aucun connecteur de compte partagé n’est importé.',
      s.demo ? '' : btn('addSource', 'Relier une source', 'add', '', 'primary'),
    ) +
    (s.demo
      ? ''
      : `<div class="card source"><h2>Google · lecture ponctuelle</h2>
    <p>Consulte tes mails, ton planning ou tes fichiers récents. Choisis ensuite les lignes à partager avec Antigravity. Aucun accès automatique.</p>
    ${btn('googleStatus', 'Vérifier mes accès', 'info', '', 'quiet small')}
    <div class="actions">${btn('google', 'Gmail', 'inbox', 'gmail', 'secondary small')}${btn('google', 'Agenda', 'calendar', 'calendar', 'secondary small')}${btn('google', 'Tâches', 'check', 'tasks', 'secondary small')}${btn('google', 'Drive', 'folder', 'drive', 'secondary small')}${btn('googleDisconnect', 'Déconnecter', 'close', '', 'quiet')}</div></div>`) +
    (grants
      .map(
        (
          g,
        ) => `<div class="card source"><div class="row"><span class="source-symbol">${icon(iconSource(g))}</span>
      <div class="grow"><h2>${h(g.name)}</h2><p>${h(configLabel(g))}</p></div>
      ${pill(g.share ? 'Partage sur accord' : 'Lecture locale', g.share ? 'lilac' : 'mint')}</div>
      ${s.imports[g.key] ? '<small>' + s.imports[g.key].count + ' éléments · ' + date(s.imports[g.key].at) + '</small>' : ''}
      <div class="actions">${btn('useSource', 'En discuter', 'chat', g.key, 'secondary small')}
      ${['agenda', 'courrier'].includes(g.key) ? btn('import', 'Importer', 'add', g.key, 'quiet') : ''}
      ${!s.demo ? btn('editSource', 'Accès', 'settings', g.key, 'quiet') + btn('revoke', 'Retirer', 'trash', g.key, 'quiet danger') : ''}
      </div></div>`,
      )
      .join('') ||
      empty(
        'Aucune source autorisée',
        'Ajoute un projet NEXUS, un dépôt GitHub public, un agenda ou des en-têtes de courrier.',
      )) +
    (s.demo
      ? ''
      : `<div class="card row"><div><h2>Agenda et courrier de NEXUS</h2><p>Consulter Outlook classique ou les fichiers déjà autorisés dans Dot V5. Aucune copie dans les discussions.</p></div>${btn('inboxes', 'Consulter', 'inbox', '', 'secondary small')}</div>`) +
    `<div class="card note"><h2>${icon('shield')} Ce qui peut quitter le PC</h2><p>Les sessions, fiches Obsidian, commits locaux et imports de fichiers restent sur cet appareil. Un relevé Google peut être partagé par sélection et code. La veille avec Helium ou Luna exige un accord distinct et exclut les comptes Google.</p>
    <p>Les recherches Web sont séparées des sources privées. GitHub reçoit le nom du dépôt public lorsque tu le consultes ou que la veille le relève.</p></div>`
  );
}
export function memory(s) {
  const list = s.memories;
  return (
    title(
      'Mémoire',
      'Tes souvenirs sont indépendants des documents des projets. Le stockage sur ce PC ne consomme aucun jeton.',
      btn('remember', 'Mémoriser', 'add', '', 'primary'),
    ) +
    `<div class="card stack">${toggle('memory', 'Utiliser les souvenirs pertinents', 'Ils sont choisis localement. Un envoi en ligne requiert une autorisation par souvenir.', s.config.memory)}
    ${toggle('keep', 'Garder les discussions sur ce PC', 'Sinon, elles disparaissent à l’arrêt du programme. La base locale n’est pas chiffrée.', s.config.keep)}</div>
    <div class="section-title"><h2>Souvenirs ${pill(list.length)}</h2></div>
    ${list.length ? '<input id="filterMem" type="search" placeholder="Rechercher dans les souvenirs" aria-label="Rechercher dans les souvenirs">' : ''}
    ${
      list
        .map(
          (m) => `<article class="card memory" data-memory="${h(m.id)}">
      <div class="row"><span class="muted">${h(m.scope?.length ? grantLabel(s.config, m.scope) : m.key ? grantLabel(s.config, [m.key]) : 'Personnel')} · ${date(m.at)}</span>${pill(m.share ? 'Envoi sur accord' : 'Privé', m.share ? 'lilac' : 'mint')}</div>
      <p>${h(m.text)}</p><div class="actions">${btn('editMemory', 'Modifier', 'edit', m.id, 'quiet small')}${btn('forget', 'Oublier', 'trash', m.id, 'quiet small danger')}</div></article>`,
        )
        .join('') ||
      empty('Pas encore de souvenir', 'Ajoute une préférence ou mémorise un extrait depuis une réponse.')
    }
    <p class="footnote">Oublier un souvenir retire sa fiche et la sélection automatique. Supprime séparément une discussion si elle reprend le même texte.</p>`
  );
}
export function settings(s) {
  const c = s.config,
    u = s.usage;
  return (
    title('Réglages', 'Décide ce que Dot peut consulter, à quel moment et avec quel modèle.') +
    `<div class="card stack"><h2>Modèles</h2>
    ${toggle('online', 'Autoriser les modèles en ligne', 'Luna, Sol et Astra via Codex. Helium via Antigravity. Chaque envoi manuel est prévisualisé.', c.online, s.demo)}
    ${toggle('web', 'Recherche Web intégrée', 'Sur demande avec Luna, Sol ou Astra. Aucun extrait de tes projets.', c.web, !c.online || s.demo)}
    ${toggle('qwen', 'Qwen sur ce PC', 'Ollama doit être prêt. La disponibilité du GPU est vérifiée avant le calcul.', c.qwen, s.demo)}
    <p class="footnote">Réserve du forfait à 20 %. Veille avec IA distante suspendue à 25 %. Jauge illisible, demande refusée. Aucun changement de modèle automatique.</p>
    </div>
    <div class="card stack"><h2>Initiatives</h2>
      <div class="row"><span><strong>Veille · ${modes[c.observe]}</strong><small>${c.backgroundSource ? h(grantLabel(c, [c.backgroundSource])) + ' · ' + u.automatic + '/' + c.budget + ' aujourd’hui' : 'Sans demande automatique à un modèle.'}</small></span>${btn('watch', 'Configurer', 'settings', '', 'secondary small')}</div>
      ${toggle('desktop', 'Alertes sur le PC', 'Si cet onglet est en arrière-plan, affiche une alerte sans nom ni contenu. L’onglet doit rester ouvert et actif. Une alerte ordinaire au plus toutes les 30 minutes. Les rappels et suivis demandés restent prioritaires.', c.desktop, s.demo)}
      ${toggle('silence', 'Mode discret', 'Masque les suggestions et les alertes sur le PC. Suspend les analyses automatiques par IA.', c.silence)}
    </div>
    <div class="card stack"><h2>Consommation du jour</h2>
      <div class="numbers">${mini('Départs', number(u.daily.reduce((a, x) => a + x.calls, 0)))}${mini('Analyses de fond', u.automatic)}${mini('Jetons mesurés', number(u.daily.reduce((a, x) => a + x.tokens, 0)))}</div>
      <div class="actions">${btn('quota', 'Quota Codex', 'refresh', 'codex', 'secondary', null, c.online ? '' : 'disabled')}${btn('quota', 'Quota Gemini', 'refresh', 'gemini', 'secondary', null, c.online ? '' : 'disabled')}</div>
      <small>Lecture du forfait sans question au modèle. Les jauges couvrent les autres usages du compte.</small>
      ${u.recent.map((x) => `<div class="row data"><span>${h(s.models[x.model]?.name)} · ${date(x.at)}${x.auto ? ' · veille' : ''}${x.web ? ' · Web' : ''}</span><b>${x.usage?.total != null ? number(x.usage.total) + ' jetons' : h({ done: 'Terminé', stopped: 'Interrompu', started: 'Départ enregistré', error: 'Échec' }[x.status])}</b></div>`).join('')}
    </div>
    <div class="card stack"><h2>Voix</h2><p>La dictée utilise le moteur du PC quand la V5 l’autorise. Tu peux relire chaque phrase et essayer tes propres corrections sans micro.</p>
      <div class="row"><span><strong>Signal du micro</strong><small>${s.demo ? 'Disponible en mode PC' : '3 secondes sur ce PC, sans enregistrement ni envoi'}</small></span>${btn('testMic', 'Tester mon micro', 'mic', '', 'secondary small', null, s.demo || c.paused ? 'disabled' : '')}</div>
      <div class="row"><span><strong>Vocabulaire de dictée</strong><small>${c.vocabulary.length} variante${c.vocabulary.length > 1 ? 's' : ''} sur le PC</small></span>${btn('vocabulary', 'Configurer', 'mic', '', 'secondary small')}</div>
    </div>
    <div class="card stack"><h2>Antigravity</h2><p>L’appel interactif d’Antigravity utilise Gemini Live chez Google. L’association est facultative.</p>
      <div class="actions">${btn('handoff', 'Préparer un bilan', 'send', '', 'secondary', 'Partager un bilan avec Antigravity', s.demo ? 'disabled' : '')}${btn('bridgeHelp', 'Fonctionnement', 'info', '', 'quiet')}</div>
    </div>
    <div class="card row"><div><strong>Fermer Dot V6</strong><small>NEXUS et les autres programmes continuent de fonctionner.</small></div>${btn('shutdown', 'Fermer', 'stop', '', 'quiet danger')}</div>`
  );
}
