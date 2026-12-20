# Validation de NEXUS Mac

La branche `macos` part du tag public `v1.23.1`. Toutes les modifications et archives Mac restent sur ce canal. Le numéro de version contient `-mac.` pour que le lanceur reconnaisse une instance existante. Ne jamais republier cette édition comme mise à jour de la branche Windows.

## Contrôles sur machine éphémère

Le workflow [NEXUS Mac](../.github/workflows/macos.yml) accepte la branche Mac et la candidate isolée `validation/mac-1.25.0-alpha.1`. Il utilise un Mac Apple Silicon, en lecture seule sur le dépôt, sans secrets de publication.

- Compiler le menu Swift, intégrer Node arm64 avec sa licence, contrôler la signature locale et créer le DMG avec les fichiers suivis autorisés.
- Monter le DMG en lecture seule, lancer son serveur sans Node du système, vérifier le dossier de données externe, la page Projets sur Chrome et le formulaire et le raccourci ⌘K avec WebKit. Copier l’application, ouvrir son exécutable Swift sur un port distinct et vérifier le serveur enfant, le stockage et la signature après lancement.
- Compiler le sélecteur de dossier, refuser une demande sans origine locale et vérifier le presse-papiers uniquement sur le Mac éphémère. Le contrôle remplace son contenu.
- Créer un coffre fictif, contrôler le refus d’une origine tierce, la deuxième ouverture et la reprise de l’état et du journal après redémarrage. Installer la version figée de T3 dans les données temporaires et vérifier son relais.
- Tester les dépendances facultatives de Dot sans utiliser de compte ni télécharger les poids des modèles. Exécuter tous les tests en série.
- Conserver le DMG et son SHA-256 seulement si les contrôles aboutissent.

Pour reproduire une compilation sur Mac, utiliser un clone propre avec Xcode, Node arm64 officiel et sa licence dans le dossier parent de bin. Exécuter `bash installation/mac/construire.sh`. Le script utilise le dernier commit pour le contenu de l’application. La sortie se trouve dans `dist/`.

## Recette avec un volontaire

- [ ] Noter la puce et la version de macOS. Vérifier la somme de contrôle du téléchargement et consigner le comportement de Gatekeeper sans désactiver les protections.
- [ ] Placer NEXUS dans Applications. Vérifier le menu, la fermeture, la réouverture et l’option d’ouverture à la connexion.
- [ ] Sur Safari puis Chrome, ouvrir un projet fictif en lecture seule. Tester les accents, les espaces, le Finder, ⌘K et l’aperçu d’une note Markdown.
- [ ] Relier un projet d’essai autorisé à un nouveau dossier vide via Finder. Ouvrir le guide, créer deux notes liées et afficher la carte. Vérifier la coédition et les conflits avec Obsidian en mode restreint. Tester séparément le module facultatif et la déconnexion.
- [ ] Vérifier F10, un rapport conservé en note et la protection du brouillon T3 sans envoi. Tester le refus sur un autre projet.
- [ ] Tester le collage de deux images de démonstration et la réception des notifications avec autorisation. Ne pas envoyer de documents privés.
- [ ] Avec un compte volontaire, tester une demande, un refus d’écriture, une autorisation, la reprise d’un fil et les quotas. Ne jamais joindre les identifiants aux retours.
- [ ] Selon les options installées, tester la voix de Dot avec un micro, la transcription, Ollama puis une recette ComfyUI. Surveiller la pression mémoire.
- [ ] Dans Dot → Raccourcis, vérifier Contrôle + Souris 4 et Contrôle + Souris 5 avec une souris à boutons latéraux, puis les touches clavier. Contrôler que le clic seul et le maintien ne répètent aucune commande, que le jeu conserve le focus et que les choix sont conservés à la réouverture.
- [ ] Sauvegarder les données, tester le remplacement de l’application et le retour à l’ancienne copie. Pour Git, vérifier la mise à jour sur macos uniquement.

Pour signaler une difficulté, indiquer la version NEXUS, la puce, macOS, le navigateur, les étapes et le message exact après avoir retiré noms, chemins, messages, captures privées et jetons.
