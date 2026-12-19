// Reconnaissance déterministe des demandes de l’utilisateur, avant tout envoi.
// Jamais appelée avec une sortie de modèle. Une proposition n’accorde aucune autorisation.
import { projectQuestion, reportWords } from './bilan.mjs';
const weekdays = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const numbers = [
  'zéro',
  'une',
  'deux',
  'trois',
  'quatre',
  'cinq',
  'six',
  'sept',
  'huit',
  'neuf',
  'dix',
  'onze',
  'douze',
  'treize',
  'quatorze',
  'quinze',
  'seize',
  'dix-sept',
  'dix-huit',
  'dix-neuf',
  'vingt',
  'vingt et une',
  'vingt-deux',
  'vingt-trois',
  'vingt-quatre',
  'vingt-cinq',
  'vingt-six',
  'vingt-sept',
  'vingt-huit',
  'vingt-neuf',
  'trente',
];
const number = (value) => {
  const clean = value
    .toLowerCase()
    .replace(/^un$/, 'une')
    .replace(/^(dix|vingt) (?!et )/, '$1-');
  return /^\d+$/.test(clean) ? Number(clean) : numbers.indexOf(clean);
};
const quantity =
  '(\\d{1,3}|' +
  [...numbers]
    .reverse()
    .map((n) => n.replace('-', '[- ]'))
    .join('|') +
  '|un)';
const timeRx = new RegExp(
  '^(?:à|a|vers)\\s+(' +
    quantity +
    '\\s*(?:heures?|h|:)(?:\\s*([0-5]?\\d|et demie?|et quart|quinze|trente|quarante[- ]cinq)(?:\\s+minutes?)?)?|midi|minuit)(?=$|[, .])',
  'iu',
);
const delayRx = new RegExp('^dans\\s+' + quantity + '\\s*(minutes?|min|heures?|h|jours?)(?=[,. ]|$)', 'iu');
const dayRx = new RegExp(
  '^(?:(chaque|tous les)\\s+)?(après-demain|demain|aujourd[’\\x27]hui|ce soir|jours?|matins?|soirs?|(?:' +
    weekdays.join('|') +
    ')s?)(?=$|[, .])',
  'iu',
);
const trim = (s) => s.replace(/^[\s,.:;!?–-]+/u, '').trim();
const message = (s) =>
  trim(s)
    .replace(/^(?:de |d['’]|que )/iu, '')
    .trim();
export const localDate = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
function schedule(value, now) {
  let rest = trim(value);
  const delay = rest.match(delayRx);
  if (delay) {
    const n = number(delay[1]);
    const d = new Date(now);
    if (!(n > 0)) return null;
    const unit = delay[2][0].toLowerCase();
    if (unit === 'j') d.setDate(d.getDate() + n);
    else d.setTime(+d + n * (unit === 'h' ? 3600000 : 60000));
    return { when: 'once', at: d.toISOString(), rest: message(rest.slice(delay[0].length)) };
  }
  const day = rest.match(dayRx);
  const label = day?.[2].toLowerCase() || '';
  const repeat = !!day?.[1];
  if (day) rest = trim(rest.slice(day[0].length));
  const time = rest.match(timeRx);
  if (!time) return null;
  let hour = time[2] ? number(time[2]) : time[1].toLowerCase() === 'midi' ? 12 : 0;
  const minuteWord = (time[3] || '0').toLowerCase();
  const minute = /demi|trente/.test(minuteWord)
    ? 30
    : /quart|quinze/.test(minuteWord)
      ? 15
      : /quarante/.test(minuteWord)
        ? 45
        : Number(minuteWord);
  if (/soir/.test(label) && hour < 12) hour += 12;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  const clock = [hour, minute].map((n) => String(n).padStart(2, '0')).join(':');
  const weekday = weekdays.indexOf(label.replace(/s$/, ''));
  rest = message(rest.slice(time[0].length));
  if (repeat) {
    if (weekday >= 0) return { when: 'weekly', clock, weekday, rest };
    if (/^(jours?|matins?|soirs?)$/.test(label)) return { when: 'daily', clock, rest };
    return null;
  }
  const target = new Date(now);
  target.setHours(hour, minute, 0, 0);
  let offset = label === 'demain' ? 1 : label === 'après-demain' ? 2 : 0;
  if (weekday >= 0) offset = (weekday - now.getDay() + 7) % 7 || (+target <= +now ? 7 : 0);
  if (!label && +target <= +now) offset = 1;
  target.setDate(target.getDate() + offset);
  if (+target <= +now || target.getHours() !== hour) return null;
  return { when: 'once', at: target.toISOString(), rest };
}

export function commandIntent(input, now = new Date()) {
  const source = input
    .trim()
    .match(
      /^(?:(?:affiche|montre|lis)(?:[- ]moi)? (?:mes |mon |le |les )?|\/)(agenda|calendrier|courrier|mails?|courriels?|e-mails?|rendez-vous)(?: (?:de la semaine|récents))?[.?!]*$/iu,
    );
  if (source)
    return {
      type: 'source',
      kind: /agenda|calendrier|rendez-vous/iu.test(source[1]) ? 'agenda' : 'courrier',
    };
  const raw = input.trim();
  if (/^(?:re)?passe (?:sur |en )(?:le )?mode [eé]co(?:nomique|nomie)?[.?!]*$/iu.test(raw))
    return { type: 'engine', mode: 'eco' };
  const search = raw.match(
    /^(?:\/souvenirs?|(?:cherche|recherche|retrouve)(?:[- ]moi)? dans (?:mes|tes|nos) souvenirs)[\s,:]+(.+)$/iu,
  );
  if (search) return { type: 'semantic', text: search[1].trim() };
  const value = raw.replace(/^(?:s['’]il te pla[îi]t|peux[- ]tu|tu peux)[,\s]+/iu, '').trim();
  const key = value
    .toLowerCase()
    .replace(/[.?!…]+$/u, '')
    .trim();
  if (/^(?:confirme|valide) (?:la coordination|le plan)$/iu.test(key))
    return { type: 'coord', action: 'confirm' };
  if (/^(?:annule|abandonne) (?:la proposition de coordination|le plan)$/iu.test(key))
    return { type: 'coord', action: 'cancel' };
  const report = key.match(
    /^(montre|lis)(?:[- ]moi)? (?:le rapport|le bilan des agents|le point d[’']étape)$/iu,
  );
  if (report) return { type: 'coord', action: report[1] === 'lis' ? 'read' : 'show' };
  if (
    /^(?:où en (?:est|sont)|montre|lis)(?:[- ]moi)? (?:la coordination|le rapport|les agents|le bilan des agents)$/iu.test(
      key,
    )
  )
    return { type: 'coord', action: 'state' };
  if (/^(?:arrête|stoppe) (?:la coordination|le suivi des agents)$/iu.test(key))
    return { type: 'coord', action: 'stop' };
  if (
    /^(?:\/coord(?:onner)?\b|coordonne\b|répartis (?:la mission|cette tâche|le travail)|demande (?:à (?:qwen|gpt)|aux agents)\b|reprends (?:le )?fil\b)/iu.test(
      key,
    ) ||
    /(?:^|[,.;]\s*)demande à (?:claude|codex|gpt|gemini|qwen)\b.+\b(?:bilan|rapport|terminer|reprendre|continuer|fil|t3|hier)\b/iu.test(
      key,
    )
  ) {
    const agents = Object.entries({
      local: /\bqwen\b/iu,
      claude: /\bclaude\b/iu,
      agy: /\b(?:gemini|antigravity)\b/iu,
      codex: /\b(?:codex|gpt|luna)\b/iu,
    })
      .filter(([, rx]) => rx.test(key))
      .map(([a]) => a);
    const at = key.match(/(?:bilan|rapport)(?:\s+final)?\s+(?:pour|à|vers)\s+(.+)$/iu);
    const planned = at
      ? schedule((/^(demain|ce soir|après-demain)/iu.test(at[1]) ? '' : 'à ') + at[1], now)
      : null;
    // Pour une délégation unique, séparer la consigne des préférences d’horaire
    // et de la revue locale. En cas d'ambiguïté, garder le texte à relire sur le PC.
    const single =
      agents.length === 1 &&
      value.match(
        /(?:^|[,.;]\s*)demande à (?:claude|codex|gpt|gemini|qwen) (?:de |d[’'])(.+?)\s+(?:et |puis )(?:prépare|donne|fais)(?:[- ]moi)? un (?:bilan|rapport) (?:pour|à|vers) /iu,
      );
    const objective = single?.[1]?.trim() || value.replace(/^\/coord(?:onner)?\s*/iu, '');
    return {
      type: 'coord',
      action: 'design',
      text: objective,
      ...(single ? { original: value } : {}),
      agents: agents.length ? agents : ['local', 'codex'],
      reuse: /\b(?:reprends|continue|termine|terminer|reprendre|continuer|hier|fil|t3)\b/iu.test(key),
      publish: /\baperçu\b/iu.test(key),
      reportAt: planned?.at || '',
      review: /\bmes projets\b/iu.test(key),
      work: /économise (?:mes |les )?quotas/iu.test(key),
      interactive: !!single || !!(at && !planned?.at) || !agents.length,
    };
  }
  if (
    /^(?:\/eco|(?:active|passe en|mets (?:le|en)) (?:mode )?[eé]co(?:nomie|nomique)?(?: de quotas?)?)$/iu.test(
      key,
    )
  )
    return { type: 'engine', mode: 'eco' };
  if (
    /^(?:\/gpt|(?:re)?passe (?:sur |en (?:mode )?)(?:gpt|luna|hybride)|reviens (?:sur|à) (?:gpt|luna))$/iu.test(
      key,
    )
  )
    return { type: 'engine', mode: 'hybrid' };
  if (
    projectQuestion(reportWords(raw))?.kind === 'brief' ||
    /^(?:\/bilan|où en est[- ]on|qu['’]est[- ]ce qui (?:tourne|est en cours))$/iu.test(key)
  )
    return { type: 'quick', action: 'brief' };
  if (
    /^(?:\/r[ée]sum[ée]|r[ée]sume(?:[- ]moi)? (?:notre (?:discussion|conversation)|nos (?:derniers )?[ée]changes)|(?:fais|donne)(?:[- ]moi)? (?:le|un) r[ée]sum[ée] de (?:notre (?:discussion|conversation)|nos [ée]changes))$/iu.test(
      key,
    )
  )
    return { type: 'quick', action: 'recap' };
  if (/^(?:\/aide|aide de dot|quelles sont (?:tes|les) commandes)$/iu.test(key))
    return { type: 'quick', action: 'help' };
  if (
    /^(?:\/planning|(?:donne|montre|lis)(?:[- ]moi)? (?:mon planning|mes rappels|mes missions)|quels sont mes rappels)$/iu.test(
      key,
    )
  )
    return { type: 'quick', action: 'planning' };
  if (
    /^(?:\/quota|(?:il )?me reste combien de quota|combien (?:il )?me reste[- ]t[- ]il de quota|quel est mon quota)$/iu.test(
      key,
    )
  )
    return { type: 'quick', action: 'quota' };
  if (
    /^(?:ne me dérange pas|laisse[- ]moi tranquille|coupe les (?:annonces|notifications)|mets les (?:annonces|notifications) en pause) (?:pendant |pour )?(?:une|1) ?(?:heure|h)$/iu.test(
      key,
    )
  )
    return { type: 'quiet', action: 'hour' };
  if (/^(?:réactive|remets|reprends) les (?:annonces|notifications)$/iu.test(key))
    return { type: 'quiet', action: 'resume' };
  if (/^(?:raccroche|termine l['’]appel|\/raccrocher)$/iu.test(key)) return { type: 'call', action: 'end' };
  if (/^(?:coupe (?:le|mon) micro|\/muet)$/iu.test(key)) return { type: 'call', action: 'mute' };
  if (/^(?:annule (?:le rappel|la proposition|le souvenir)|\/annuler)$/iu.test(key))
    return { type: 'cancel' };
  const confirm = key.match(/^confirme (?:le|ce) (rappel|souvenir)$/iu);
  if (confirm) return { type: 'confirm', action: confirm[1] };
  const forget = key.match(
    /^(?:\/oublie|oublier?|(?:efface|supprime) (?:ce|le) souvenir)(?=$|[\s,:])(?:\s+(?:ce|le) souvenir)?(?:\s+(?:que|sur|à propos de))?[\s,:]*(.*)$/iu,
  );
  if (forget) return { type: 'forget', text: forget[1].trim() };
  if (
    /^(?:\/memoire|\/mémoire|qu['’]as[- ]tu retenu(?: de moi)?|que sais[- ]tu de moi|(?:montre|liste)(?:[- ]moi)? (?:tes|mes) souvenirs)$/iu.test(
      key,
    )
  )
    return { type: 'memories' };
  const remember = value.match(
    /^(?:\/retiens|retiens|retenir|souviens[- ]toi|garde en mémoire|mémorise)(?:\s+que|\s+de)?[\s,:]+([^]+)$/iu,
  );
  if (remember) return { type: 'memory', text: remember[1].trim(), private: true };
  // Conditions proposées comme missions. Aucune inscription tant que la fiche n’est pas validée.
  const alertTask = (kind, when, text, other = {}) => ({
    type: 'task',
    kind,
    when,
    text,
    review: true,
    ...other,
  });
  const watch =
    /^(?:pr[ée]viens|avertis|alerte)[- ]moi (?:dès que|quand|lorsque|si) (claude|gemini|gémini|codex|astra|luna|qwen) (?:aura (?:fini|terminé)|a (?:fini|terminé)|termine|finit)(?: (?:son travail|sa mission))?$/iu.exec(
      key,
    );
  const review =
    /^(?:quand|dès que|lorsque) (claude|gemini|gémini|codex|astra|luna|qwen) aura (?:fini|terminé),? (?:fais|prépare|donne)(?:[- ]moi)? (?:un résumé|le point|un bilan)$/iu.exec(
      key,
    );
  if (watch || review) {
    const who = (watch || review)[1].replace('é', 'e');
    const watchAgent = who[0].toUpperCase() + who.slice(1);
    return alertTask(
      watch ? 'reminder' : 'brief',
      'finish',
      watch
        ? 'Les fils suivis de ' + watchAgent + ' se sont arrêtés. Vérifie le résultat.'
        : 'Bilan après le travail de ' + watchAgent,
      { watchAgent },
    );
  }
  const home =
    value.match(
      /^(?:[àa] mon retour|quand je (?:rentre|rentrerai|serai rentr[ée]e?)),? (?:rappelle[- ]moi|pense à me rappeler) (?:de |d[’'])(.+)$/iu,
    ) ||
    value.match(/^rappelle[- ]moi (?:[àa] mon retour|quand je (?:rentre|rentrerai)),? (?:de |d[’'])(.+)$/iu);
  if (home) return alertTask('reminder', 'return', home[1].trim(), { private: true });
  if (
    /^(?:(?:[àa] mon retour|quand je (?:rentre|rentrerai)),? (?:fais|prépare|donne)(?:[- ]moi)? (?:le point|un résumé|un bilan)(?: de mes projets)?|(?:fais|prépare|donne)(?:[- ]moi)? (?:le point|un résumé|un bilan) (?:pour|à) mon retour)$/iu.test(
      key,
    )
  )
    return alertTask('brief', 'return', 'Bilan au retour', { private: true });
  const reminder = value.match(
    /^(?:\/rappel|rappelle[- ]moi|me rappeler|programme (?:un|le) rappel)(?:[\s,:]+([^]+))?$/iu,
  );
  if (reminder) {
    const details = reminder[1] || '';
    const timing = schedule(details, now);
    if (!timing)
      return {
        type: 'task',
        kind: 'reminder',
        when: 'once',
        text: message(details),
        review: true,
        private: true,
      };
    const { rest, ...fields } = timing;
    return { type: 'task', kind: 'reminder', ...fields, text: rest, review: !rest, private: true };
  }
  // Déclencheurs simples. La fiche de mission montre la condition et reste à confirmer.
  const alert = key.match(/^(?:pr[ée]viens|avertis|alerte)[- ]moi (?:dès que|quand|lorsque|si) (.+)$/iu);
  if (alert) {
    const trigger = alert[1];
    const prepare = (when, text, other = {}) => ({
      type: 'task',
      kind: 'reminder',
      when,
      text,
      review: true,
      ...other,
    });
    if (
      /^(?:l[’']entraînement|l[’']entrainement|la génération (?:d[’']images?|en cours)|le calcul graphique|le studio) (?:sera (?:fini|terminé)e?|est (?:fini|terminé)e?|aura (?:fini|terminé)|se termine)$/iu.test(
        trigger,
      )
    )
      return prepare('studio', 'Le calcul graphique surveillé ne tourne plus. Vérifie son résultat.');
    if (
      /^(?:le |la |mon |ma )?(?:gpu|carte graphique) (?:est|sera|redevient|redevient de nouveau) (?:libre|disponible)$/iu.test(
        trigger,
      )
    )
      return prepare('gpu', 'La carte graphique est disponible.');
    if (
      /^(?:le |mon )?quota (?:de )?(?:codex|gpt|gemini|gémini) (?:revient|est disponible|est réinitialisé|se renouvelle|sera réinitialisé)$/iu.test(
        trigger,
      )
    ) {
      const gemini = /g[ée]mini/iu.test(trigger);
      return prepare(
        gemini ? 'gemini' : 'quota',
        'Le quota ' + (gemini ? 'Gemini' : 'Codex') + ' est à nouveau disponible.',
      );
    }
    if (
      /^(?:les (?:agents|travaux|fils)|mes (?:agents|travaux)) (?:sont terminés|ont fini|ont terminé|se terminent|seront terminés)$/iu.test(
        trigger,
      )
    )
      return prepare('finish', 'Les travaux en cours sont terminés.');
    const wait = trigger.match(
      /^(?:une ia|un agent|un fil) attend (?:un accord|une permission|mon accord|ma réponse)(?: depuis (?:plus de )?([a-zéèêûî -]+|\d{1,4}) minutes?)?$/iu,
    );
    if (wait) {
      const delay = wait[1] ? number(wait[1]) : 0;
      if (delay >= 0 && delay <= 1440)
        return prepare('waiting', 'Un agent attend ton intervention.', { delay });
    }
  }
  const repeated = schedule(value, now);
  if (
    repeated &&
    /^(?:fais|prépare|donne)(?:[- ]moi)? (?:le point|un bilan|le bilan|un résumé|une revue)(?: (?:sur|de) (?:mes projets|mes travaux|ce projet|l['’]avancement de mes projets))?[.!?]*$/iu.test(
      repeated.rest,
    )
  ) {
    const { rest, ...fields } = repeated;
    if (/mes projets/iu.test(rest))
      return { type: 'task', kind: 'review', ...fields, text: 'Revue de mes projets', review: true };
    return { type: 'task', kind: 'brief', ...fields, text: 'Bilan de mes travaux', review: true };
  }
  const delegate = value.match(
    /^(?:demande[r]? (?:un avis )?à |consulte |\/avis )(gemini et claude|claude et gemini|claude|codex|gemini|gémini)(?:\s+de|\s+sur)?[\s,:]+([^]+)$/iu,
  );
  if (delegate) {
    const agent = delegate[1].toLowerCase();
    const kind = agent.includes(' et ') ? 'panel' : agent === 'claude' || agent === 'codex' ? agent : 'agy';
    return { type: 'task', kind, when: 'now', text: delegate[2].trim(), review: true };
  }
  return null;
}

export function proposalTitle(p) {
  if (p.type === 'memory') return 'Souvenir local';
  if (p.kind === 'review') return 'Projets à choisir pour le bilan';
  if (p.kind === 'brief') return 'Bilan à planifier';
  if (p.kind !== 'reminder') return 'Avis à préparer dans Missions';
  if (['waiting', 'finish', 'quota', 'gemini', 'gpu', 'return', 'studio'].includes(p.when))
    return 'Alerte à planifier';
  if (p.when === 'weekly') return 'Rappel chaque ' + weekdays[p.weekday] + ' à ' + p.clock;
  if (p.when === 'daily') return 'Rappel quotidien à ' + p.clock;
  if (!p.at) return 'Rappel à compléter';
  return (
    'Rappel le ' +
    new Date(p.at).toLocaleString('fr-FR', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      hour: '2-digit',
      minute: '2-digit',
    })
  );
}
