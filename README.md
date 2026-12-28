# NEXUS pour Mac · Alpha

> **Mise à jour particulière · Dot 1.30.0-mac.alpha.1.** Le bouton « Mettre à jour » ou le remplacement de l’application installe le code. **Si Dot est déjà configuré, ferme-le avant la mise à jour puis rouvre-le.** Les mails et les alertes du téléphone sont facultatifs et se règlent ensuite. Pour une première installation, la configuration de Dot reste nécessaire. Lis [SETUP-DOT.md](SETUP-DOT.md) avant toute activation. Le parcours classique reste disponible.
>
> Ouvre **Configurer Dot · 1.26** dans NEXUS pour les étapes, le texte à donner à ton IA et le [guide de Dot](dot-hub/GUIDE-DOT.md). Les notes de projet, le profil Antigravity, les connecteurs et l’extension Edge se règlent séparément. Avec le Hub, le texte, la voix et les éléments de contexte utilisés peuvent être transmis à Google. Les règles de voix locale de Dot classique ne couvrent pas les appels Antigravity.

NEXUS rassemble tes projets, leur mémoire et tes assistants IA dans une page locale. Cette préversion Mac reprend la version 1.30.0. Elle vise d’abord les **Mac Apple Silicon**. Pour Windows, garde la [version habituelle](https://github.com/hudaniere-hue/nexus/tree/main).

**Nouveau en 1.30** · [Livrables](LIVRABLES.md) remplace l’ancien panneau Aperçu. Ouvre une réponse avec **F10**, annote un passage, compare deux versions et garde la décision dans une note privée. **⌘K** cherche dans tout NEXUS. Détail dans les [changements](CHANGEMENTS.md).

Les jauges Gemini, Codex et Claude Code indiquent les quotas restants. Claude Code doit avoir enregistré un relevé local récent sur ce Mac.

## Premier essai

Consulte le [guide Mac](INSTALLER.md) pour l’application ou les sources. La page s’ouvre sur [cet ordinateur](http://127.0.0.1:4242/). Commence par un dossier de démonstration et garde les demandes d’accord actives.

1. Ajoute un dossier dans **Projets**. Choisis la lecture seule pour commencer.
2. Enregistre une phrase dans **État**, ajoute une note au **Journal** et rouvre le projet.
3. Dans **Mon assistant**, demande « Fais le point » pour consulter les compteurs sans modèle.
4. Si tu as déjà des comptes IA, connecte les outils de ton choix sur ce Mac. Les demandes classiques utilisent Claude Code ou Antigravity. Codex permet notamment d’utiliser GPT dans Dot. L’Atelier T3 intègre un terminal et ses propres demandes d’accord.

**Raccourcis** · ⌘K ouvre la palette. ⌘Entrée envoie la demande dans les champs compatibles. F9 et F10 contrôlent les panneaux de l’Atelier. Selon le clavier, maintiens aussi la touche fn.

## Notes Obsidian et Dot V5

## Essayer avec des exemples

Depuis une copie des sources, exécute `npm run essai` puis ouvre l’adresse affichée. Un rapport fictif apparaît avec deux versions, un graphique et une remarque. L’envoi et les connexions aux services sont désactivés. Arrête la démo avec Ctrl+C.

Pour essayer les notes, crée un projet de démonstration local autorisé en écriture et ouvre **Projets → Relier à Obsidian**. Choisis un nouveau dossier vide hors des projets. Un coffre déjà ajouté pour consultation peut rester en lecture seule. La liaison commence en mode Autonome. Dans **Mémoire**, choisis Assisté pour relire les propositions ou Manuel pour garder la rédaction en main. [Guide Obsidian](OBSIDIAN.md).

Dans **Mon assistant**, essaie le bilan de projets ou la dictée facultative. Le mode CPU de Dot reste disponible avec son modèle installé et suffisamment de mémoire. La mesure de mémoire vidéo dédiée est indisponible sur Mac. [Limites et réglages de Dot](DOT.md).

## Ce qui reste sur le Mac

Tes comptes, tes réglages et tes dossiers restent propres à cette installation. Une demande à une IA distante transmet les éléments choisis au fournisseur correspondant. Vérifie le contexte, les droits et les pièces jointes avant l’envoi. N’expose jamais le terminal T3 sur le réseau.

Les modèles, voix et logiciels facultatifs se téléchargent séparément avec ton accord. Les fonctions propres à Windows, notamment Outlook classique, les programmes .exe et le compagnon de bureau Windows, ne sont pas incluses dans l’application Mac. L’intégration T3 autonome demande un Mac Apple Silicon. Le fonctionnement sur Mac Intel reste expérimental.

## Pour contribuer

La branche `macos` a son propre circuit de validation et de mise à jour. Aucun changement de cette branche ne doit être fusionné automatiquement dans `main`. Les améliorations Windows sont à reprendre une par une après vérification.

- [Installer et dépanner](INSTALLER.md)
- [Essais sur Mac et construction](installation/ESSAIS-MAC.md)
- [Guide de Dot classique](DOT.md)
- [Guide pour les IA](GUIDE-IA.md) et [référence technique](REFERENCE-IA.md)
- [Historique](CHANGEMENTS.md) et [licence MIT](LICENSE)

T3 Code est un [logiciel distinct sous licence MIT](https://github.com/pingdotgg/t3code). L’application embarque Node.js avec ses mentions de licence.
