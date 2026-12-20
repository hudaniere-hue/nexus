import { hash, iso } from './core.mjs';
import { bindSource } from './sources/index.mjs';

const project = (key, name) => ({
  key: 'p:' + key,
  kind: 'project',
  name,
  binding: hash(key),
  allowSend: false,
});
export function demoSource(clock = Date.now) {
  const projects = [
    project('aurore', 'Aurore'),
    project('rivage', 'Rivage'),
    project('atelier', 'Atelier son'),
  ];
  let step = 0,
    advanced = clock();
  const start = clock();
  const stamp = (mins) => iso(mins <= 0 ? advanced : start - mins * 60_000);
  const row = (id, kind, title, text, min, other = {}) => ({ id, kind, title, text, at: stamp(min), ...other });
  const session = (id, title, agent, status, text, min) =>
    row(id, 'session', title, text, min, {
      status,
      agent,
      runKey: hash([id, 'tour']),
      origin: text ? 'Dernière réponse' : 'Statut uniquement',
      source: 'T3',
      localOnly: true,
    });
  function read(g, { query } = {}) {
    let items;
    if (g.key === 'p:aurore') {
      items = [
        row(
          'etat',
          'state',
          'État du projet',
          'La version 2.4 du catalogue est en validation. Une démonstration est prévue lundi.',
          130,
        ),
        row(
          'suite',
          'next',
          'Prochaines étapes',
          'Fusionner le nouveau menu et vérifier le retour arrière avant publication.',
          130,
        ),
        row(
          'journal',
          'journal',
          'Journal · validation',
          'Le nouveau menu a été fusionné sur la copie de test. Production inchangée. Il reste à vérifier le retour arrière.',
          31,
        ),
        session(
          'c1',
          'Migration des sauvegardes',
          'Claude',
          'done',
          '14 tests ont échoué. Le démarrage supprime les sauvegardes sur la copie de test. Bloquer la livraison.',
          13,
        ),
        session(
          'g1',
          'Choix du format',
          'Gemini',
          'input',
          'Faut-il conserver les exports CSV en plus du nouveau format ?',
          18,
        ),
        session(
          'a1',
          'Contrôle du retour arrière',
          'Codex',
          step > 0 ? 'done' : 'running',
          step > 0
            ? 'Le retour arrière a réussi sur une base fictive. La migration des données réelles reste à vérifier.'
            : '',
          step > 0 ? 0 : 8,
        ),
      ];
    } else if (g.key === 'p:rivage') {
      items = [
        row(
          'etat',
          'state',
          'État du projet',
          'Préparation du site en deux langues. Le domaine de test est prêt.',
          200,
        ),
        session(
          'c2',
          'Affichage du formulaire',
          'Claude',
          'done',
          'Les 14 tests ont réussi. La version est prête pour une validation manuelle sur mobile.',
          24,
        ),
        row(
          'j2',
          'journal',
          'Journal · livraison',
          'La préversion est prête sur la copie. Le téléphone réel reste à vérifier.',
          32,
        ),
      ];
      if (step > 1)
        items.unshift(
          session(
            'c3',
            'Accès au site de démonstration',
            'Luna',
            'approval',
            'Autorises-tu la mise en ligne du site de démonstration ?',
            -1,
          ),
        );
    } else {
      items = [
        row(
          'j3',
          'journal',
          'Journal · dictée',
          'Le profil précis s’appuie sur Whisper Small. Aucune mesure sur la voix réelle pour le moment.',
          47,
        ),
      ];
      if (query && g.docs)
        items.push(
          row(
            'd1',
            'document',
            'Réglages de dictée',
            'Whisper Small sur deux fils CPU. Le seuil long laisse 900 ms de silence avant de conclure.',
            70,
            { origin: 'Guide audio · édition 3', localOnly: true },
          ),
        );
    }
    return { items: items.filter((i) => i.kind !== 'session' || g.sessions), warnings: [] };
  }
  return {
    projects,
    read,
    get step() {
      return step;
    },
    advance() {
      step = (step + 1) % 3;
      advanced = clock();
    },
    grants: projects.map((p) => bindSource(p, { docs: true, sessions: true })),
  };
}
