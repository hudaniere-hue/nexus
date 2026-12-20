import { clean, frDate, excerpt, hash, norm, score, timeOf, trim, unique, words } from './core.mjs';
import { outcomeFor, topicFor, focused } from './topics.mjs';
import { ranked } from './sources/index.mjs';

export const labels = {
  input: 'réponse attendue',
  approval: 'accord demandé',
  waiting: 'intervention demandée',
  error: 'échec',
  running: 'en cours',
  queued: 'en file',
  done: 'tour terminé',
  stopped: 'interrompu',
  idle: 'en attente',
};
const waiting = new Set(['input', 'approval', 'waiting']);
const taskNames = { input: 'Question en attente', approval: 'Accord requis', waiting: 'Intervention demandée' };
const withoutNegation = (s) =>
  s
    .replace(
      /\b(?:(?:0|zero|aucun|aucune|no) (?:failed|failures?|tests? rates?|tests? echoues?)|(?:tests?|checks?) (?:failed|failures?) 0|(?:0|zero) tests? failed|aucun test n a echoue)\b/g,
      ' ',
    )
    .replace(
      /\b(?:aucun[e]?|zero|0|sans|pas de|plus de|ne signale pas de)\s+(?:nouve[la]+ |risque de |de )?(?:pertes? de donnees|echecs?|erreurs?|regressions?|blocages?|problemes?|corruption|tests? en echec|test rate|suppression des sauvegardes)\b/g,
      ' ',
    )
    .replace(/\b(?:ne supprime (?:pas|plus)|ne detruit (?:pas|plus))\b/g, 'préserve')
    .replace(
      /\b(?:echec|probleme|incident|bug|blocage|regression)\s+(?:est |a ete )?(?:corrige|resolu|leve)\b/g,
      ' ',
    );
// Une fraction incomplète peut également signifier « deux cas ignorés ».
// Elle justifie une vérification, jamais un succès ni un nombre d'échecs déduit.
export function testRatio(text) {
  const n = clean(text).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
  const units = '(?:tests?|verifications?|checks?|controles?|scenarios?|essais?)';
  const tally = '(?:ok|passes?|valides?|reussis?|verts?|passed)';
  const count = '(\\d{1,6})';
  const parts = count + '\\s*(?:/|sur\\s+)\\s*' + count + '(?![\\d/])';
  const forms = [
    '\\b' + units + '\\s*[:=–—-]?\\s*' + parts,
    '\\b' + parts + '\\s+(?:' + units + '|' + tally + ')\\b',
    '\\b' + count + '\\s+' + units + '(?:\\s+(?:ont|sont))?(?:\\s+' + tally + ')?\\s+sur\\s+' + count + '\\b',
  ];
  let found = false;
  for (const form of forms)
    for (const m of n.matchAll(new RegExp(form, 'g'))) {
      const done = Number(m[1]),
        total = Number(m[2]);
      if (total === 0 || done !== total) return 'partial';
      found = true;
    }
  return found ? 'success' : '';
}
export function verdict(item) {
  if (waiting.has(item.status)) return item.status;
  if (['running', 'queued', 'stopped'].includes(item.status)) return item.status;
  if (item.kind === 'session' && item.origin && !/derniere reponse/.test(norm(item.origin)))
    return item.status === 'error' ? 'error' : 'unknown';
  if (['document', 'note', 'mail', 'event', 'issue', 'release', 'commit', 'next', 'state'].includes(item.kind))
    return 'neutral';
  const t = withoutNegation(norm(item.text));
  if (
    /\b(?:supprime|efface|detruit|ecrase|perd|corrompt) (?:toutes? |les |des |la |nos |le |une? ){0,3}(?:sauvegardes?|donnees|fichiers?|bases?)\b|\b(?:pertes? de donnees|(?:sauvegardes?|donnees|fichiers?) (?:(?:sont|est|ont ete|a ete) )?(?:perdues?|detruites?|supprimees?|effacees?|corrompues?)|corruption de la base)\b/.test(
      t,
    )
  )
    return 'danger';
  if (
    item.status === 'error' ||
    /\b(?:ont echoue|a echoue|echouent|tests? (?:en echec|echoues?|rates?)|bloquer la (?:livraison|publication)|ne pas (?:publier|livrer|deployer)|regression confirmee|[1-9]\d* echecs?|tests? ne (?:sont )?(?:passent|passe|sont passes) (?:pas|plus)|tests? (?:non passes?|en erreur|n ont pas reussi|n est pas passe)|tests? ne sont (?:pas|plus) passes|(?:erreur|bug|defaut) (?:critique|bloquant|bloquante)|failed|failure)\b/.test(
      t,
    )
  )
    return 'error';
  const ratio = testRatio(item.text);
  if (
    ratio === 'partial' ||
    /\b(?:aucun|aucune|zero|0) (?:des |de ces )?(?:tests?|verifications?) (?:sur \d+ )?(?:n (?:est|a) )?(?:reussi|reussis|reussie|passe|passes|valide|valides)\b/.test(
      t,
    )
  )
    return 'partial';
  const negative =
    /\b(?:pas (?:encore )?(?:reussi|passe|valide)|ne sont pas|non valide|sans validation|en attente|pas au vert|aucun succes|aucun resultat)\b/.test(
      t,
    );
  if (
    !negative &&
    (ratio === 'success' ||
      /\b(?:a reussi|ont reussi|tests? (?:sont |est )?(?:reussis?|passes?|au vert|valides?)|validation reussie|tests? pass(?:ed)?|au vert|checks passed)\b/.test(
        t,
      ))
  )
    return 'success';
  if (item.kind === 'session' && item.question) return 'possible';
  return 'unknown';
}
function fact(item, limit = 235) {
  const prefix =
    item.kind === 'session'
      ? [item.agent, labels[item.status] || 'statut inconnu', item.title].filter(Boolean).join(' · ')
      : item.title;
  const v = verdict(item);
  const where =
    v === 'danger'
      ? 'supprime sauvegardes efface pertes données détruites fichiers corruption'
      : v === 'error'
        ? 'échec échoué échoués échouent échec erreurs bloquer tests failed'
        : v === 'success' || v === 'partial'
          ? 'tests réussi réussis validés vérifications au vert'
          : '';
  const name = trim(prefix, Math.floor(limit * 0.48));
  const evidence =
    item.text && where ? excerpt(item.text, where, Math.max(70, limit - name.length - 3)) : item.text;
  return trim([name, evidence || ''].filter(Boolean).join(' — '), limit);
}
function sharedTopic(a, b) {
  const ignore = new Set(
    'copie local travail test tests fusion integrer version prod production publication manuelle nouveau nouvelle puis mise service verifier valider deja sans fait reste faire fichier dossier prochaine etape'.split(
      ' ',
    ),
  );
  const an = words(a).filter((x) => !ignore.has(x)),
    bn = new Set(words(b).filter((x) => !ignore.has(x)));
  return an.filter((x) => bn.has(x) && x.length >= 4);
}
export function signalFor(kind, priority, title, reason, next, refs, extra = {}) {
  const scope = unique(refs.map((x) => x.key));
  const id = hash([kind, refs.map((x) => [x.id, x.version])]);
  return {
    id,
    kind,
    priority,
    scope,
    key: scope[0],
    project: refs[0].project,
    title,
    reason,
    next,
    evidence: refs.map((x) => x.id),
    at:
      refs
        .map((x) => x.at || '')
        .sort()
        .at(-1) || '',
    ...extra,
  };
}

// Les constats utilisent les extraits effectivement disponibles. Les signaux
// d’accord requièrent un statut explicite, jamais une question dans une note.
export function judgments(items, now = Date.now()) {
  const out = [];
  const add = (...args) => out.push(signalFor(...args));
  for (const x of items) {
    const v = verdict(x);
    if (waiting.has(v))
      add(
        v,
        92,
        taskNames[v] + (x.agent ? ' · ' + x.agent : ''),
        fact(x),
        v === 'approval'
          ? 'Ouvre la demande et vérifie sa portée avant de donner ton accord.'
          : 'Ouvre le fil pour répondre à la demande en attente.',
        [x],
      );
    else if (v === 'danger')
      add(
        v,
        100,
        'Risque pour les données',
        fact(x, 340),
        'Suspends la livraison. Isole une copie de test et vérifie qu’une restauration complète fonctionne avant toute reprise.',
        [x],
      );
    else if (v === 'error')
      add(
        v,
        86,
        'Un échec reste à examiner',
        fact(x),
        'Vérifie le cas en échec et le dernier compte rendu avant de relancer ou de livrer.',
        [x],
      );
    else if (v === 'partial')
      add(
        'partial',
        70,
        'Résultat partiel',
        fact(x),
        'Vérifie les cas manquants ou ignorés avant de valider. Le décompte ne confirme pas à lui seul un échec.',
        [x],
      );
    else if (v === 'possible')
      add(
        v,
        48,
        'Réponse peut-être attendue',
        fact(x),
        'Vérifie la question dans le dernier message. Aucun accord explicite n’est en attente dans le statut.',
        [x],
      );
    else if (v === 'success') {
      const t = norm(x.text);
      const next = /mobile|telephone|iphone/.test(t)
        ? 'Vérifie le parcours sur le téléphone réel avant de valider la livraison.'
        : /copie|simulation|ficti/.test(t)
          ? 'Vérifie la version réellement en service. Les essais portent sur une copie.'
          : 'Passe à la validation manuelle. Ces résultats ne prouvent pas à eux seuls la mise en service.';
      add('success', 38, 'Validation à terminer', fact(x), next, [x]);
    }
    if (x.kind === 'release' && !x.pre && timeOf(x.at) > now - 7 * 86400000)
      add(
        'release',
        43,
        'Une version publique est disponible',
        fact(x),
        'Lis les changements incompatibles avant de décider d’une mise à jour.',
        [x],
      );
    if (x.kind === 'event' && !x.allDay && timeOf(x.at) > now && timeOf(x.at) - now <= 45 * 60000)
      add(
        'upcoming',
        64,
        'Rendez-vous dans moins de 45 minutes',
        fact(x),
        'Vérifie les préparatifs du rendez-vous.',
        [x],
      );
  }
  for (const key of unique(items.map((x) => x.key))) {
    const rows = items.filter((x) => x.key === key).sort((a, b) => timeOf(b.at) - timeOf(a.at));
    const journals = rows.filter((x) => x.kind === 'journal');
    const next = rows.find((x) => x.kind === 'next');
    if (next) {
      for (const line of next.text.split(/\r?\n/)) {
        const n = norm(line);
        const merge = /\b(fusionner|fusion|integrer|integration|assembler)\b/.test(n);
        const verify = /\b(verifier|tester|valider|controler)\b/.test(n);
        if (!merge && !verify) continue;
        const newer = journals.find((x) => {
          if (!timeOf(next.at) || timeOf(x.at) <= timeOf(next.at)) return false;
          const t = norm(x.text);
          const completed = merge
            ? /\b(fusionn[eé]e?s?|integree?s?|fusion (?:faite|terminee)|assemblee?s?)\b/.test(t)
            : /\b(validee?s?|verifiee?s?|tests? reussis?|testee?s?|controlee?s?)\b/.test(t);
          const negated = merge
            ? /\b(non|pas|jamais|reste a|doit etre) (?:encore )?(fusionn|integr|assembl)/
            : /\b(non|pas|jamais|reste a|doit etre) (?:encore )?(verifi|valid|test|control)/;
          if (!completed || negated.test(t)) return false;
          return sharedTopic(n, t).length > 0;
        });
        if (newer) {
          const copy = /copie|candidate|simulation|production inchangee|sans deploiement/.test(
            norm(newer.text),
          );
          add(
            'drift',
            79,
            'La reprise semble en retard',
            'La fiche prévoit encore « ' +
              trim(line, 105) +
              ' ». Le journal plus récent indique « ' +
              trim(newer.text, 160) +
              ' ».',
            copy
              ? 'Contrôle la copie puis la version active avant de refaire ce travail. La production reste à confirmer.'
              : 'Vérifie que les deux mentions concernent le même livrable, puis actualise la prochaine étape.',
            [newer, next],
          );
          break;
        }
      }
    }
    // Une version annoncée comme prête et des essais positifs dans le
    // journal justifient un contrôle de mise en service, pas sa présomption.
    const dated =
      next?.text
        .split(/\r?\n/)
        .filter((x) => /\b(?:pretes?|candidates?|a valider|avant (?:bascule|publication))\b/.test(norm(x))) ||
      [];
    for (const pending of dated) {
      const version = pending.match(/\b\d+\.\d+\.\d+(?:-[a-z]+\.\d+)?\b/i)?.[0];
      if (!version) continue;
      const verified = journals.find(
        (x) =>
          x.text.includes(version) &&
          (/\b([1-9]\d*)\s*\/\s*\1\b/.test(x.text) || verdict(x) === 'success') &&
          !['danger', 'error'].includes(verdict(x)),
      );
      if (!verified || timeOf(verified.at) < now - 7 * 86400000) continue;
      const caution =
        /\b(?:aucun redemarrage|aucune bascule|sans (?:bascule|deploiement)|avant (?:bascule|publication)|sur (?:les )?copies?|pas de (?:bascule|deploiement))\b/.test(
          norm(verified.text),
        );
      if (!caution) continue;
      const hint = trim(
        verified.text.split(/\s*\|\s*/).find((x) => /^verifie/i.test(norm(x))) || verified.text,
        180,
      );
      const running = rows.find((x) => x.kind === 'service' && x.release);
      if (running) {
        const compare = (a, b) => {
          const A = a.split('.'),
            B = b.split('.');
          for (let i = 0; i < 3; i++) {
            const n = parseInt(A[i]) - parseInt(B[i]);
            if (n) return n;
          }
          return 0;
        };
        if (compare(running.release, version) >= 0) continue;
        add(
          'delivery',
          66,
          'Version ' + version + ' testée sur copie',
          running.text + ' ' + hint,
          'Avant de donner ton feu vert, vérifie le dernier essai restant et la disponibilité du poste. La version active n’a pas encore basculé.',
          [running, verified, next],
        );
        break;
      }
      add(
        'delivery',
        66,
        'Version ' + version + ' à confirmer',
        hint + ' La fiche la place encore avant validation ou bascule.',
        'Vérifie la version en service et les essais restants avant de donner un feu vert. Les contrôles sur copie ne prouvent pas le déploiement.',
        [verified, next],
      );
      break;
    }
    const head = rows.find((x) => x.kind === 'commit' && x.head);
    if (head && next) {
      const expected = next.text.match(
        /\b(?:head|commit|révision)\s+(?:attendu[e]?\s+)?([0-9a-f]{7,12})\b/i,
      )?.[1];
      if (expected && !head.id.includes(expected) && timeOf(head.at) > timeOf(next.at)) {
        add(
          'revision',
          58,
          'La révision locale a changé',
          'La reprise mentionne ' + expected + '. Le dernier commit est ' + head.title + '.',
          'Compare les changements et le périmètre des tests avant de reprendre une ancienne validation.',
          [next, head],
        );
      }
    }
    const results = rows.filter(
      (x) => x.kind === 'session' && ['danger', 'error', 'success'].includes(verdict(x)),
    );
    for (let i = 0; i < results.length; i++) {
      const a = results[i],
        b = results
          .slice(i + 1)
          .find(
            (x) =>
              (verdict(a) === 'success') !== (verdict(x) === 'success') &&
              (norm(x.title) === norm(a.title) || sharedTopic(x.title, a.title).length >= 2),
          );
      if (b) {
        add(
          'disagreement',
          96,
          'Deux vérifications se contredisent',
          fact(a, 150) + ' / ' + fact(b, 150),
          'Compare les versions, les données et le périmètre des tests. Garde la livraison en attente jusque-là.',
          [a, b],
        );
        break;
      }
    }
    const events = rows
      .filter((x) => x.kind === 'event' && !x.allDay && timeOf(x.end) > now)
      .sort((a, b) => timeOf(a.at) - timeOf(b.at));
    for (let i = 1; i < events.length; i++) {
      const a = events[i - 1],
        b = events[i];
      if (timeOf(a.end) > timeOf(b.at) && a.id !== b.id) {
        add(
          'collision',
          78,
          'Deux rendez-vous se chevauchent',
          trim(a.text, 125) + ' / ' + trim(b.text, 125),
          'Choisis celui à décaler avant le premier rendez-vous. Aucune invitation n’a été modifiée.',
          [a, b],
        );
        break;
      }
    }
  }
  return out.sort((a, b) => b.priority - a.priority || timeOf(b.at) - timeOf(a.at));
}

// Une demande précise ne doit pas déclencher des lectures de toutes les
// sources sélectionnées. Une relance conserve le sujet et son périmètre.
const channelKinds = {
  commits: ['commit'],
  sessions: ['session'],
  running: ['session'],
  service: ['service'],
  docs: ['document', 'note'],
  agenda: ['event'],
  courrier: ['mail'],
  github: ['release', 'issue'],
  releases: ['release'],
  issues: ['issue'],
  journal: ['journal'],
  suite: ['next'],
};
const channelSource = {
  commits: 'project',
  sessions: 'project',
  running: 'project',
  service: 'project',
  docs: 'project',
  agenda: 'agenda',
  courrier: 'courrier',
  github: 'github',
  releases: 'github',
  issues: 'github',
  journal: 'project',
  suite: 'project',
};
const channelEmpty = {
  commits: 'Je ne vois aucun commit à la racine du projet. Vérifie la lecture Git locale.',
  running: 'Aucun tour actif visible dans la sélection. Vérifie que la lecture des sessions est disponible.',
  sessions: 'Aucune session correspondante accessible. Vérifie les droits de lecture et la pause de Dot V5.',
  service:
    'Aucune version en service vérifiable pour cette sélection. Une version testée sur copie ne suffit pas.',
  docs: 'Aucune fiche correspondante dans les extraits accessibles. Vérifie les mots de recherche et l’option Obsidian.',
  agenda:
    'Aucun événement correspondant dans l’import disponible. Vérifie la date du fichier et le calendrier choisi.',
  courrier:
    'Aucun en-tête correspondant dans les messages importés. Je ne consulte pas directement ta boîte mail.',
  github: 'Aucun élément GitHub accessible. Vérifie le dépôt public choisi.',
  releases: 'Aucune version publiée dans l’échantillon GitHub.',
  issues: 'Aucun ticket ouvert dans l’échantillon GitHub.',
  journal: 'Aucune entrée de journal ne correspond à la demande.',
  suite: 'Aucune prochaine étape explicite dans la fiche.',
};
const aliasOf = (g) => norm(g.name.split(/\s+[—–-]\s+/)[0]);
export function sameAgent(item, target) {
  const who = norm([item.agent, item.family].filter(Boolean).join(' '));
  if (!who || !target) return false;
  if ((' ' + who + ' ').includes(' ' + target + ' ')) return true;
  return (
    (target === 'codex' && /\b(?:gpt|luna|astra|sol)\b/.test(who)) ||
    (target === 'gemini' && /\b(?:agy|antigravity|helium)\b/.test(who))
  );
}
function channelFor(q) {
  if (/\b(?:agenda|calendrier|reunion|reunions|rendez vous|rdv|evenements|disponibilites|creneaux)\b/.test(q))
    return 'agenda';
  if (/\b(?:mails?|e mails?|courrier|courriels?|emails?|boite de reception)\b/.test(q)) return 'courrier';
  if (/\b(?:obsidian|fiches? partagees?|note|notes|documentation|docs?|guide)\b/.test(q)) return 'docs';
  if (/\b(?:commits?|git local|historique git|derniere revision|dernier git)\b/.test(q)) return 'commits';
  if (/\b(?:github|git hub|releases?)\b/.test(q)) {
    if (/\b(?:releases?|versions?)\b/.test(q)) return 'releases';
    return /\b(?:tickets?|issues?)\b/.test(q) ? 'issues' : 'github';
  }
  if (
    /\b(?:version (?:de [a-z0-9]+ )?(?:(?:est|qui est|actuellement) )?(?:active|en service|en prod|en production|installee|deployee|(?:qui )?tourne)|quelle version (?:utilise|execute)|tourne (?:avec|sur|en) (?:la )?quelle version)\b/.test(
      q,
    )
  )
    return 'service';
  if (/\b(?:journal|derniers? comptes? rendus?)\b/.test(q)) return 'journal';
  if (/\b(?:les prochaines etapes de la fiche|reste a faire selon la fiche)\b/.test(q)) return 'suite';
  if (
    /\b(?:en cours|en train de travailler|travaille encore|qui travaille|qui bosse|qui est sur le coup|travaillent|travaille en ce moment|toujours actif|en file d attente)\b/.test(
      q,
    )
  )
    return 'running';
  if (/\b(?:activite des agents|sessions?|fils? de discussion|derniers? tours?|sur t3)\b/.test(q))
    return 'sessions';
  return '';
}
export function interpret(input, chat, grants) {
  const q = norm(input),
    projects = grants.filter((g) => g.kind === 'project');
  const mention = projects.filter((g) => {
    const alias = aliasOf(g);
    return alias.length > 1 && (' ' + q + ' ').includes(' ' + alias + ' ');
  });
  const all = /\b(?:mes projets|les projets|tous les|ensemble des projets|tout le monde|bilan general)\b/.test(
    q,
  );
  const old = chat.topic || {};
  const explicit = channelFor(q);
  const agentName = ['claude', 'gemini', 'codex', 'astra', 'luna', 'qwen', 'helium'].find((x) =>
    (' ' + q + ' ').includes(' ' + x + ' '),
  );
  // Une précision sur une recherche documentaire garde le projet initial.
  // N’utiliser que les nouveaux termes pour vérifier que le détail est présent.
  const refine =
    old.channel === 'docs' &&
    chat.focus &&
    !all &&
    !mention.length &&
    !explicit &&
    !agentName &&
    /^et (?:en |quand |si |avec |pour |sans |pendant |dans |cote |concernant )/.test(q)
      ? words(q).filter(
          (k) =>
            !['suis', 'quand', 'pendant', 'cote', 'deja', 'chez', 'aussi', 'concernant', 'encore'].includes(k),
        )
      : [];
  const follow =
    refine.length > 0 ||
    (!all &&
      !mention.length &&
      !explicit &&
      !agentName &&
      /^(?:et |alors |ok |oui )?(?:precise|developpe|detaille|explique|pourquoi|ton avis|tu ferais|le suivant|la suivante|suivant|qu en penses|qu est ce que tu ferais|ensuite|quel risque|et apres|dis m en plus|qui ca|donne moi les preuves|tu conseilles|plus de detail|reprends|ou ca|et la suite|et maintenant|sur quoi tu te bases|quelles preuves|tu en penses quoi)\b/.test(
        q,
      ));
  const advice =
    /\b(ton avis|ferais|conseil|conseilles|penses|recommand|a ma place|priorite|decide|en premier|quelle suite|pourquoi|risque|que faire)\w*/.test(
      q,
    );
  const wait =
    /\b(attend|attendent|reponde|repondre|besoin de moi|accord|bloque|bloques|mon feu vert|ma decision|aval|attend ma reponse)\b/.test(
      q,
    );
  const combined =
    wait && /\b(?:avance|avancements|bilan|point|nouvelles|quoi de neuf|change|termine|progres)\b/.test(q);
  const focus = mention.length === 1 ? mention[0].key : follow ? chat.focus || '' : '';
  const channel = explicit || (follow ? old.channel : '') || '';
  const agent =
    agentName && (!channel || channel === 'sessions' || channel === 'running')
      ? agentName
      : follow
        ? old.agent
        : '';
  const documents = channel === 'docs';
  const since = /depuis (?:mon depart|que je suis parti|tout a l heure)|je suis rentre/.test(q)
    ? 'departure'
    : /depuis ce matin|aujourd hui/.test(q) && channel !== 'agenda'
      ? 'today'
      : /quoi de neuf|derniere fois|qu est ce qui a change/.test(q)
        ? 'read'
        : '';
  const day =
    channel !== 'agenda'
      ? ''
      : /\bapres demain\b/.test(q)
        ? 'after'
        : /\bdemain\b/.test(q)
          ? 'tomorrow'
          : /\b(?:aujourd hui|ce soir|ce matin|cette journee)\b/.test(q)
            ? 'today'
            : follow
              ? old.day
              : '';
  const next = /(?:le suivant|la suivante|suivant|autre piste)/.test(q);
  const target = q.match(
    /^(?:(?:et |alors )?sur (?:le projet )?|(?:t en es ou|ou en est on|ou en es tu|du nouveau|quoi de neuf|fais (?:moi )?le point) sur (?:le projet )?|(?:et )?ou en est (?:le projet )?|(?:et )?le projet )([a-z0-9]+(?: [a-z0-9]+){0,3})$/,
  )?.[1];
  const unknown = !!(
    target &&
    projects.length &&
    !mention.length &&
    !all &&
    !explicit &&
    !agentName &&
    !/^(?:qui|dont|avec|utilis\w*)\b/.test(target) &&
    !/^(?:ce |cet |le |la |mon |ma |mes |les |nos |tout|celui|ca|quoi|quel|lui|elle|eux|nous|toi|moi)/.test(
      target,
    )
  );
  const repeatFocus =
    !mention.length &&
    /^(?:et |alors )?(?:sur ce projet|ce projet|sur celui ci|sur celui la|sur le meme projet|sur lui)(?: alors)?$/.test(
      q,
    );
  const outcome = outcomeFor(q) || (follow ? old.outcome : '') || '';
  const terms = follow
    ? old.terms || []
    : !channel && !outcome && !wait && !since
      ? topicFor(q, projects.map(aliasOf), agent)
      : [];
  const kind = wait
    ? 'wait'
    : documents
      ? 'docs'
      : since
        ? 'since'
        : advice
          ? 'advice'
          : follow
            ? 'follow'
            : 'report';
  return {
    kind,
    outcome,
    terms,
    focus: repeatFocus ? chat.focus || '' : focus,
    agent,
    channel,
    day,
    follow,
    refine,
    query: refine.length
      ? chat.lastQuestion + ' ' + refine.join(' ')
      : follow && chat.lastQuestion
        ? chat.lastQuestion
        : input,
    advice,
    wait,
    combined,
    documents,
    since,
    next,
    unknown,
    mentions: mention.map((g) => g.key),
    ambiguous:
      (repeatFocus && !chat.focus && projects.length > 1) ||
      (mention.length > 1 && unique(mention.map(aliasOf)).length < mention.length),
  };
}
export function targetGrants(grants, intent) {
  if (intent.unknown) return [];
  const type = channelSource[intent.channel] || (intent.agent ? 'project' : '');
  return grants.filter(
    (x) =>
      (!type || x.kind === type) &&
      (!intent.focus || x.key === intent.focus) &&
      (!intent.mentions?.length || intent.mentions.includes(x.key)),
  );
}
export function relevant(items, intent, data, now) {
  let list = items.filter(
    (x) =>
      (!intent.focus || x.key === intent.focus) &&
      (!intent.mentions?.length || intent.mentions.includes(x.key)),
  );
  const kinds = channelKinds[intent.channel];
  if (kinds) list = list.filter((x) => kinds.includes(x.kind));
  if (intent.outcome)
    list = list.filter((x) =>
      intent.outcome === 'done'
        ? x.kind === 'session' && x.status === 'done'
        : intent.outcome === 'success'
          ? verdict(x) === 'success'
          : ['danger', 'error'].includes(verdict(x)),
    );
  if (intent.terms?.length) list = focused(list, intent.terms);
  if (intent.channel === 'running') list = list.filter((x) => ['running', 'queued'].includes(x.status));
  if (intent.agent && !intent.documents) list = list.filter((x) => sameAgent(x, intent.agent));
  if (
    intent.wait &&
    !intent.combined &&
    !intent.documents &&
    !['agenda', 'courrier', 'issues', 'github'].includes(intent.channel)
  )
    list = list.filter((x) => waiting.has(x.status) || ['error', 'danger', 'possible'].includes(verdict(x)));
  if (intent.since) {
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    list = list.filter(
      (x) =>
        waiting.has(x.status) ||
        timeOf(x.at) >
          (intent.since === 'today'
            ? +today
            : intent.since === 'departure'
              ? timeOf(data.departure)
              : timeOf(data.lastRead[x.key]) || now - 86400000),
    );
  }
  if (intent.channel === 'agenda') {
    if (intent.day) {
      const start = new Date(now);
      start.setHours(0, 0, 0, 0);
      start.setDate(start.getDate() + { today: 0, tomorrow: 1, after: 2 }[intent.day]);
      const end = new Date(start);
      end.setDate(end.getDate() + 1);
      list = list.filter((x) => timeOf(x.end || x.at) >= +start && timeOf(x.at) < +end);
    }
    return list.sort((a, b) => timeOf(a.at) - timeOf(b.at));
  }
  if (intent.documents && intent.refine?.length) list = focused(list, intent.refine);
  if (intent.documents)
    return ranked(
      list.filter((x) => ['document', 'note'].includes(x.kind)),
      intent.query,
    );
  if (['commits', 'journal', 'courrier', 'releases', 'issues'].includes(intent.channel))
    return list.sort((a, b) => timeOf(b.at) - timeOf(a.at));
  // Le nom d’un projet appartient au périmètre, pas au sujet de recherche.
  const ignored = new Set(unique(list.flatMap((x) => words((x.project || '').split(/\s+[—–-]\s+/)[0]))));
  const terms = words(intent.query).filter(
    (k) =>
      !ignored.has(k) &&
      ![
        'avance',
        'situation',
        'encore',
        'prochaine',
        'etape',
        'projet',
        'ferai',
        'precise',
        'pourquoi',
        'place',
        'neuf',
        'risque',
        'bilan',
        'passe',
        'pense',
        'vraiment',
      ].includes(k),
  );
  return list.sort((a, b) => {
    const rank = (x) =>
      score(terms, x.title + ' ' + x.text) * 4 +
      ({ journal: 3, session: 3, next: 2, state: 1, commit: 2 }[x.kind] || 0);
    return rank(b) - rank(a) || timeOf(b.at) - timeOf(a.at);
  });
}
export function report({ items, intent, chat, data, now, signals = judgments(items, now) }) {
  const lead = signals.filter((s) => !intent.wait || intent.combined || s.kind !== 'success');
  if (intent.wait && !intent.combined)
    lead.sort((a, b) => Number(waiting.has(b.kind)) - Number(waiting.has(a.kind)));
  const entry = chat.messages.at(-1);
  let index = 0;
  if (intent.follow && entry?.signal) {
    const ix = lead.findIndex((x) => x.id === entry.signal);
    if (ix >= 0) index = ix + (intent.next ? 1 : 0);
  }
  if (intent.since === 'departure' && !data.departure)
    return {
      text: 'Je n’ai pas de repère de départ. Dis « Je vais au travail » au prochain départ.',
      refs: [],
    };
  if (!items.length && intent.outcome)
    return {
      text: {
        success: 'Aucune réussite explicite dans les résultats accessibles.',
        error:
          'Je ne vois aucun échec explicite dans les résultats accessibles. Cela ne confirme pas la réussite des tests.',
        done: 'Aucun tour terminé visible dans les sessions accessibles.',
      }[intent.outcome],
      refs: [],
    };
  if (!items.length)
    return {
      text:
        channelEmpty[intent.channel] ||
        (intent.agent
          ? 'Aucun tour correspondant dans les réponses et statuts accessibles. Vérifie la lecture des sessions.'
          : intent.wait
            ? 'Je ne vois aucune demande explicite ni échec dans les éléments accessibles.'
            : intent.since
              ? 'Je n’ai trouvé aucun changement daté dans les sources consultées.'
              : 'Je n’ai pas de preuve disponible sur ce sujet. Vérifie les sources et les autorisations de lecture.'),
      refs: [],
    };
  if (intent.next && index >= lead.length && lead.length)
    return { text: 'C’était le dernier point de ce bilan.', refs: [] };
  const refs = [];
  const cite = (x) => {
    if (!refs.some((r) => r.id === x.id)) refs.push(x);
    return '[' + (refs.findIndex((r) => r.id === x.id) + 1) + ']';
  };
  if (
    [
      'commits',
      'running',
      'service',
      'agenda',
      'courrier',
      'github',
      'issues',
      'releases',
      'journal',
      'suite',
    ].includes(intent.channel)
  ) {
    const lines = [];
    if (intent.channel === 'agenda' && lead.some((s) => s.kind === 'collision')) {
      const s = lead.find((s) => s.kind === 'collision');
      const proofs = s.evidence.map((id) => items.find((x) => x.id === id)).filter(Boolean);
      lines.push(s.title + ' · ' + s.reason + ' ' + proofs.map(cite).join(' '));
    }
    const selected = items.slice(0, intent.follow ? 8 : 5);
    for (const x of selected) {
      const what = ['event', 'mail', 'service'].includes(x.kind) ? x.text : fact(x, intent.follow ? 470 : 275);
      const when = x.kind !== 'event' && x.at ? frDate(x.at) + ' · ' : '';
      lines.push(when + what + ' ' + cite(x));
    }
    if (items.length > selected.length)
      lines.push('Je montre ' + selected.length + ' éléments sur ' + items.length + ' accessibles.');
    if (intent.channel === 'running')
      lines.push('Je peux suivre un tour précis si tu me dis de te prévenir à sa fin.');
    if (intent.channel === 'commits')
      lines.push('Ces commits décrivent la copie locale. Leur déploiement reste à vérifier.');
    if (intent.channel === 'courrier')
      lines.push('Je vois les en-têtes importés. Il me manque le corps du message pour confirmer une demande.');
    return { text: lines.join('\n\n'), refs, focus: items[0].key };
  }
  if (intent.documents) {
    const docs = items.filter((x) => x.kind === 'document' || x.kind === 'note');
    if (!docs.length)
      return {
        text: 'Aucune fiche correspondante dans les extraits accessibles. Vérifie la recherche ou l’option Obsidian.',
        refs,
      };
    return {
      text:
        docs
          .slice(0, 3)
          .map((x) => x.title + ' — ' + excerpt(x.text, intent.query, 300) + ' ' + cite(x))
          .join('\n\n') +
        '\n\nVérifie la pièce d’origine avant de trancher. La date de l’index décrit la copie.',
      refs,
      focus: docs[0].key,
    };
  }
  const lines = [],
    selected = lead[index];
  if (intent.wait && !lead.some((s) => waiting.has(s.kind)))
    lines.push('Je ne vois pas de demande explicite dans les statuts disponibles.');
  if (selected) {
    const proof = selected.evidence.map((id) => items.find((x) => x.id === id)).filter(Boolean);
    const names = proof.map(cite).join(' ');
    lines.push(selected.project + ' · ' + selected.title + '\n' + selected.reason + ' ' + names);
    lines.push(selected.next);
    if (intent.follow && !intent.next) {
      const x = proof[0];
      if (x)
        lines.push(
          (x.kind === 'session'
            ? x.text
              ? 'Je m’appuie sur la dernière réponse de ' + (x.agent || 'l’agent')
              : 'Seul le statut du fil est disponible'
            : 'Je m’appuie sur « ' + (x.origin || x.title) + ' »') +
            (x.at ? ' (' + frDate(x.at) + ')' : '') +
            ' ' +
            cite(x) +
            '. ' +
            (x.kind === 'session'
              ? waiting.has(x.status)
                ? 'Le statut confirme une attente, sans préjuger de ta décision.'
                : 'Un tour terminé ne garantit pas la réussite de la mission.'
              : x.kind === 'service'
                ? 'C’est la version annoncée par le serveur au moment du relevé.'
                : 'La version active reste à vérifier séparément.'),
        );
      const extra = items.find(
        (r) => r.key === selected.key && !proof.includes(r) && ['journal', 'commit', 'next'].includes(r.kind),
      );
      if (extra)
        lines.push('À recouper avec ' + extra.title + ' — ' + trim(extra.text, 260) + ' ' + cite(extra));
    } else if (!intent.advice && !intent.next) {
      const others = lead
        .filter((s) => s !== selected && (s.priority >= 42 || (intent.combined && s.kind === 'success')))
        .slice(0, 3);
      for (const s of others) {
        const citations = s.evidence
          .map((id) => items.find((x) => x.id === id))
          .filter(Boolean)
          .map(cite);
        if (citations.length)
          lines.push(s.project + ' · ' + s.title + ' — ' + trim(s.reason, 140) + ' ' + citations.join(' '));
      }
    }
  }
  if (!selected || intent.combined || (!intent.follow && !intent.advice && !intent.wait)) {
    for (const key of unique(items.map((x) => x.key)).slice(0, 6)) {
      if (refs.some((x) => x.key === key)) continue;
      const group = items.filter((x) => x.key === key);
      const x = group.find((x) => x.kind !== 'next') || group[0];
      const important = x.kind === 'journal' ? trim(x.text.split(/\s*\|\s*/)[0], 265) : fact(x, 285);
      lines.push(x.project + ' · ' + important + ' ' + cite(x));
      if (x.kind === 'session' && !x.text) lines.push('Le statut seul ne me permet pas d’évaluer le résultat.');
      if (!selected) {
        const outcome =
          x.kind === 'journal' ? x.text.split(/\s*\|\s*/).find((v) => /^reste\b/.test(norm(v))) : '';
        if (outcome) lines.push(trim(outcome, 230) + ' ' + cite(x));
        const other =
          group.find((r) => r !== x && r.kind === 'next') ||
          group.find(
            (r) => r !== x && ['journal', 'commit', 'event', 'release', 'mail', 'issue'].includes(r.kind),
          );
        if (other) lines.push(fact(other, 260) + ' ' + cite(other));
      }
    }
  }
  if (intent.since === 'read' && !Object.keys(data.lastRead).length)
    lines.unshift('Premier relevé sur les dernières 24 heures et les demandes en attente.');
  return {
    text: lines.join('\n\n'),
    refs,
    signal: selected?.id || '',
    focus: selected?.key || items[0]?.key || '',
  };
}
