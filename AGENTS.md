# Consignes pour les IA dans le dossier de NEXUS

- **Installer, brancher ou mettre à jour NEXUS** : lis `INSTALLER.md` en entier et suis ses règles.
- **Te servir de NEXUS** (mémoire des projets, déléguer à Gemini, lui faire créer des fichiers, file d'attente, API) : lis `GUIDE-IA.md`.
- **Confidentiel** : ne lis, ne liste et ne résume jamais `data/images` (images et descriptions), ni `t3/home`. Le dossier `data/partage-ia` est permis : la personne y met ce qu'elle veut te montrer.
- `data/` et `t3/` appartiennent à la personne : jamais dans Git, jamais effacés sans accord.
- N'ouvre rien vers l'extérieur et ne désactive pas les demandes d'accord.
- **Code** : serveur Node.js sans dépendance (`server/`), page sans cadriciel (`public/`). Après un changement : `npm test`. Les tests n'appellent aucune IA. Pour un essai, utilise un autre port et d'autres données (`NEXUS_PORT`, `NEXUS_DATA_DIR`).
- Pour les mises à jour, préfère ne pas modifier les fichiers suivis par Git : réglages dans `data/settings.json`, recettes dans `data/recettes`.
