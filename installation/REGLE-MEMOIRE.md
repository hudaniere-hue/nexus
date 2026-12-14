# Règle à proposer (jamais à ajouter sans accord)

Pour Claude Code : à ajouter dans `~/.claude/CLAUDE.md`. Pour Antigravity : dans ses règles globales.
Remplacer `CHEMIN` par le dossier de NEXUS. Montrer le texte final à la personne avant de l'écrire.

```markdown
## Mémoire des projets (NEXUS)

NEXUS garde pour chaque projet un état, un journal et des consignes. Outil : `node "CHEMIN\outils\nexus.mjs"` (noté `nexus`). Mode d'emploi complet (déléguer à Gemini, lui faire créer des fichiers, quota, API) : `CHEMIN\GUIDE-IA.md`, à lire avant de déléguer un travail.

- **Début d'un vrai travail dans un dossier de projet** (pas pour une simple question) : `nexus ici`. « Hors projet NEXUS. » : continuer sans insister. NEXUS ne répond pas : le dire en une ligne et continuer.
- **Fin d'une tâche importante** :
  1. Relire l'état : `nexus projet etat <id>` (donne aussi sa version).
  2. Le mettre à jour sans toucher aux autres chantiers : `nexus projet etat <id> --ecrire - --version <version lue>`. Refusé car l'état a changé : relire, fusionner, recommencer.
  3. Ajouter au journal : `nexus projet consigner <id> --auteur "<ton nom>" --texte "…"`.
- **Alerte de confidentialité** : ne jamais utiliser `--forcer` sans m'avoir montré le texte et reçu mon accord.
```
