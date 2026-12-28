# NEXUS

> **Mise à jour particulière · Dot 1.30.0.** Le bouton « Mettre à jour » installe le code. **Si Dot est déjà configuré, ferme-le avant la mise à jour puis rouvre-le.** Les mails et les alertes du téléphone sont facultatifs et se règlent ensuite. Pour une première installation, la configuration de Dot reste nécessaire. Lis [SETUP-DOT.md](SETUP-DOT.md) avant toute activation. Le parcours classique reste disponible.
>
> Ouvre **Configurer Dot · 1.26** dans NEXUS pour les étapes, le texte à donner à ton IA et le [guide de Dot](dot-hub/GUIDE-DOT.md). Les notes de projet, le profil Antigravity, les connecteurs et l’extension Edge se règlent séparément. Avec le Hub, le texte, la voix et les éléments de contexte utilisés peuvent être transmis à Google. Les règles de voix locale de Dot classique ne couvrent pas les appels Antigravity.

NEXUS réunit tes IA et tes projets dans une page web locale sur ton PC Windows.

**Nouveau en 1.30** · [Livrables](LIVRABLES.md) remplace l’ancien panneau Aperçu. Ouvre une réponse avec **F10**, annote un passage, compare deux versions et garde la décision dans une note privée. **Ctrl + K** cherche dans tout NEXUS. Détail dans les [changements](CHANGEMENTS.md).

- **[Obsidian](OBSIDIAN.md)** pour garder les rapports, les relier et préparer un brouillon dans l’Atelier. Le coffre Markdown se configure par projet.
- **[Dot, ton assistant](DOT.md)** pour discuter par écrit ou à la voix, consulter un projet et préparer des missions. Dot peut utiliser GPT avec ton compte ChatGPT connecté à Codex, ou un modèle sur ton PC.
- **Les quotas Gemini, Codex et Claude Code** dans l’accueil, la file et l’Atelier T3, avec les périodes réellement fournies par chaque compte.

- **Claude Code** et **Antigravity (Gemini)** : demandes, conversations, duel de réponses, relecture de l'une par l'autre. Ces fonctions demandent au moins une des deux IA.
- **tes projets**, avec une mémoire que les IA lisent et tiennent à jour (état, journal, consignes) ;
- **l'Atelier T3 Code** (facultatif) : une discussion plus fluide, avec terminal et demandes d'accord ;
- **une IA locale** par Ollama (facultatif), avec les modèles que *tu* as installés ;
- **tes images** par ComfyUI (facultatif), avec *tes* recettes et *tes* modèles.

Aucun modèle n'est fourni, aucune carte graphique n'est obligatoire. La mise à jour ne télécharge aucun modèle et n’ajoute aucun compte. NEXUS interroge les outils installés pour lire tes quotas, sans envoyer de question.

> **À lire avant.** NEXUS lance des IA capables de lire et de modifier des fichiers de ton PC, avec tes propres abonnements. L'Atelier contient un terminal. Ne l'ouvre jamais sur Internet, garde les demandes d'accord actives, et sauvegarde tes projets importants. C'est un projet personnel partagé tel quel, sans garantie.

## Il te faut

- Windows 10 ou 11 ;
- [Node.js](https://nodejs.org) 22.16 ou plus récent (la version LTS convient) ;
- [Git](https://git-scm.com) ;
- Claude Code, Antigravity (`agy`) ou Codex connecté à ChatGPT pour utiliser GPT dans Dot.

## Essayer avec des exemples

Depuis une copie des sources, exécute `npm run essai` puis ouvre l’adresse affichée. Un rapport fictif apparaît avec deux versions, un graphique et une remarque. L’envoi et les connexions aux services sont désactivés. Arrête la démo avec Ctrl+C.

## Installer : ton IA s'en charge

Ouvre ton assistant de programmation dans le dossier où tu veux ranger NEXUS, puis colle :

```
Installe NEXUS depuis https://github.com/hudaniere-hue/nexus.git : clone le dépôt, puis lis INSTALLER.md en entier et suis-le.
Lis aussi SETUP-DOT.md. Explique-moi les choix séparés pour Dot avant de les activer. Demande-moi avant chaque téléchargement.
```

À la main : clone le dépôt, puis double-clique sur `Lancer-NEXUS.bat`. La page s'ouvre sur http://127.0.0.1:4242.

## Garder une méthode dans Obsidian

Sur ton PC, ouvre **Projets → Relier à Obsidian** et choisis un dossier vide pour ce premier projet. Dans l’Atelier, appuie sur **F10**, puis choisis **Garder en note** sur un rapport. Retrouve-le dans **Notes**, ajoute un lien `[[Titre de la note]]` et suis-le dans **Carte**. Tu peux aussi travailler dans la vue **Obsidian** sans installer T3 ou Obsidian.

Chaque projet reste indépendant. La première liaison active le mode **Autonome** pour les fiches des IA. Tes propres notes restent privées pour les outils de NEXUS tant que tu ne partages pas une version. L’état et le journal continuent de servir à la reprise. Le [guide Obsidian](OBSIDIAN.md) explique la première ouverture du coffre, les modes Assisté et Manuel et le panneau facultatif dans l’application.

## Essayer Dot classique

Ouvre **Mon assistant → Discussion générale** et écris « Fais le point » puis « Précise » pour lire un bilan local sans interroger un modèle. Dans les réglages d’appel, **Essai de dictée** permet de vérifier la transcription sans envoyer ta phrase. Pour discuter avec GPT, vérifie que Codex est connecté à ChatGPT. Dot refuse les clés d’API pour cette connexion. Les messages consomment le quota de ton compte. Les fonctions Claude et Gemini restent disponibles séparément.

Une nouvelle installation démarre en **Observation**. Les missions qui interrogent une IA, les actions de projet et la coordination T3 nécessitent des autorisations supplémentaires. Pour garder une discussion sur le PC, choisis **Confidentiel** avant le premier message et configure un moteur local.

[Guide de Dot classique](DOT.md) · [Sources du compagnon Windows](compagnons/windows) · [Projet iPhone et signature](compagnons/iphone/GUIDE.md). Les voix, modèles et applications compilées s’installent séparément.

## Mettre à jour

Quand une nouvelle version sort, un bandeau « Mise à jour disponible » apparaît en haut de la page (NEXUS regarde au démarrage puis toutes les 6 heures ; « Vérifier » en bas du menu pour regarder tout de suite). Clique sur **« Mettre à jour »** : NEXUS se met à jour et redémarre tout seul, la page se recharge. Si la nouvelle version ne démarrait pas, NEXUS revient seul à la version d'avant au bout de deux minutes.

Le bouton refuse (et dit pourquoi) pendant qu'une IA répond ou qu'une image se crée, ou si tu as modifié des fichiers de NEXUS toi-même. Dans ce cas, ou si NEXUS n'a pas été installé avec Git : demande à ton IA « mets NEXUS à jour » dans le dossier de NEXUS, ou ferme NEXUS, lance `git pull --ff-only`, puis rouvre-le.
Tes données (`data\`) et l'Atelier (`t3\`) ne sont jamais touchés par une mise à jour, ni envoyés avec Git.

## Où sont tes données

Le dossier `data\` contient les réglages, projets, conversations, recettes et images. Si tu relies Obsidian, garde une sauvegarde du coffre Markdown externe avec tes données NEXUS. NEXUS n'a pas de serveur à lui et n'écoute que sur ton PC. Ce que tu demandes à Claude ou à Gemini part chez Anthropic ou Google, comme d'habitude. Avec GPT, Dot envoie le texte et le contexte autorisé à OpenAI. En mode hybride, certains échanges locaux peuvent être repris dans une question distante. Dans Dot classique, l’audio est traité sur le PC. L’historique de Dot classique reste dans `data/.local/dot/`. Les extensions de courrier, d’agenda, d’accès distant et de notification sont désactivées au départ.

Les images créées sont rangées dans un dossier « privé ». C'est une **consigne** donnée aux IA (`AGENTS.md`, `.claude\settings.json`), pas un coffre-fort : une IA lancée ailleurs sur ton PC, avec tous les droits, pourrait le lire.

## Ce qui a été essayé

NEXUS a été mis au point sur Windows 11, avec une carte AMD de 16 Go. Les limites de mémoire s'adaptent à ta carte et à ton PC, mais les cartes NVIDIA et Intel n'ont pas été essayées. Elles ne comptent que pour les images et l'IA locale.

## Ce que les IA lisent au démarrage

Dans **Projets**, sélectionne NEXUS pour voir les fichiers demandés à l’IA. Par défaut, seul le [guide court](GUIDE-IA.md) est systématique, en complément de l’état, des consignes et du journal récent. Le mode d’emploi, l’[historique](CHANGEMENTS.md) et la [référence technique](REFERENCE-IA.md) sont disponibles sur demande.

La mise à jour conserve les réglages personnalisés et les autres projets. Si ta fiche demande déjà le README à chaque fois, tu peux le passer sur **Sur demande** et mettre le guide sur **Toujours lu**. Vérifie aussi les éventuelles consignes personnelles de ton assistant. NEXUS ne les modifie pas.

La liste indique des chemins à l’IA quand elle peut accéder au dossier. Dot garde ses propres règles de partage et de sélection des références.

## Pour les curieux

- `server\` : le serveur (Node.js, aucune dépendance) ; `public\` : la page ; `moteurs\` : le pont vers ComfyUI ;
- `outils\nexus.mjs` : tout faire depuis un terminal (`node outils\nexus.mjs aide`) ;
- [Référence des IA](REFERENCE-IA.md) pour les commandes, la délégation et les exemples d’API ;
- `npm test` : la suite de tests, sans appel à une IA.

T3 Code est un logiciel séparé, sous licence MIT (github.com/pingdotgg/t3code), téléchargé chez son auteur au moment de l'installation.

## Licence

NEXUS est sous licence MIT (fichier `LICENSE`) : tu peux l'utiliser, le modifier et le partager librement, en gardant la mention de licence.
