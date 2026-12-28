# T3 dans NEXUS

**Rien à faire pour NEXUS 1.30.0-mac.alpha.1.** L’Atelier garde T3 0.1.16, la version essayée avec NEXUS et Dot.

## Pourquoi rester en 0.1.16

- **Fichiers.** Sous Windows, dans T3 0.1.18, « Revert files too » peut supprimer des fichiers situés hors du projet ([correctif](https://github.com/pingdotgg/t3code/pull/66901), attendu dans une version suivante).
- **Base.** T3 transforme sa base au premier démarrage d’une version plus récente, sans la sauvegarder. Une simple commande de cette version suffit. La 0.1.16 ouvre ensuite cette base sans prévenir, avec des fonctions cassées.
- **Dot** utilise la version la plus récente présente dans `t3/home/runtime/versions`. Avec un serveur plus ancien, il ne peut plus répondre.

## À ne pas faire

- `t3 update`, `t3 up` ou `t3 service install`.
- Copier un programme T3 dans le dossier des versions.
- Lancer une commande d’un T3 plus récent sur ta base, même T3 éteint.

## Changer de version plus tard

NEXUS choisit le programme T3 d’après ta base et refuse une base qu’il ne connaît pas. Une future version de NEXUS annoncera un passage conseillé. Il se fera alors NEXUS et Dot fermés :

```sh
node installation/basculer-t3.mjs                    # état des lieux, ne change rien
node installation/basculer-t3.mjs --preparer --oui   # télécharge à part, environ 190 Mo
node installation/basculer-t3.mjs --basculer --oui   # sauvegarde, transforme, vérifie, ou revient seul
node installation/basculer-t3.mjs --retour --oui     # reprend la dernière sauvegarde
```

La sauvegarde contient tes conversations : ne la partage pas. Après un retour, le travail fait entre-temps reste rangé dans `t3/sauvegardes`.

Cette bascule n’a été essayée que sous Windows.

Pour qualifier une version de T3 avant de l’ajouter à NEXUS, voir le [banc d’essai](outils/banc-t3/LISEZ-MOI.md).
