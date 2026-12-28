# Installer NEXUS : guide pour l'IA qui s'en charge

> **Mise à jour particulière · Dot 1.30.0.** Le bouton « Mettre à jour » installe le code. **Si Dot est déjà configuré, ferme-le avant la mise à jour puis rouvre-le.** Les mails et les alertes du téléphone sont facultatifs et se règlent ensuite. Pour une première installation, la configuration de Dot reste nécessaire. Lis [SETUP-DOT.md](SETUP-DOT.md) avant toute activation. Le parcours classique reste disponible.
>
> **IA chargée de la mise à jour**, préviens la personne même si le code est déjà à jour. Propose le setup séparé. Attends son accord pour les téléchargements, le partage avec Google de tous les projets (même privés), T3 et le redémarrage. Distingue dans ton bilan code installé, fonctions configurées, permissions accordées et essais réussis. Une version à jour ne prouve aucun de ces accès.

Tu es l'IA (Codex, Claude Code ou Antigravity) d'une personne qui veut NEXUS sur son PC. Elle n'est peut-être pas technicienne : parle simplement, en français sauf si elle écrit dans une autre langue, une étape à la fois. Lance toutes les commandes depuis le dossier de NEXUS.

## Règles

1. **Demande avant** d'installer un programme ou de télécharger quoi que ce soit. Annonce la taille et attends un oui clair. Un oui vaut pour cette étape seulement.
2. **Jamais de mot de passe, de clé ni de jeton dans la conversation.** Pour une connexion, la personne lance elle-même la commande et se connecte dans son navigateur.
3. **Rien n'est ouvert vers l'extérieur** : pas de redirection de port, pas de règle de pare-feu, pas d'option `--lan` ou `--tailscale-serve` de T3. NEXUS et T3 n'écoutent que sur 127.0.0.1.
4. **Les demandes d'accord restent actives** dans T3 et dans Claude. Ne propose jamais le mode « accès complet » ni `--dangerously-skip-permissions`.
5. **T3 Code en version 0.1.16 pour une première installation**, par le script fourni. Jamais `t3 update`, `t3 up` ni `t3 service install`. Le passage à une autre version se fait seulement par `installation/basculer-t3.mjs`, avec son accord et après lecture de [MISE-A-JOUR-T3.md](MISE-A-JOUR-T3.md). Ne copie jamais toi-même un programme dans `t3\home\runtime\versions` : Dot l'utiliserait aussitôt.
6. **Ne modifie pas ses consignes personnelles** (`~/.claude/CLAUDE.md`, règles d'Antigravity) sans lui montrer le texte exact et recevoir son accord.
7. **Ne lis pas ses images** (`data/images`), même pour vérifier.
8. Une étape échoue : dis-le avec le message d'erreur. N'arrête aucun programme que tu n'as pas lancé (pas de `taskkill /IM node.exe`).
9. Ne dis « c'est installé » qu'après l'étape 3, et dis ce qui n'a pas pu être vérifié.

## Étape 1 : regarder ce qu'il y a

```
node installation/diagnostic.mjs
```

Le script ne change rien. S'il manque quelque chose :

- **Node.js** absent ou trop ancien : `winget install OpenJS.NodeJS.LTS` (environ 30 Mo). Il faut ensuite rouvrir le terminal.
- **Git** absent : `winget install Git.Git`.
- **Claude Code** ou **Antigravity** pour les demandes classiques. Avec **Codex seul**, la personne peut utiliser GPT dans Dot. NEXUS lance `claude.exe` et `agy.exe` directement. Un Claude Code installé par npm (`claude.cmd`) n'est pas reconnu : proposer l'installation native décrite sur la page officielle de Claude Code.
- La personne se connecte elle-même dans son terminal (`claude`, `agy login` ou `codex login`). Pour Dot, choisir la connexion ChatGPT. Le diagnostic détecte le programme Codex et ne vérifie ni le compte ni son quota. Aucun besoin de clé API.

## Étape 2 : l'Atelier T3 Code (facultatif, conseillé)

Explique : une discussion plus fluide, avec terminal et accords, environ 500 Mo, logiciel séparé sous licence MIT. Si elle dit oui :

```
node installation/installer-t3.mjs --oui
```

Tout va dans le dossier `t3\`. Le script vérifie que le lanceur reçu est bien celui attendu.
À sa première ouverture, T3 montre un écran en anglais (« You're set ») : il suffit de cliquer sur « Start ». « Find my projects » est inutile (NEXUS fournit les projets), et la case des statistiques d'usage peut être décochée.
Pour Gemini dans l'Atelier, une connexion Google est demandée dans T3 : c'est à la personne de la faire.

## Étape 3 : lancer et vérifier

La personne double-clique sur `Lancer-NEXUS.bat` et garde la fenêtre ouverte. La page s'ouvre sur http://127.0.0.1:4242. Si le port 4242 est pris par un autre programme : `powershell -File Lancer-NEXUS.ps1 -Port 4250`.

```
node installation/verifier.mjs
```

(ajouter `--port 4250` si le port a changé). Le premier démarrage de T3 peut prendre une minute.

## Étape 4 : selon ses envies

Demande-lui ce qui l'intéresse. Rien n'est obligatoire.

**Dot et GPT.** Dans **Mon assistant → Discussion générale**, « Fais le point » permet de vérifier le fonctionnement sans modèle. Les jauges indiquent les fenêtres de quota disponibles. Vérifier le mode avant toute question. En hybride, GPT utilise le compte ChatGPT connecté à Codex lorsque les droits et le quota le permettent. La personne peut choisir Confidentiel avec un moteur local configuré. Garder Observation et les droits initiaux, sauf demande explicite.

La voix, le moteur CPU, les extensions et les compagnons sont facultatifs. Lire [DOT.md](DOT.md) pour les prérequis, les licences et les commandes de contrôle. Vérifier le volume et obtenir l’accord de la personne avant chaque installation. Les sources iPhone n’incluent aucune signature. Le compagnon Windows se construit avec .NET 8 et nécessite le runtime Desktop correspondant.

**Ses projets.** Dans la page « Projets », elle ajoute un dossier. Elle peut choisir si les IA ont le droit de le modifier.

**La mémoire des projets.** NEXUS garde pour chaque projet un état, un journal et des consignes. Le projet NEXUS utilise par défaut le [guide court](GUIDE-IA.md). Les exemples de délégation et d’API restent dans la [référence technique](REFERENCE-IA.md). Pour les autres dossiers, propose la [règle facultative](installation/REGLE-MEMOIRE.md) à la personne. Vérifie les doublons et les consignes anciennes avant tout ajout. La règle 6 s’applique aussi à Codex.

**L'IA locale.** Il faut [Ollama](https://ollama.com). NEXUS propose tout seul les modèles installés. Pour en choisir un, pars de la mémoire de sa carte : le modèle doit être plus petit qu'elle d'au moins 2 Go. Regarde les tailles actuelles sur ollama.com/library au lieu de te fier à ta mémoire. Sans carte graphique, un petit modèle marche, lentement.

**Les images.** Il faut un ComfyUI déjà installé et qui marche seul (dépôt, version portable ou ComfyUI Desktop). S'il n'est pas là, renvoie vers comfy.org : l'installation dépend de la carte (NVIDIA, AMD, Intel). Ensuite :

```
node installation/brancher-images.mjs --comfy "C:\chemin\ComfyUI"
```

- Version portable : le sous-dossier `ComfyUI`, à côté de `python_embeded`.
- ComfyUI Desktop : le dossier choisi à l'installation (il contient `models`), avec `--port 8000`. NEXUS ne sait pas l'ouvrir lui-même : elle le garde ouvert.
- Peu de mémoire de carte : `--options "--lowvram"`.
- Le script liste les modèles complets trouvés. Pour une première recette : relancer avec `--recette-exemple <fichier>`.
- Ses propres recettes : `recettes/LISEZ-MOI.md`. Tu peux transformer pour elle un « Export (API) » de ComfyUI en y posant les trous, et le déposer dans `data\recettes`.
- Les modèles ont chacun leur licence : signale-la avant de les télécharger.

Recharge la page Images, puis fais-lui créer une image elle-même.

**Ouverture avec Windows**, sans fenêtre :

```
powershell -ExecutionPolicy Bypass -File installation\demarrage-auto.ps1
```

`-Retirer` l'enlève.

**Depuis son téléphone** : possible avec Tailscale (`tailscale serve`), réservé à son compte. L'Atelier T3 reste volontairement inaccessible de l'extérieur. Ne le mets en place que si elle le demande.

### Obsidian sur demande

Laisse les projets existants et les coffres personnels en place. L’intégration est facultative et le serveur ne requiert aucune dépendance supplémentaire. Pour la première liaison, laisse la personne choisir dans Projets un dossier local vide ou nouveau, hors des répertoires du logiciel et des projets. Explique que le mode Autonome s’applique aux fiches des IA dès cette liaison. Aucun compte, aucune extension ni inscription au démarrage ne sont nécessaires. Pour les détails et les sauvegardes, voir [Obsidian](OBSIDIAN.md).

## Mettre à jour

Avant l’opération, fais enregistrer les brouillons, terminer les appels Dot et les travaux en cours. Préserve les données, `t3/` et les éventuels coffres externes. Pour sauvegarder, inclus les dossiers masqués, les historiques et `data/.local/obsidian/` avec le coffre. Ne remplace jamais un dossier de données par celui d’une autre installation.


La page a un bouton « Mettre à jour » (bandeau en haut quand une version sort) : c'est le plus simple, propose-le d'abord. Il fait `git merge --ff-only` puis redémarre NEXUS, et revient seul à la version d'avant si la nouvelle ne démarre pas (journal : `data\logs\mise-a-jour.log`, suivi : `data\mise-a-jour.json`). Il refuse si une IA répond, si une image se crée ou si des fichiers suivis ont été modifiés. Dans ces cas-là, ou à sa demande, fais-le à la main :

1. Regarde `git status`. Des fichiers modifiés par la personne : montre-les et demande quoi en faire. Ne les écrase pas.
2. Elle ferme NEXUS (fenêtre de `Lancer-NEXUS.bat`).
3. `git pull --ff-only`, puis lis `CHANGEMENTS.md` et résume-lui ce qui change pour elle.
4. T3 garde sa version. Pour en changer, avec son accord et NEXUS fermé : `node installation/basculer-t3.mjs`, qui commence par un état des lieux sans rien modifier. Ne relance pas l'étape 2 pour cela.
5. Elle rouvre NEXUS, puis `node installation/verifier.mjs`.

## Dépannage

- **La page ne s'ouvre pas** : lire la fenêtre de `Lancer-NEXUS.bat`. Démarrage automatique : `data\logs`.
- **Une IA est « absente »** : vérifier que `claude --version` ou `agy --version` répond dans un terminal neuf, redémarrer NEXUS.
- **L'Atelier ne s'ouvre pas** : attendre une minute, puis « Relancer » dans la page ; journal dans `data\logs`.
- **Images, « mémoire insuffisante »** : réduire le format, ajouter `--lowvram`, fermer les jeux.
- **Désinstaller** : `demarrage-auto.ps1 -Retirer`, fermer NEXUS, supprimer le dossier. Ses données sont dans `data\` : préviens-la avant.
