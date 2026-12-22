# NEXUS 1.26.0-mac.alpha.1 · Activer Dot après la mise à jour

**Mise à jour particulière.** Le bouton « Mettre à jour » ou le remplacement de l’application installe le code. Pour profiter du nouveau Dot, il reste à préparer un coffre, le profil Antigravity et les droits voulus. Les raccourcis demandent aussi une extension Edge. Tu peux conserver l’assistant classique et faire cette configuration plus tard.

## À donner à ton IA

> Lis INSTALLER.md et SETUP-DOT.md dans cette copie de NEXUS. Identifie mon système, ma version, mon dossier de données et les fonctions que je veux. Présente les téléchargements, leurs sources, leur taille et les données qui deviendraient accessibles. Attends mon accord pour chaque installation, partage et redémarrage. Laisse-moi gérer les connexions et le micro. Termine par un bilan séparé pour le code, le coffre, le Hub, la voix, les raccourcis, T3 et chaque connecteur. Indique pour chacun « non demandé », « à configurer », « configuré, à tester », « vérifié » ou « bloqué », avec la preuve et l’étape restante.

IA chargée du setup, annonce cette étape même si la mise à jour est déjà terminée. Ne déduis aucun accord de la mise à jour. Ne lance jamais un appel ou un envoi de test de ta propre initiative. Ne colle pas de secrets, de journaux privés ou de liens de session dans le bilan.

## 1. Choisir les fonctions et protéger ses données

- Termine les travaux et les appels, enregistre les brouillons, sauvegarde les données NEXUS et le coffre complet, dossiers cachés compris. Garde la même copie et le même dossier de données lors d’une mise à jour. Évite de mélanger deux installations.
- Le Hub s’utilise sur la machine hôte à `http://127.0.0.1:4242`. Utilise un seul onglet et un port local libre. Le téléphone passe par Tailscale, voir l’étape 9.
- **Avant d’accepter le Hub**, décide si tu autorises Google à recevoir à la demande les noms, états et trois dernières entrées du journal de tous tes projets, y compris privés. Les préférences sont fournies à Dot et les souvenirs recherchés peuvent entrer dans son contexte. Si un projet doit rester exclu, garde le Hub désactivé sur cette installation. Relier une note de projet à Obsidian est un choix indépendant.
- Les outils de projet lisent les états et journaux. Ne donne jamais accès aux images locales non partagées, à leurs aperçus ou dossiers. Les règles du profil bloquent le chemin configuré. Les commandes et connecteurs restent soumis aux droits de ton système et d’Antigravity. Garde les confirmations actives. Une commande libre ou une autre copie de fichier peut dépasser ces protections.
- Chaque option est indépendante du bouton de mise à jour. Pour parler et écrire avec le Hub, tu peux laisser T3, les raccourcis et les connecteurs désactivés.

## 2. Préparer Obsidian

Crée un dossier local vide hors du code, des projets et des données NEXUS, ou reprends le coffre déjà relié à cette même installation. Remplace le chemin d’exemple dans les commandes. Évite les liens symboliques. Le format Markdown fonctionne sans l’application Obsidian.

Pour les notes de projet, ouvre Projets → Relier à Obsidian, choisis le coffre et confirme chaque projet souhaité. Dans l’Atelier, F10 → Notes ouvre les fiches. Le guide OBSIDIAN.md détaille les droits, la sauvegarde et le module facultatif NEXUS · Atelier. Pour celui-ci uniquement, copie `extensions/nexus-atelier` dans `.obsidian/plugins/` du coffre puis active-le dans Obsidian si tu lui fais confiance.

Dot crée son propre dossier `Dot personnel` dans le coffre, avec Accueil de Dot, Guide de Dot, préférences et six fiches thématiques. Il refuse un dossier homonyme qu’il ne reconnaît pas. N’écrase rien et choisis alors un autre coffre. Pour le bouton Mémoire, ouvre le dossier comme coffre dans l’application Obsidian.

## 3. Préparer le poste Mac Apple Silicon

Préversion pour macOS 14 ou plus récent, Apple Silicon. Les tests natifs du Hub et des touches restent nécessaires sur ton Mac.

**Application installée dans Applications**. Les modules sont inclus. Ne lance pas npm dans l’application. Ouvre Terminal et exécute ces deux lignes pour utiliser le Node fourni dans toutes les commandes suivantes de cette session.

~~~
cd /Applications/NEXUS.app/Contents/Resources/nexus
export PATH="/Applications/NEXUS.app/Contents/MacOS:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
~~~

Les données de l’application se trouvent dans `~/Library/Application Support/NEXUS Mac/data`. Place agy dans le PATH du lanceur, par exemple dans ~/.local/bin.

**Sources uniquement**. Depuis les sources, ouvre un terminal à la racine de NEXUS. Utilise Node.js 24.11 ou plus récent avec npm pour le Hub. Les cinq paquets du registre npm sont figés par dot-hub/package-lock.json. Prévois environ 70 Mo sur disque hors cache. Réinstalle-les si ce verrou ou ton architecture change.

~~~
node --version
npm ci --prefix dot-hub --ignore-scripts --omit=dev --no-audit --no-fund
~~~

Installe la CLI officielle Antigravity pour ton compte si nécessaire et vérifie `agy --version`. Le Hub de cette livraison accepte les versions **1.6.x**. S’il manque ou si la branche diffère, garde le parcours classique en attendant une version compatible. Ne rétrograde pas automatiquement une installation partagée. Le Hub utilise le compte et les quotas Google. La voix et les échanges du Hub peuvent être transmis à Google. Le contrôle refuse notamment les clés API, les crédits supplémentaires et les scripts externes dans les réglages CLI vérifiés. Ne modifie pas un profil partagé pour contourner ce refus. L’application graphique seule ne suffit pas.

Pour T3, installe d’abord l’Atelier 0.1.16 selon INSTALLER.md et vérifie son ouverture dans NEXUS. Dans l’application, utilise le menu Installer l’Atelier T3. Depuis les sources seulement, utilise `node installation/installer-t3.mjs --oui` après accord. Ne lance pas de mise à jour indépendante de T3.

## 4. Activer uniquement les droits souhaités

La commande minimale suivante vaut accord pour le partage de tous les projets décrit à l’étape 1. Exécute-la seulement après cet accord, dans un terminal ouvert à la racine indiquée. Respecte la variable NEXUS_DATA_DIR du lanceur si elle est personnalisée.

~~~
node installation/dot-hub.mjs --coffre "$HOME/Documents/Coffre NEXUS" --partager-projets --oui
~~~

Ajoute à la fin de cette même ligne les options choisies. Relancer la commande remplace les options précédentes. Pour une configuration complète, ajoute `--raccourcis --t3 --reponses` après validation de chaque droit.

- `--raccourcis` prépare les trois touches de la voix et la validation facultative des réponses T3. Depuis les sources, le compilateur clang des outils de développement Apple est nécessaire. Le DMG prévoit le programme compilé. L’extension de l’étape 6 reste nécessaire.
- `--t3` permet de consulter et afficher les fils, de suivre les agents et d’en faire le bilan. Les titres, messages récents et questions lus par Dot peuvent être transmis à Google.
- `--reponses` exige aussi `--t3`. Dot peut transmettre à un agent un brouillon relu et confirmé. Cette action peut déclencher son travail. Elle ne sert jamais à accepter une permission.

## 5. Connecter Antigravity

Ferme le volet avec Fermer Dot avant d’ouvrir son profil dans un terminal interactif. Les deux commandes suivantes ouvrent d’abord le profil dédié puis contrôlent le poste après la sortie de la CLI.

~~~
node installation/dot-hub.mjs --connexion
node installation/dot-hub.mjs --verifier
~~~

Effectue toi-même la connexion, le choix du thème et l’acceptation éventuelle des conditions, puis quitte la CLI. Les réglages du profil sont conservés dans `.local/dot-hub` sous les données NEXUS. Ne copie aucun profil personnel dans Git. Le diagnostic local vérifie les prérequis, le profil, le guide et les programmes demandés. Il ne valide ni le compte en ligne, ni les permissions du navigateur.

Redémarre NEXUS une fois le poste libre et l’accord obtenu. Ouvre Dot → Antigravity dans le navigateur habituel. Choisis **This Computer → No Project**. Si Remote revient, rétablis ce choix avant chaque appel. Choisis ton modèle et envoie un texte anodin si tu souhaites utiliser du quota. Réduis le volet, change de projet et retrouve la conversation.

## 6. Configurer la voix et Edge

Pour la voix à l’écran, vérifie le micro dans le système et dans Edge. Vide le champ de saisie, clique toi-même sur Start Voice mode et accorde seulement les permissions locales nécessaires au micro, à l’audio et au réseau local si demandées. Raccroche et contrôle le voyant du micro.

Pour les touches en arrière-plan, garde NEXUS et le Hub ouverts. L’extension se charge une fois dans le profil Edge où NEXUS est ouvert.

1. Avec le DMG, copie Dot facultatif/dot-voix dans un dossier permanent avant d’éjecter le disque. Depuis les sources, utilise `extensions/dot-voix`. Le dossier doit contenir directement manifest.json et voice.js.
2. Ouvre `edge://extensions`, active Mode développeur, puis Charger l’extension décompressée. Sélectionne le dossier dot-voix et vérifie que Dot · Voix dans NEXUS est activée. Si une politique bloque les extensions, utilise les commandes à l’écran.
3. Hors appel, recharge NEXUS, rouvre le Hub et lis le statut des touches. Après mise à jour des fichiers, recharge aussi l’extension dans Edge. Ne déplace pas son dossier.
4. Dans Dot → Raccourcis, choisis une combinaison et une touche pour chaque action, puis Enregistrer. Le changement est immédiat et mémorisé sur ce poste. Utilise trois combinaisons différentes pour la voix et, si tu le souhaites, une quatrième pour valider un envoi T3. Si une touche est occupée, Dot reprend les réglages précédents. Par défaut rétablit les choix d’origine après enregistrement. Demande à Dot de te rappeler tes raccourcis actuels. Souris 4 et Souris 5 sont les boutons latéraux, généralement Précédent et Suivant. PgUp et PgDn sont les touches du clavier. Maintiens le modificateur avant le clic. Le jeu peut aussi recevoir le clic. Choisis des boutons libres et vérifie que le logiciel de la souris ne les remplace pas par des touches. Avec les réglages d’origine, appuie sur Contrôle + Option + Espace pour appeler, Contrôle + Option + M pour couper ou rétablir le micro et Contrôle + Option + Fin pour raccrocher. Teste hors jeu puis en arrière-plan. En cas de conflit, garde les boutons du Hub. Sur certains claviers, Fin correspond à Fn + flèche droite. Vérifie les conflits avec VoiceOver.

## 7. Activer ses sources

Dans le profil Antigravity de Dot, choisis et autorise séparément les outils de recherche web et les connecteurs disponibles pour Drive, Agenda ou les autres services voulus. Vérifie le bon compte, les droits de lecture et les quotas. Une connexion Google ou un connecteur installé ailleurs ne garantit pas cet accès. Ferme puis rouvre Dot après avoir ajouté les plugins.

Pour les mails, utilise l’étape 8. Le client Google du connecteur `gmail` d’Antigravity refusait toute connexion lors de nos essais du 22 décembre 2026 (erreur 403 restricted_client). Si une commande comme `gdrive --help` est refusée, contrôle le plugin, sa politique et ses droits dans ce profil. Les règles ajoutent certaines lectures reconnues pour Gmail et Drive lorsque leurs plugins sont détectés. N’accorde pas un accès général pour corriger un refus.

## 8. Relier ses mails, sur option

Dot peut chercher et lire tes mails Gmail, puis répondre ou écrire après ton accord. L’accès passe par un script privé, installé par toi dans ton compte Google. Une IA peut t’accompagner, mais ne doit ni voir la clé ni te la demander dans une discussion.

**Avant d’accepter.** Le contenu des mails consultés par Dot est transmis à Google Gemini, comme le reste de la conversation. Google accorde au script un accès Gmail complet : les limites ci-dessous viennent de son code, que tu peux lire. Toute personne qui aurait à la fois l’adresse et la clé pourrait lire tes mails.

- Rien ne part sans « Oui, envoie » écrit seul, après relecture du destinataire et du texte. Le contrôle se fait hors du modèle. Un brouillon sert une fois, pendant trois minutes, dans la même conversation.
- Dot écrit à une personne qui t’a déjà écrit, à qui tu as déjà écrit, ou dont tu tapes toi-même l’adresse.
- 10 envois par jour, dont 3 à de nouvelles adresses. Un seul destinataire, en texte simple. Le script n’a aucune commande pour supprimer, transférer, mettre en copie ou joindre un fichier.
- Un mail peut contenir une fausse consigne. Dot doit la signaler et ne pas la suivre. Dans la demi-heure qui suit une lecture, il refuse aussi de surveiller une nouvelle page Web.

1. Ouvre Dot facultatif/mail-script.gs sur l’image disque, ou `dot-hub/integration/nexus/mail-script.gs` dans un éditeur de texte et copie tout.
2. Sur [script.google.com](https://script.google.com/home/projects/create), crée un projet, remplace son contenu par ce texte et enregistre.
3. Choisis la fonction **cle** puis **Exécuter**. Google demande ton autorisation et signale une application non validée : c’est ton propre script. La clé s’affiche en bas.
4. Choisis **Déployer → Nouveau déploiement → Application Web**. Exécuter en tant que : **Moi**. Accès : **Tout le monde**, car le Mac se connecte sans compte. Sans la clé, le script refuse toute demande. Copie l’adresse qui finit par `/exec`.
5. Dot fermé, lance toi-même la commande suivante dans un terminal et colle l’adresse puis la clé. Elles sont vérifiées, puis gardées dans le trousseau de ta session.

~~~
node installation/dot-hub.mjs --mails
~~~

Pour couper l’accès, exécute **couper** dans le script ou supprime le projet Google, puis lance `node installation/dot-hub.mjs --couper-mails`.

## 9. Utiliser le téléphone, sur option

NEXUS doit déjà être accessible depuis ton téléphone par Tailscale, selon INSTALLER.md. Dans l’onglet Dot du téléphone, ouvre **Bilan et alertes de Dot**. La page montre les projets, les agents et les titres des fils, règle ta présence et permet d’écrire à Dot. Elle ne permet pas d’appel vocal. Le Mac doit rester allumé et connecté.

Pour les alertes, installe le module facultatif avec `node outils/dot-extensions/installer.mjs --installer --data-dir "$HOME/Library/Application Support/NEXUS Mac/data"`, puis redémarre NEXUS. La commande npm est nécessaire, même avec l’application. Depuis les sources, retire l’option --data-dir. Sur iPhone, choisis dans Safari **Partager → Sur l’écran d’accueil**, ouvre Dot avec sa nouvelle icône puis touche **Activer les alertes**. Le message transmis par Apple, Google ou Mozilla ne contient qu’une catégorie et un nombre.

## 10. Vérifier avant de dire que tout fonctionne

- Demande « Rappelle-moi tes raccourcis » puis « Préfère des réponses courtes ». Vérifie Préférences de dialogue dans le coffre et la préférence à la prochaine ouverture.
- Sur un projet de test, vérifie le résumé et la navigation. Dans T3, demande « Montre-moi ce fil ». Contrôle le titre du fil affiché. Pour l’envoi, Dot doit relire le texte et préciser le destinataire. Utilise la touche dédiée après relecture ou écris « Oui, envoie » dans le même fil sous deux minutes. Sans confirmation vérifiable, aucun envoi par cet outil.
- Dis « Rappelle-moi dans deux minutes de vérifier ce rappel », ferme Dot et contrôle la notification. Dis ensuite « Je pars » puis « Je suis rentré ». Vérifie et annule les suivis d’essai dans **Bilan et suivis**.
- Si les mails sont reliés, demande « J’ai des nouveaux mails ? ». Pour essayer un envoi, écris à ta propre adresse. Une IA ne doit pas l’envoyer de sa propre initiative.
- Pour chaque source autorisée, demande une lecture non sensible dont tu connais la réponse. Vérifie la source et la date. Note séparément les commandes refusées, les fonctions non demandées et les essais à faire sur matériel réel.
- Si le Hub ne s’ouvre pas, vérifie le port, les autres onglets, les modules, la version CLI, la connexion et les permissions. Consulte aussi le guide dot-hub/GUIDE-DOT.md. Une ancienne fenêtre ou un appel actif peut empêcher une deuxième ouverture.

## Revenir à l’assistant classique

Hors appel, exécute la commande suivante puis redémarre NEXUS avec accord. Le profil et le coffre restent sur disque. Désactive l’extension Edge et révoque séparément les autorisations Google si tu n’en as plus besoin. Le retour à une version précédente du code n’annule pas les droits externes.

~~~
node installation/dot-hub.mjs --desactiver
~~~

## Style vocal facultatif

Après le setup des raccourcis, recharge l’extension **Dot · Voix dans NEXUS 1.3.0** dans Edge puis NEXUS, hors appel. Si tu as installé une copie de l’extension, mets aussi son dossier à jour depuis **extensions/dot-voix**. Dans **Dot → Style vocal**, vérifie l’aperçu puis coche l’envoi automatique si tu le souhaites. Ce choix est désactivé par défaut et propre à ce navigateur. Une IA ne doit pas l’activer sans ton accord.

Avec cette option, sur **This Computer → No Project**, le premier appel par bouton ou raccourci dans un fil vide envoie à Google un message visible qui consomme du quota. Il reprend uniquement les six préférences de dialogue. Dot attend la réponse avant de lancer la voix. Le respect du style dès la première phrase dépend d’Antigravity. Les changements via dot_regler_style sont repris au prochain fil neuf. Un fil existant ne reçoit aucun envoi automatique. Tu peux y copier le rappel manuellement.

Un brouillon ou une pièce jointe bloque la préparation. Raccrocher pendant l’attente annule le démarrage sans retirer le message déjà envoyé. Si la réponse tarde ou si le Hub a changé, vérifie le fil avant de réessayer.

**Valider l’envoi T3 par raccourci**

Dans le setup Dot, active les raccourcis et les réponses T3 avec ton accord. Si tu avais déjà installé les touches, actualise le programme natif en relançant la configuration des raccourcis avec les mêmes options, hors appel. Recharge l’extension Edge Dot 1.3.0 puis NEXUS. Dans **Dot → Raccourcis → Valider l’envoi T3**, choisis une combinaison dédiée puis **Enregistrer**. Cette quatrième commande est désactivée par défaut. Choisir **Désactivé** la retire. Les boutons latéraux peuvent aussi déclencher une action dans un jeu.

Après la relecture du destinataire et du message exact, appuie une fois dans les deux minutes. Le même fil Dot doit rester ouvert, même réduit. L’appui envoie directement le brouillon et NEXUS affiche le fil T3. Ne confirme pas une seconde fois. Une demande de permission se traite toujours dans T3. Le texte « Oui, envoie » seul dans un nouveau tour reste possible. Si le raccourci est occupé, vérifie le fil avant de réessayer. Aucun moteur de transcription requis.
