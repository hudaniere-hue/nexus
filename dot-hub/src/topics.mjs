import { norm, score, words } from './core.mjs';

// Le moteur sans modèle distingue une demande de tri, une recherche sur
// un objet nommé et un bilan d'ensemble. Les accents n'influent pas sur le tri.
export function outcomeFor(q) {
  if (/\b(?:quels? tests?|quelles? verifications?|quels? controles?|lesquels?|qu est ce qui|qui)\b/.test(q)) {
    if (/\b(?:pas reussi|pas passe|echoue|echoues|echecs?|rate|rates|casse|plante|en erreur)\b/.test(q))
      return 'error';
    if (
      !/\b(?:se passe|s est passe|passe t il)\b/.test(q) &&
      /\b(?:passe|passes|reussi|reussis|reussies|au vert|valides?|validees?|fonctionne)\b/.test(q)
    )
      return 'success';
    if (/\b(?:a fini|ont fini|a termine|ont termine|est termine|sont termines)\b/.test(q)) return 'done';
  }
  if (
    /\b(?:seulement les echecs|liste des echecs|derniers echecs|quelles erreurs|les tests en echec|les echecs de tests)\b/.test(
      q,
    )
  )
    return 'error';
  if (/\b(?:seulement les succes|tests reussis|tests au vert|les tests valides)\b/.test(q)) return 'success';
  return '';
}
const generic = new Set(
  words(`aide avis alors analyse administrateur agents seul besoin veux voir peux pourrais pouvoir
  actuel actuels actuelle actuellement général globale global dernièrement globalement précisement complet complète exact exacte
  bilan moi par toi des autres travaille travaillent bosses faisant agents coup question spécifique parle parlent sait savons
  avances avancement vraiment le point bilan situation bilan résumé résume détaillé détailler synthèse
  explique explique-moi problème risque nouveau nouveautés dernière dernière fois récents éléments encore prochaine prochain
  étapes maintenant suite détails suite resultats avancée avancées progrès retour depuis départ travail matin arrivé passé
  passe passé passes passés passe-t-il dans en sois est-ce c'est reste vers quoi pour reste faire sur eu
  placer place conseille ferais ferait penses recommandes preuves disponible priorité détaille précise etapes
  projet question montrer concerne concernant parle savoir sait sais chercher recherche trouve dire dit disent de quoi
  attends besoin état cette échéance actions activité aujourd hui as-tu es-tu on comme vite tout tous globale général
  rapport changements change changé importantes important sujet soir où demain surtout utilise utilisent utilisé qui
  avance nouveau nouvelles dernier voir organiser technique rapide cours honnêtement nom quels dernieres dernières
  confirme confirmes réellement testé testée essayer utilise comprendre contient pourquoi verifie
  urgent cours en premier tâches intervention occupé maison récente concret concrètement validation validé validée`),
);
export function topicFor(q, aliases = [], agent = '') {
  const query = norm(q);
  const ignored = new Set(aliases.flatMap(words).concat(words(agent)));
  const terms = words(q).filter((k) => !ignored.has(k) && !generic.has(k));
  if (!terms.length) return [];
  const target =
    /\b(?:sur|pour|concernant|a propos|au sujet|utilis\w*|mentionn\w*|recherche|retrouve|cherche|trouve|parle|quel projet|quels projets|est ce que|ou en est|que dit|ou est|qui a|qui utilise|que sait|que savons|que sais|que peux tu dire|ou en sont|des nouvelles de)\b/.test(
      query,
    );
  return target ? terms : [];
}
export function focused(items, terms) {
  if (!terms?.length) return items;
  const matches = items.map((x) => ({ x, n: score(terms, [x.title, x.text].join(' ')) }));
  const best = matches.reduce((n, r) => Math.max(n, r.n), 0);
  if (!best) return [];
  // Inclure des sources complémentaires dont la terminologie est plus courte.
  return matches.filter((r) => r.n >= Math.max(1, Math.floor(best / 2))).map((r) => r.x);
}
