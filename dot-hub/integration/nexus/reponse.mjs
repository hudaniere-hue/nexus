// Lire un fil T3 et y répondre depuis la page du téléphone, sans passer par un modèle.
// Mêmes contrôles qu'avec Dot : même tour, question inchangée, projet modifiable, jamais une permission.
import { join } from 'node:path';
import { check } from '../../src/core.mjs';
import { runtimeRoot } from '../../src/store.mjs';
import { projects } from './personal.mjs';
import { readOptions } from './profil.mjs';
import { localDelivery } from './threads.mjs';

export function directReplies({
  root = join(runtimeRoot(), 'hub'),
  options = () => readOptions(root).t3,
  delivery = {},
  ...injected
} = {}) {
  let reader;
  // Un envoi par brouillon. Redemandé après une coupure, il rend le même résultat au lieu de repartir.
  const sent = new Map();
  let busy = 0;
  function open(reply) {
    const t3 = options();
    check(t3?.enabled === true, 'La lecture de T3 n’est pas activée sur le Mac.', 403);
    check(!reply || t3.reply === true, 'Les réponses à tes agents ne sont pas activées sur le Mac.', 403);
    reader ??= projects({
      direct: true,
      delivery: {
        ...localDelivery(t3, root),
        ...delivery,
        // Aucun modèle ici : l'accord est le geste de la personne sur sa page, vérifiée par NEXUS et Tailscale.
        proof: () => 'telephone',
        arm: undefined,
        open: () => {},
      },
      ...injected,
    });
    return reader;
  }
  const text = (x, re) => check(typeof x === 'string' && re.test(x), 'Demande invalide. Recharge la page.');
  return {
    read: async ({ ref }) => {
      text(ref, /^[0-9a-f]{12}$/);
      return open().progress({ ref });
    },
    prepare: async ({ ref, texte }) => {
      text(ref, /^[0-9a-f]{12}$/);
      const { brouillon, agent, projet, titre, mode } = await open(true).draft({ ref, texte });
      return { brouillon, texte, agent, projet, titre, mode, duree: 120 };
    },
    reply: async ({ brouillon }) => {
      text(brouillon, /^[\w-]{8,80}$/);
      if (!sent.has(brouillon)) {
        const r = open(true);
        busy++;
        sent.set(
          brouillon,
          r.confirm({ brouillon }).finally(() => busy--),
        );
        if (sent.size > 40) sent.delete(sent.keys().next().value);
      }
      const { statut, agent, projet } = await sent.get(brouillon);
      return { statut, agent, projet };
    },
    get busy() {
      return busy > 0;
    },
  };
}
