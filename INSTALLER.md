# Installer NEXUS sur Mac

> **Mise à jour particulière · Dot 1.25.2-mac.alpha.1.** Le bouton « Mettre à jour » ou le remplacement de l’application installe le code. **Pour valider les réponses T3 par raccourci, relance le setup Dot hors appel avec tes options et les droits souhaités, puis recharge l’extension Edge Dot 1.3.0 et NEXUS.** Si tu utilises une copie, mets aussi son dossier à jour. Pour une première installation, la configuration de Dot reste nécessaire. Lis [SETUP-DOT.md](SETUP-DOT.md) avant toute activation. Le parcours classique reste disponible.
>
> **IA chargée de la mise à jour**, préviens la personne même si le code est déjà à jour. Propose le setup séparé. Attends son accord pour les téléchargements, le partage avec Google de tous les projets (même privés), T3 et le redémarrage. Distingue dans ton bilan code installé, fonctions configurées, permissions accordées et essais réussis. Une version à jour ne prouve aucun de ces accès.

Cette préversion cible macOS 14 ou plus récent sur Apple Silicon. Les deux modes d’installation ont chacun leurs données. Choisis-en un seul pour éviter de les confondre.

## Si une IA t’aide

Elle doit annoncer la provenance et le volume de chaque téléchargement, demander ton accord et attendre ta réponse. Ne donne jamais de mot de passe, clé ou jeton dans le chat. Connecte-toi toi-même dans les applications. Conserve les demandes d’accord de Claude et de T3, sans accès complet. Ne modifie aucune consigne personnelle sans accord sur le texte exact. Ne consulte jamais les images privées ni le dossier privé de T3. N’arrête aucun processus que tu n’as pas lancé. N’ouvre aucun port à l’extérieur. Signale les erreurs et les essais omis.

## Avec l’application

1. Vérifie l’empreinte de l’image disque et sa provenance. Depuis le dossier qui contient le DMG et SHA256SUMS, lance `shasum -a 256 -c SHA256SUMS`. En cas de différence, arrête-toi.
2. Ouvre l’image disque et glisse **NEXUS** dans **Applications**. Éjecte l’image puis ouvre l’application. La signature de développement est locale, sans certificat Developer ID ni notarisation. Si macOS bloque le lancement, ne désactive pas ses protections. Consulte les [conseils de sécurité Apple](https://support.apple.com/fr-fr/102445). Utilise les sources si nécessaire.
3. Le menu **NEXUS** apparaît en haut de l’écran. La page s’ouvre dans le navigateur. Le menu permet de rouvrir la page, d’afficher les journaux ou les données et de demander l’ouverture à la connexion. Cette dernière option dépend de l’autorisation du système.
4. Vérifie que le menu Projets s’ouvre et que tu peux enregistrer et relire une note. Pour arrêter le serveur, termine les demandes en cours puis choisis **Quitter NEXUS**. T3 reste indépendant.

Node.js est fourni dans l’application. Les données se trouvent dans `~/Library/Application Support/NEXUS Mac/data`. Pour mettre à jour, sauvegarde tes données à l’arrêt et remplace uniquement l’application. Conserve la précédente pour un retour arrière. Ne déplace pas de fichiers dans le paquet signé.

## Avec Git et Node.js

Utilise un dossier neuf. Git et Node.js 22.16 ou plus récent sont requis. Avec un Mac Apple Silicon, vérifie que `node -p process.arch` renvoie `arm64`.

```bash
git clone --branch macos --single-branch https://github.com/hudaniere-hue/nexus.git nexus-mac
cd nexus-mac
node installation/diagnostic.mjs
./Lancer-NEXUS.command
```

Tu peux ensuite double-cliquer sur le lanceur dans le Finder. Il garde le serveur au premier plan dans Terminal. Pour le fermer, termine les travaux puis presse Ctrl+C dans cette fenêtre. Si le port est occupé, utilise `./Lancer-NEXUS.command --port 4250`. Laisse la première fenêtre ouverte et vérifie depuis un second terminal dans le même dossier avec `node installation/verifier.mjs`, en ajoutant `--port 4250` si nécessaire.

Les données sont dans `data/`. Le bouton de mise à jour ne suit que la branche locale `macos` reliée à `origin/macos`. Il vérifie les travaux en cours et les fichiers modifiés et permet de revenir à la version précédente. N’utilise jamais un changement de branche sur une installation Windows pour installer l’édition Mac.

## Passer de l’alpha 1 à la 1.24

Enregistre les brouillons, termine les appels et les tâches, puis quitte NEXUS. Sauvegarde le dossier de données de ton installation et les coffres entiers, dossiers cachés compris. Garde une copie de l’application précédente. Avec le DMG, remplace uniquement l’application. Avec Git, relance NEXUS et utilise le bouton lorsque la version est proposée sur le canal macos. Ne bascule pas ton clone sur la branche de validation. Contrôle les projets, le journal et les réglages de Dot. Aucun téléchargement de modèle ni réinstallation de T3 ne sont nécessaires.

Pour revenir en arrière, sauvegarde d’abord tes derniers ajouts puis rétablis seulement le code précédent par le même canal. Les notes restent lisibles dans Obsidian. En cas de problème limité aux notes, déconnecte le projet dans ses réglages Obsidian.

## Activer ses outils

- **IA** · Ouvre ton terminal et vérifie les programmes installés avec `claude --version`, `agy --version` ou `codex --version`. Le diagnostic vérifie leur présence. Seule une demande volontaire vérifie le compte et ses droits. Les outils installés dans un chemin propre à ton terminal peuvent demander de lancer NEXUS depuis ce terminal.
- **T3 Code 0.1.16** · Facultatif, environ 168 Mo à télécharger, 500 Mo à prévoir sur le disque. Choisis « Installer l’Atelier T3 » dans le menu Mac ou, depuis les sources, `node installation/installer-t3.mjs --oui` après accord. L’archive officielle est vérifiée avant extraction. Rouvre NEXUS. Accepte le démarrage de T3 et connecte tes propres comptes. N’utilise ni mise à jour indépendante de T3 ni mode réseau. Les services restent sur 127.0.0.1.
- **Nouvelles notes Obsidian** · Dans un projet local autorisé en écriture, ouvre **Relier à Obsidian**. Utilise le sélecteur Finder ou saisis un chemin pour un nouveau dossier vide hors des projets et de NEXUS. Aucun coffre n’est importé. La liaison démarre en Autonome. Vérifie le mode dans **Mémoire**. L’application et son extension sont facultatives. Le DMG contient le module dans `Obsidian facultatif/extensions/nexus-atelier`. Voir [le guide](OBSIDIAN.md).
- **Consulter un ancien coffre** · Dans Projets, clique sur « Ajouter un dossier », puis « Choisir un dossier… ». Sélectionne une copie du coffre et choisis la lecture seule. Tu peux aussi copier son chemin dans le Finder avec ⌥⌘C. Les fichiers Markdown sont lisibles. Les dossiers de configuration et la corbeille du coffre sont exclus des aperçus et sauvegardes de NEXUS. Les extensions Obsidian, les liens internes et la synchronisation restent gérés par Obsidian. Les sauvegardes NEXUS sont partielles. Garde une sauvegarde indépendante du coffre.
- **Ollama** · Lance ton installation locale et choisis un de tes modèles. La mémoire unifiée est partagée avec macOS. Quand plusieurs modèles sont présents, le choix automatique privilégie ceux dont les fichiers tiennent dans 60 % de la mémoire unifiée. C’est une estimation. Vérifie la pression mémoire dans Moniteur d’activité avant un calcul lourd.
- **ComfyUI** · Commence avec un ComfyUI qui fonctionne déjà. Depuis les sources, lance `node installation/brancher-images.mjs --comfy "/chemin/ComfyUI"`, éventuellement avec `--python "/chemin/venv/bin/python"` et `--port 8000`. Vérifie ensuite tes recettes. Les performances GPU et l’entraînement de modèles restent à valider sur matériel réel.
- **Drive** · Dans le menu, choisis explicitement le dossier NEXUS du bon compte Google Drive. Avec les sources, définis `NEXUS_GDRIVE_ROOT` avec son chemin absolu avant le lancement. NEXUS ne choisit pas entre tes comptes.
- **Dot** · Commence par le texte. Les voix, la reconnaissance locale et le micro sont facultatifs. Voir [le guide de Dot](DOT.md). Le paquet CPU Windows n’est pas compatible avec macOS.
- **Notifications** · Autorise-les depuis NEXUS dans ton navigateur, puis vérifie aussi les réglages de notifications de macOS. L’accès depuis un autre appareil reste un choix séparé. Ne partage jamais le terminal de l’Atelier.

## Dépannage

Si la page ne s’ouvre pas, consulte le journal du menu NEXUS et vérifie si un autre programme utilise le port 4242. Si ce port est pris, quitte NEXUS puis lance `open /Applications/NEXUS.app --args --port 4250` depuis Terminal. Ne lance jamais deux serveurs sur le même dossier de données. Pour accéder à un dossier protégé, autorise uniquement les fichiers nécessaires. Si un assistant manque dans l’application, vérifie son chemin et rouvre NEXUS. Les réglages de confidentialité des dossiers se font dans Réglages Système. N’accorde pas un accès complet au disque pour contourner une erreur.

Pour désinstaller, désactive l’ouverture à la connexion, termine les tâches puis quitte NEXUS. Retire l’application ou la copie des sources après sauvegarde. Conserve tes données et celles de T3 sauf demande explicite de suppression.
