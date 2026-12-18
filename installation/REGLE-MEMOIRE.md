# Règle à proposer (jamais à ajouter sans accord)

Pour Codex (`~/.codex/AGENTS.md`), Claude Code (`~/.claude/CLAUDE.md`) ou Gemini dans Antigravity (règles globales). Vérifier d’abord si une règle existe déjà et signaler toute contradiction.
Remplacer `CHEMIN` par le dossier de NEXUS. Avec l’application, utiliser `/Applications/NEXUS.app/Contents/Resources/nexus` et remplacer `node` par `/Applications/NEXUS.app/Contents/MacOS/node`. Montrer le texte final à la personne avant de l'écrire.

```markdown
## Mémoire des projets (NEXUS)

NEXUS garde pour chaque projet un état, un journal et des consignes. Outil : `node "CHEMIN/outils/nexus.mjs"` (noté `nexus`). Avant de déléguer, consulter `CHEMIN/REFERENCE-IA.md` pour les droits, commandes et quotas.

- Au début du travail, à la reprise ou au changement de projet, utiliser `nexus ici` depuis le dossier cible si le contexte n’est pas déjà fourni. Vérifier chemin et identifiant. Hors projet, ne rien écrire dans NEXUS. Si le serveur ne répond pas, le signaler et continuer si possible.
- Lire l’état, le journal récent, les consignes et les fichiers systématiques indiqués par le projet. Consulter les autres documents selon le besoin. Respecter les demandes sans outil, sans mémoire ou en lecture seule.
- **Fin d'une tâche importante** :
  1. Relire l'état : `nexus projet etat <id>` (donne aussi sa version).
  2. Si la reprise change, garder les autres chantiers et suivre les limites affichées par NEXUS. Écrire avec `nexus projet etat <id> --ecrire - --version <version lue>`. Si l’état a changé, relire et fusionner.
  3. Ajouter au journal : `nexus projet consigner <id> --auteur "<ton nom>" --texte "…"`.
  4. Vérifier la transmission par relecture. Ne rien écrire après une simple consultation ou une tâche en lecture seule.
- **Alerte de confidentialité** : ne jamais utiliser `--forcer` sans m'avoir montré le texte et reçu mon accord.
```
