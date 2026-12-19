// Formulations de lecture seule, partagées par le navigateur et le serveur.
// Ne jamais utiliser ce nettoyage pour un accord, une action ou un changement de profil.
export function reportWords(text) {
  let q = String(text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  // En conversation, la question arrive souvent après une réponse à « ça va ? ».
  // N'enlever que des débuts connus, jamais tout ce qui précède une virgule.
  for (let i = 0; i < 8; i++) {
    const next = q.replace(
      /^(?:euh|heu|ben|bah|bon|alors|donc|oui|ouais|ok|okay|merci|salut|bonjour|hey|dot|dis moi|dites moi|s il (?:te|vous) plait|tres bien|tranquille|ca va(?: etre| et toi)?(?: bien)?) /,
      '',
    );
    if (next === q) break;
    q = next;
  }
  return q
    .replace(
      /^(?:est ce que )?(?:tu (?:peux|pourrais|sais|es capable de)|t es capable de|(?:peux|pourrais|sais) tu|vous (?:pouvez|pourriez)|(?:pouvez|pourriez) vous) (?:me )?/,
      '',
    )
    .replace(/^(?:j aimerais|je voudrais|je veux) (?:savoir |voir |que tu me )/, '')
    .replace(
      /^(?:dire|donne[rz]?|montre[rz]?|affiche[rz]?|indique[rz]?|rappeler|decrire|me dire|dresser)(?: moi)? /,
      '',
    )
    .replace(
      /(?: (?:s il (?:te|vous) plait|merci|stp|actuellement|en ce moment|maintenant|aujourd hui)){1,3}$/,
      '',
    )
    .replace(
      /^(?:faire|faites|fais|fait|fasses) (?:moi )?(?:le|un) (?:petit |rapide )?(point|bilan|topo|resume|retour)\b/,
      'fais le $1',
    );
}

// Une demande sur tout le tableau et une demande sur un seul projet ont des périmètres différents.
export function projectQuestion(words) {
  if (
    /^(?:fais le (?:point|bilan)|mes projets|sur quoi travaillent les agents)$/.test(words) ||
    /^quel(?:le)?s? (?:sont les |sont mes )?projets? (?:sont |est )?(?:actifs?|en cours)$/.test(words)
  )
    return { kind: 'brief' };

  const q = words
    .replace(/^(?:voir|vois tu|tu vois|vous voyez) /, '')
    .replace(/^(?:quel est|quelle est|quelles sont|quels sont|c est quoi|qu est ce que c est) /, '')
    .replace(/^(?:fais le|un|le) (?:point|bilan|topo|resume|retour) (?:sur |de )?/, '')
    .replace(/^(?:m en dire plus|en savoir plus|plus de details) sur /, 'suivi sur ')
    .replace(
      /^(?:l |la |le |les |un )?(?:etat(?: d (?:avancement|avancee)| des lieux)?|statut|situation|avancement|avancees?|activite|progression)(?: en cours| actuel| actuelle)? /,
      'suivi ',
    )
    .replace(
      /^(?:ou (?:est ce qu )?on en est|on en est ou|ou en est on|ou en sont|a quel stade en sont|comment (?:ca )?avance(?:nt)?|ca (?:avance comment|donne quoi)|que se passe t il|(?:qu est )?ce qu il se passe|(?:qu est )?ce qui (?:tourne|est en cours|se passe)) /,
      'suivi ',
    )
    .replace(/^suivi (?:en ce moment|actuellement) /, 'suivi ');
  if (
    /^(?:mes|les|nos) (?:projets|sessions) (?:ils |elles )?(?:en sont ou|ca donne quoi|ca avance comment)$/.test(
      q,
    )
  )
    return { kind: 'brief' };
  if (q === words) return null;
  if (
    /^(?:mes travaux|ce projet|suivi (?:de ce|du) projet)$/.test(q) ||
    /^(?:suivi )?(?:(?:dans|sur|de|avec|cote|pour) )?(?:(?:mes|les|nos|des) (?:differents )?)?(?:projets|sessions|fils)(?: nexus)?(?: en cours| actifs| de travail)?$/.test(
      q,
    )
  )
    return { kind: 'brief' };
  // Un nom inconnu ou ambigu sera refusé par le serveur. Ne jamais le remplacer par un bilan général.
  const target =
    q.match(
      /^(?:suivi )?(?:(?:du|de mon|sur le|dans le|pour le|avec le|le) projet |(?:sur|dans|de|avec|pour) (?=nexus$))(.{1,70})$/,
    )?.[1] ||
    (/^(?:ou (?:est ce qu )?on en est|on en est ou|ou en est on) sur /.test(words) &&
      q.match(/^suivi sur (.{1,70})$/)?.[1]);
  if (target && !/\b(?:et|puis|ensuite|demain)\b/.test(target))
    return { kind: 'project', target, detail: true };
  return null;
}
