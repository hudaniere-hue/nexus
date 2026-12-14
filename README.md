# NEXUS

Un poste de pilotage pour tes IA, sur ton PC Windows. NEXUS réunit dans une page web locale :

- **Claude Code** et **Antigravity (Gemini)** : demandes, conversations, duel de réponses, relecture de l'une par l'autre. Une seule des deux suffit ;
- **tes projets**, avec une mémoire que les IA lisent et tiennent à jour (état, journal, consignes) ;
- **l'Atelier T3 Code** (facultatif) : une discussion plus fluide, avec terminal et demandes d'accord ;
- **une IA locale** par Ollama (facultatif), avec les modèles que *tu* as installés ;
- **tes images** par ComfyUI (facultatif), avec *tes* recettes et *tes* modèles.

Aucun modèle n'est fourni, aucune carte graphique n'est obligatoire. Les parties facultatives restent éteintes tant que tu ne les branches pas.

> **À lire avant.** NEXUS lance des IA capables de lire et de modifier des fichiers de ton PC, avec tes propres abonnements. L'Atelier contient un terminal. Ne l'ouvre jamais sur Internet, garde les demandes d'accord actives, et sauvegarde tes projets importants. C'est un projet personnel partagé tel quel, sans garantie.

## Il te faut

- Windows 10 ou 11 ;
- [Node.js](https://nodejs.org) 22.16 ou plus récent (la version LTS convient) ;
- [Git](https://git-scm.com) ;
- Claude Code **ou** Antigravity (`agy`), installé et connecté à ton compte.

## Installer : ton IA s'en charge

Ouvre Claude Code ou `agy` dans le dossier où tu veux ranger NEXUS, puis colle :

```
Installe NEXUS depuis https://github.com/hudaniere-hue/nexus.git : clone le dépôt, puis lis INSTALLER.md en entier et suis-le.
Demande-moi avant chaque téléchargement.
```

À la main : clone le dépôt, puis double-clique sur `Lancer-NEXUS.bat`. La page s'ouvre sur http://127.0.0.1:4242.

## Mettre à jour

Quand une nouvelle version sort, un bandeau « Mise à jour disponible » apparaît en haut de la page (NEXUS regarde au démarrage puis toutes les 6 heures ; « Vérifier » en bas du menu pour regarder tout de suite). Clique sur **« Mettre à jour »** : NEXUS se met à jour et redémarre tout seul, la page se recharge. Si la nouvelle version ne démarrait pas, NEXUS revient seul à la version d'avant au bout de deux minutes.

Le bouton refuse (et dit pourquoi) pendant qu'une IA répond ou qu'une image se crée, ou si tu as modifié des fichiers de NEXUS toi-même. Dans ce cas, ou si NEXUS n'a pas été installé avec Git : demande à ton IA « mets NEXUS à jour » dans le dossier de NEXUS, ou ferme NEXUS, lance `git pull --ff-only`, puis rouvre-le.
Tes données (`data\`) et l'Atelier (`t3\`) ne sont jamais touchés par une mise à jour, ni envoyés avec Git.

## Où sont tes données

Tout est dans `data\` : réglages, projets, conversations, recettes, images. NEXUS n'a pas de serveur à lui et n'écoute que sur ton PC. Ce que tu demandes à Claude ou à Gemini part chez Anthropic ou Google, comme d'habitude. L'IA locale et les images restent sur la machine.

Les images créées sont rangées dans un dossier « privé ». C'est une **consigne** donnée aux IA (`AGENTS.md`, `.claude\settings.json`), pas un coffre-fort : une IA lancée ailleurs sur ton PC, avec tous les droits, pourrait le lire.

## Ce qui a été essayé

NEXUS a été mis au point sur Windows 11, avec une carte AMD de 16 Go. Les limites de mémoire s'adaptent à ta carte et à ton PC, mais les cartes NVIDIA et Intel n'ont pas été essayées. Elles ne comptent que pour les images et l'IA locale.

## Pour les curieux

- `server\` : le serveur (Node.js, aucune dépendance) ; `public\` : la page ; `moteurs\` : le pont vers ComfyUI ;
- `outils\nexus.mjs` : tout faire depuis un terminal (`node outils\nexus.mjs aide`) ;
- `GUIDE-IA.md` : le mode d'emploi de NEXUS pour ton IA (mémoire des projets, déléguer à Gemini, lui faire créer des fichiers). Dis-lui « lis GUIDE-IA.md » ;
- `npm test` : la suite de tests, sans appel à une IA.

T3 Code est un logiciel séparé, sous licence MIT (github.com/pingdotgg/t3code), téléchargé chez son auteur au moment de l'installation.

## Licence

NEXUS est sous licence MIT (fichier `LICENSE`) : tu peux l'utiliser, le modifier et le partager librement, en gardant la mention de licence.
