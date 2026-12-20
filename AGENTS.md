# Consignes pour les IA dans le dossier de NEXUS

> **Mise à jour particulière · Dot 1.25.2-mac.alpha.1.** Le bouton « Mettre à jour » ou le remplacement de l’application installe le code. **Pour valider les réponses T3 par raccourci, relance le setup Dot hors appel avec tes options et les droits souhaités, puis recharge l’extension Edge Dot 1.3.0 et NEXUS.** Si tu utilises une copie, mets aussi son dossier à jour. Pour une première installation, la configuration de Dot reste nécessaire. Lis [SETUP-DOT.md](SETUP-DOT.md) avant toute activation. Le parcours classique reste disponible.
>
> **IA chargée de la mise à jour**, préviens la personne même si le code est déjà à jour. Propose le setup séparé. Attends son accord pour les téléchargements, le partage avec Google de tous les projets (même privés), T3 et le redémarrage. Distingue dans ton bilan code installé, fonctions configurées, permissions accordées et essais réussis. Une version à jour ne prouve aucun de ces accès.

- **Installer, brancher ou mettre à jour NEXUS** : lis `INSTALLER.md` en entier et suis ses règles.
- Pour travailler sur NEXUS, lis une fois le [guide court](GUIDE-IA.md) à la reprise. Respecte les consignes et les fichiers systématiques de la fiche du projet. Consulte le mode d’emploi et l’historique selon le sujet. Avant de déléguer, consulte [la référence technique](REFERENCE-IA.md).
- **Confidentiel** : ne lis, ne liste et ne résume jamais `data/images` (images et descriptions), ni `t3/home`. Le dossier `data/partage-ia` est permis : la personne y met ce qu'elle veut te montrer.
- `data/` et `t3/` appartiennent à la personne : jamais dans Git, jamais effacés sans accord.
- N'ouvre rien vers l'extérieur et ne désactive pas les demandes d'accord.
- **Code** : serveur Node.js sans dépendance (`server/`), page sans cadriciel (`public/`). Après un changement : `npm test`. Les tests n'appellent aucune IA. Pour un essai, utilise un autre port et d'autres données (`NEXUS_PORT`, `NEXUS_DATA_DIR`).
- Pour les mises à jour, préfère ne pas modifier les fichiers suivis par Git : réglages dans `data/settings.json`, recettes dans `data/recettes`.
