# Dot dans NEXUS · V5

> **Mise à jour particulière · Dot 1.25.2-mac.alpha.1.** Le bouton « Mettre à jour » ou le remplacement de l’application installe le code. **Pour valider les réponses T3 par raccourci, relance le setup Dot hors appel avec tes options et les droits souhaités, puis recharge l’extension Edge Dot 1.3.0 et NEXUS.** Si tu utilises une copie, mets aussi son dossier à jour. Pour une première installation, la configuration de Dot reste nécessaire. Lis [SETUP-DOT.md](SETUP-DOT.md) avant toute activation. Le parcours classique reste disponible.
>
> Ouvre **Configurer Dot · 1.25** dans NEXUS pour les étapes, le texte à donner à ton IA et le [guide de Dot](dot-hub/GUIDE-DOT.md). Les notes de projet, le profil Antigravity, les connecteurs et l’extension Edge se règlent séparément. Avec le Hub, le texte, la voix et les éléments de contexte utilisés peuvent être transmis à Google. Les règles de voix locale de Dot classique ne couvrent pas les appels Antigravity. La suite de ce fichier décrit Dot classique.

Dot est l’assistant de **Mon assistant**. L’orbe dans la barre principale et celle de l’Atelier T3 ouvrent un panneau rapide. Ouvrir ou fermer ce panneau conserve la discussion. La pause générale arrête la réponse en cours, coupe la voix et suspend le traitement des missions de Dot. Les travaux déjà confiés à un fil T3 restent sous le contrôle de T3.

## Avant de commencer

Le mode hybride utilise GPT via le compte ChatGPT de Codex quand les permissions et les quotas le permettent. Les moteurs locaux et les voix sont facultatifs et doivent être installés séparément. Pour les préparer, voir [Installation et vérification techniques](#installation-et-vérification-techniques). Sans voix, la discussion écrite reste disponible.

## Premier essai

1. Ouvrir **Mon assistant** dans NEXUS. Commencer en **Discussion générale** ou sélectionner un projet.
2. Demander « Fais le point sur mes projets », puis « Précise » ou « Le suivant ». Ouvrir **Projets → À traiter** pour voir les demandes et les échecs. Ces bilans fonctionnent directement sur le PC sans appeler de modèle.
3. Choisir le moteur sous le message. L’étoile change de modèle ou d’effort pour la prochaine question, même si elle est dictée. Les commandes locales ne consomment pas cette option.
4. Si les voix sont installées, cliquer sur **Appeler** puis autoriser le microphone. Dire « Bonjour, comment tu t’appelles ? ». L’appel reste en cours quand on change de page dans NEXUS. Le téléphone rouge raccroche.
5. Dire « Je vais au travail », « Je suis rentré » ou « Je vais jouer ». Dot confirme le profil et son heure de fin. Les créneaux récurrents se définissent dans **Réglages → Profils**. Le bouton **Économie** sur le PC change le mode du moteur.
6. Dans **Mémoire → Résumés**, rechercher un mot d’une ancienne décision. **Lire l’échange** donne le contexte. **Retenir** permet de corriger l’extrait et de l’enregistrer comme souvenir.
7. Pour un point régulier, depuis la discussion générale, ouvrir **Missions → Revue de plusieurs projets**. Choisir les projets, une fréquence et une heure. Le bilan reste sur le PC.

## Faire le point sans consommer de quota

Le bilan rapproche les fils NEXUS, les travaux en file et les sessions T3 actives ou récentes. Dans **Projets**, ouvrir un fil sur le PC pour vérifier le dernier échange avant d’agir. **Actualiser** relit les états. Un tour terminé n’atteste ni la réussite de la mission ni la qualité du résultat. Les alertes distinguent une demande d’accord, une question et un échec.

| Essai | Ce que Dot cherche |
| --- | --- |
| « Quel est l’état de mes projets ? », « Comment avancent mes projets ? » | Bilan général. Une courte salutation avant la question est possible. |
| « Et sur NEXUS ? », « Où on en est sur le projet NEXUS ? » | Le projet nommé. La première formulation nécessite un bilan récent. |
| « As-tu accès à mes projets ? » | Périmètre de lecture de cet appareil, sans consulter les réponses. |
| « Qui attend ma réponse ? » | Demandes explicites, interventions et erreurs à vérifier. |
| « Que fait Astra dans le projet NEXUS ? » | Activité du modèle dans ce projet. Cette phrase ne consulte pas Astra. |
| « Quoi de neuf depuis ce matin ? » | Activité horodatée à partir de minuit sur le PC. |
| « Quoi de neuf depuis mon départ ? » | Activité depuis le dernier passage verbal en Travail, si la mémoire est activée. |
| « Quoi de neuf ? » | Changements depuis cette même demande. La première fois, le bilan porte sur les dernières 24 heures et les demandes en attente. |
| « Précise », « Le suivant », « Ton avis ? » | Détail, navigation et conseil selon le statut. Le contexte dure cinq minutes dans la même discussion. |
| « Compare les avis de Claude et Gemini » | Derniers retours repérés, sans nouvelle consultation. Vérifier les sujets et les conclusions dans les sources. |

Sélectionner un projet sur le PC puis ouvrir **Réglages → Autorisations**. **Lire localement les dernières réponses** autorise une lecture à la demande dans ce projet. Sans ce droit, le bilan PC se limite aux informations de suivi, dont les titres des fils non confidentiels. En cas de nom ambigu, sélectionner le projet dans la liste. Une panne de T3 rend le bilan partiel.

Le PC peut afficher et prononcer des extraits de la dernière réponse disponible, du journal ou de l’état du projet. La carte indique leur origine. Le bilan ne lit aucun écran. Une réponse encore en rédaction peut manquer. Les extraits sont raccourcis et les filtres ne garantissent pas la suppression de toute information sensible. Utiliser un casque à proximité d’autres personnes. Les projets confidentiels sont exclus.

Les cartes et les extraits lus restent hors de l’historique de conversation et du contexte des modèles en ligne. Pour comparer les changements, Dot conserve des empreintes locales distinctes pour le PC et le téléphone quand la mémoire est active. La comparaison porte sur les 250 sessions les plus récentes. Le tableau affiche jusqu’à 60 éléments. La vérification du journal concerne au plus 24 projets par demande. Choisir un projet pour le consulter séparément.

Une option distincte permet à Qwen de préparer des fiches de sessions en Travail ou Nuit à partir du niveau Assistant. Il faut autoriser le projet, la mémoire, les résumés et le soutien local. Ces fiches temporaires, signalées comme telles, peuvent se tromper. L’option est désactivée initialement.

## Profils à la voix ou au clavier

Une phrase courte et complète suffit. Le profil temporaire prend le dessus sur les créneaux ordinaires. Un mode verrouillé et la confidentialité restent prioritaires. Demander « Quel profil est actif ? » ou « Est-ce que le GPU est libre ? » pour connaître le choix et ses limites sur le PC.

| Phrase | Effet habituel |
| --- | --- |
| « Je vais au travail » ou « Je suis au travail » | Travail, 12 heures. En mode hybride ou automatique, les réponses ordinaires privilégient les modèles du PC, sans repli automatique en ligne. |
| « Je suis rentré » ou « J’ai fini de jouer » | Maison, 8 heures. Dot libère la carte graphique et reprend la conversation habituelle selon les droits et le quota. |
| « Je vais jouer » | Gaming, 8 heures. Dot suspend ses modèles de conversation GPU et CPU et ses annonces. La voix continue à utiliser un peu de processeur pendant un appel. |
| « Je vais dormir » | Nuit, 10 heures. Priorité locale et annonces coupées. |
| « Je suis en réunion » | Discret, une heure sans annonce. |
| « Économise mes quotas aujourd’hui » | Économie jusqu’à minuit sur le PC. |
| « Reprends le planning habituel » | Annulation du profil temporaire. Sur le PC, cette commande retire aussi le silence et l’économie temporaires. |

On peut préciser « pendant deux heures ». Les durées reconnues sont 1, 2, 4, 8 ou 12 heures. Le changement de profil ne lance ni modèle, ni mission. En niveau Observation, il faut poser une question pour lancer un modèle de conversation.

## Quel moteur répond ?

| Choix | Comportement |
| --- | --- |
| GPT + soutien local | GPT-6 Luna tient la conversation, même en appel et quand la carte est libre. Les questions de fond programmées privilégient le PC. Au seuil secondaire de 25 % de quota ou en dessous, priorité au PC. En cas d’indisponibilité, un seul repli est possible avant le premier fragment de réponse. Dans un projet sans partage, ce mode reste sur le PC. |
| Économie | Qwen sur la carte ou, si le secours est activé, sur le processeur. Aucun passage automatique à GPT et aucun avis distant. Un choix ponctuel explicite de GPT reste possible. Les échanges ordinaires pourront faire partie des réponses cloud au retour à GPT. Pour réserver le contenu au PC, choisir Confidentiel. |
| Automatique, profil Adaptatif | Pour les demandes courantes, priorité au GPU local, puis à GPT si la carte est prise. Avec une demande complexe et du quota, le modèle Performance peut passer en premier. En dernier recours, une conversation peut continuer sur le processeur si le secours est activé. |
| Local uniquement | Ollama sur le PC, puis éventuellement le secours CPU. Aucune question n’est envoyée aux modèles distants. |
| Processeur seul | Qwen3 1,7 B, deux fils de calcul à basse priorité, contexte réduit. Le processus s’arrête après chaque réponse. |
| Cloud | GPT-6 Luna par défaut avec la connexion ChatGPT de Codex. |
| Performance | GPT-6.2 Sol par défaut pour une question plus exigeante. |
| Confidentiel | Modèles du PC uniquement. Les avis externes, les actions de projet et l’accès distant à cette discussion sont bloqués. |

Le modèle Ollama initial est `qwen3.5:9b`. `gemma4:12b` peut aussi être sélectionné. Dot vérifie que le modèle demandé est installé et refuse les alias de modèles hébergés. Il peut lancer Ollama localement sur demande. Il ne télécharge aucun modèle pendant une conversation.

Dans **Réglages → Modèles**, la sélection selon la difficulté est activée par défaut. Dot repère localement des indices de complexité. En mode hybride ou automatique, les profils Adaptatif, Maison et Productivité peuvent utiliser le modèle Performance pour une analyse complexe si le quota le permet. L’estimation peut se tromper. La détection d’un jeu et le délai de retour limitent cette sélection.

### Donner un accord ponctuel pour Astra

En **Discussion générale** sur le PC, dire « Demande à Astra de comparer ces deux options… » ou utiliser l’étoile. Vérifier la question affichée, l’effort et le quota, puis cliquer sur **Autoriser Astra**. Annuler ou fermer la fenêtre abandonne la demande. L’accord expire au bout de deux minutes et ne vaut que pour la question affichée. Un appel vocal exige aussi ce clic. Une commande dans la réponse d’un modèle ne vaut jamais accord.

**GPT-6.3 Astra** reçoit cette question avec une consigne générale, sans historique, journal, pièce jointe ni fil T3. Le prochain message retrouve le choix habituel. Aucune sélection automatique d’Astra. La confidentialité, les droits du projet, le mode Économie, la réserve de quota, le plafond quotidien et le catalogue du compte restent prioritaires. Depuis un projet sans partage, revenir à la discussion générale et saisir uniquement ce qu’on souhaite transmettre. Les avis Claude et Gemini restent des demandes séparées soumises aux autorisations de mission.

Avant d’utiliser la carte, Dot vérifie l’activité 3D, le module Images, les travaux GPU connus, la présence de calculs Python sur la carte et la mémoire disponible. Une génération d’image ou un entraînement détecté garde la priorité. En cas d’état inconnu, Dot suspend aussi le recours au petit modèle CPU. L’absence de blocage détecté ne garantit pas que toute application tierce soit visible.

Après détection d’un jeu, le délai de retour au GPU est de cinq minutes par défaut. Pendant une réponse locale, Dot répète les contrôles et tente d’interrompre son propre calcul en cas de conflit. Une réponse partielle ne repart pas automatiquement sur une autre IA. Travail et Nuit reportent les questions automatiques quand la carte est occupée. Productivité privilégie GPT quand le quota est confortable. Les horaires suivent le PC NEXUS.

Le processeur de secours est désactivable sous **Réglages → Modèles**. Il a besoin d’au moins 3,5 Gio de RAM libre au démarrage. Sa lecture de l’historique est plus courte. Il convient surtout aux échanges simples. Il peut être choisi explicitement même si le secours automatique est désactivé.

### Quotas et facturation

- Aucune clé d’API payante à renseigner. Pour GPT, Dot démarre le logiciel Codex local en mode conversation éphémère, vérifie le compte ChatGPT, le modèle, l’effort, les limites et le bac à sable de lecture seule. Les connexions par clé API sont refusées. Le moteur vocal et le secours CPU fonctionnent hors ligne une fois préparés.
- Les messages distants consomment les quotas des comptes connectés. Par défaut, Dot ne démarre pas de question GPT si l’une des périodes connues est à 20 % ou moins, ou si le quota est inconnu. Une opération en cours et les autres logiciels peuvent franchir le seuil. Dot ne gère ni n’achète de crédits.
- **Réglages → Quotas** permet de fixer un plafond quotidien pour l’ensemble des appels distants de Dot, conversations manuelles incluses. Zéro retire ce plafond supplémentaire. Deux autres plafonds bornent les appels IA programmés et leur part en ligne, initialement 12 chacun. Pour ces deux plafonds, zéro interdit les appels correspondants. En hybride ou automatique, utiliser GPT pour des questions programmées demande une activation distincte. Un avis croisé demande trois appels disponibles avant de commencer. Les compteurs journaliers repartent à zéro à minuit sur le PC. Les rappels, les bilans directs, la synthèse vocale et la transcription ne les consomment pas.
- Les avis Gemini passent par Antigravity (`agy`) avec une vérification de quota. Les avis Claude exigent un compte Claude connecté par abonnement. Dot ne dispose pas d’une jauge de quota Claude. Les avis sont facultatifs, en lecture seule et soumis aux autorisations du projet. Les conditions et limites propres aux abonnements restent applicables.
- **Activité** permet de choisir 7 ou 30 jours. On y retrouve les motifs de sélection, les missions lancées, les appels locaux ou distants, les réponses locales terminées, la durée et les jetons relevés par modèle. Une tentative échouée compte si l’envoi reste possible. Les jauges de compte reflètent aussi les autres logiciels. Dot conserve au plus une mesure par heure et par fournisseur sur 90 jours, sans contenu des messages. Les périodes sans mesure peuvent rester vides.

#### Paliers de quota

Dot se base sur la plus basse des fenêtres connues pour chaque fournisseur. Les paliers sont réglables. La réserve personnelle est prioritaire même pour une demande manuelle. Avec la réserve initiale de 20 %, les paliers plus bas restent donc inaccessibles. Le tableau indique les règles avant application de cette réserve.

| Quota restant | Règle initiale |
| --- | --- |
| Plus de 50 % | Sélection habituelle selon profil et difficulté. |
| De 25 à 50 % | En automatique, priorité au PC puis au modèle cloud habituel. |
| De 11 à 24 % | Report supplémentaire des missions cloud secondaires. |
| De 5 à 10 % | Seules les missions prioritaires peuvent utiliser ce quota. |
| Sous 5 % | Suspension des appels programmés sur ce quota. |

Une mission reportée affiche sa raison. Dot tient compte du renouvellement de chaque période limitante et revérifie les jauges avant l’envoi. En Automatique, il peut réexaminer plus tôt la disponibilité du PC. Si le connecteur détecte une baisse juste avant l’envoi et confirme qu’aucune demande n’est partie, Dot libère la réservation de l’appel. Une mission simple peut alors être reprogrammée. Une réponse partielle, un envoi incertain ou un avis croisé déjà commencé nécessitent une vérification manuelle.

## Appeler Dot

| Mode | Utilisation |
| --- | --- |
| Conversation libre | Parler, puis marquer une courte pause. La reprise de parole peut interrompre Dot. Un casque limite l’écho. |
| Mot d’appel | Commencer chaque demande par le prénom, par exemple « Dot, fais le point ». La détection du prénom a lieu après transcription locale. |
| Maintenir pour parler | Garder **Parler** ou **F8** enfoncé, puis relâcher pour envoyer. |
| Essai de dictée | Prononcer une phrase. Dot affiche le moteur et le dernier texte reconnu dans la barre d’appel. Il ne lance aucune commande et ne transmet pas la phrase à un modèle de conversation. |

En conversation libre, en mot d’appel et en essai de dictée, **F8** coupe ou réactive le microphone de l’appel. Le raccourci est prévu dans NEXUS, son cadre T3 et sa petite fenêtre d’appel. Il ne capture pas les touches des autres applications. Sur navigateur compatible, le bouton d’agrandissement de la barre d’appel détache les commandes de voix au premier plan. Fermer cette petite fenêtre conserve l’appel dans NEXUS. Raccrocher ferme la fenêtre et libère le micro.

Pour tester la dictée seule, choisir **Réglages → Appel → Écoute → Essai de dictée** puis **Enregistrer** avant d’appeler. Le mode peut aussi se choisir dans la barre d’appel. Le son est transcrit sur le PC. Seul le dernier résultat est visible, sans historique. Changer de mode ou raccrocher l’efface. Le mode d’écoute est mémorisé par ce navigateur. Revenir à **Conversation libre** pour que Dot réponde.

La transcription française utilise **faster-whisper** sur processeur. La lecture utilise **Piper** avec **Tom** par défaut ou **Siwis**. Les choix déjà mémorisés dans le navigateur sont conservés. Le débit, le volume, le microphone et la sortie se règlent sous **Réglages → Appel**. Le vocabulaire de dictée du PC accepte des noms ou sigles publics séparés par des virgules. Les changements de périphérique s’appliquent au prochain appel. Le bouton carré interrompt la réponse. Dot commence la lecture au premier morceau de prose complet quand le texte arrive progressivement. Les blocs de code restent à l’écran et les émojis ne sont pas lus.

L’audio transite en mémoire par segments, avec une limite de 30 secondes environ par prise de parole. Dot n’écrit pas de fichier audio. Les phrases effectivement adressées au modèle sont enregistrées comme des messages texte. Dans les modes autorisant GPT, ce texte peut quitter la machine. Le moteur vocal quitte la mémoire après trois minutes d’inactivité.

L’appel relie un navigateur à l’assistant de NEXUS. Il faut garder la page ouverte et autoriser le micro. Recharger la page raccroche. La veille, le verrouillage d’un téléphone ou la suspension de l’onglet par le navigateur peuvent interrompre l’appel.

## Commandes locales et mémoire

Exemples utilisables au clavier ou à la voix sur le PC.

- « Fais le point », « Quel est mon quota ? », « Combien tu as consommé aujourd’hui ? », « Montre mon planning » ou `/aide`.
- « Préviens-moi quand Claude aura terminé » ou « À mon retour, fais le point ». Vérifier la proposition sur le PC. Le retour correspond à la commande Maison. Le suivi d’un agent porte sur ses fils actifs à la confirmation. Dot ne déduit pas la réussite d’un travail de son seul arrêt.
- « Rappelle-moi demain à huit heures de relire la note. »
- « Rappelle-moi dans vingt minutes de vérifier le four. »
- « Rappelle-moi tous les lundis à 8h30 de préparer la semaine. »
- « Retiens que je préfère des synthèses courtes. »
- « Résume-moi nos échanges. »
- « Oublie le souvenir sur le vélo. » La suppression se confirme sur le PC.
- « Chaque matin à huit heures, fais-moi un bilan. »
- « Chaque matin à huit heures, prépare-moi un résumé de l’avancement de mes projets. »
- « Préviens-moi si un agent attend une permission depuis plus de cinq minutes. »
- « Ne me dérange pas pendant une heure. » Puis « Réactive les annonces. »
- « Demande à Gemini et Claude de relire la proposition. »
- Pendant l’appel, « coupe le micro » ou « raccroche ».

Ces formes sont reconnues directement par NEXUS. Les formulations qui sortent de ces exemples peuvent être traitées comme de simples questions. Une réponse du modèle ne lance aucune commande. Vérifier la carte proposée avant d’accepter. Pour un rappel ou un souvenir complet, la confirmation vocale « confirme le rappel » ou « confirme le souvenir » est possible pendant deux minutes. « Annule la proposition » l’écarte. Les commandes de projet passent par le formulaire de mission. Pour les avis, voir aussi les commandes de coordination.

### Ce que Dot peut conserver ou envoyer

- Chaque projet a sa discussion. Le sélecteur ne mélange pas les brouillons. Dans les modes avec bascule, les échanges non privés de la même discussion peuvent servir à la question suivante, y compris quand le moteur change. Un échange marqué **Local** reste exclu des futurs contextes distants.
- Le cloud ne reçoit le contexte interne d’un projet qu’après autorisation dans **Réglages → Autorisations**. Cela peut comprendre le nom du projet, son état, trois extraits du journal et des titres de fils. Sans partage, un choix explicite de GPT reste possible avec son texte, sans l’historique de ce projet. Pour empêcher tout envoi du texte saisi, choisir **Confidentiel**.
- Sur le PC, le bouton **+** joint pour une seule question soit un extrait d’un fil T3 du même projet (quatre messages au maximum), soit une référence NEXUS. Les extraits T3 suivent le partage du projet. Les références NEXUS imposent un échange privé sur le PC, même avec GPT sélectionné. Sont proposés les consignes, les fichiers texte admissibles déclarés par le projet, jusqu’à 80 entrées de journal et 80 réponses gardées. Dot utilise au plus 4 000 caractères du document, moins avec le petit modèle CPU. Aucun dossier entier n’est joint.
- Les souvenirs sont ajoutés volontairement dans **Mémoire**, par la commande « retiens » ou depuis une réponse. Choisir une note, une préférence, une décision, une méthode ou un objectif. On peut les corriger, les épingler, leur donner une expiration, les exporter et les supprimer. Une note globale peut servir à plusieurs discussions. Un souvenir de projet reste attaché à son projet. Les souvenirs locaux sont réservés aux échanges privés sur le PC. Un souvenir provenant d’un tour privé conserve cette protection. Les souvenirs expirés ne servent plus aux réponses et restent visibles jusqu’à suppression.
- Dot peut rappeler les prochaines échéances de la discussion active dans les réponses ordinaires, selon les mêmes droits. Les résultats des missions ne sont pas réinjectés dans les discussions comme des instructions.
- Le prénom et le style de réponse peuvent faire partie des questions distantes. Éviter d’y saisir des informations confidentielles. Les avis délégués n’incluent ni les souvenirs ni l’historique de la discussion.
- **Effacer cette conversation** retire ses messages, ses résumés, ses habitudes et les événements de la discussion. Les souvenirs volontaires, les missions, leurs consignes et les statistiques ont une gestion séparée. Les données de Dot sont dans `data/.local/dot/assistant.sqlite` sur le PC, hors de la mémoire projet partagée. Ce fichier n’est pas chiffré par Dot.

### Retrouver une ancienne décision

**Mémoire → Résumés** classe les extraits par discussion, jour et confidentialité. Dot repère les décisions et préférences dans les phrases de l’utilisateur. Une flèche introduit une réponse de Dot. Ces extraits peuvent manquer de contexte. Le bouton **Lire l’échange** ouvre le texte d’origine. La recherche accepte un mot, une expression ou une date au format `2026-12-18`. Au maximum six extraits distincts sont affichés par groupe et par recherche.

En mode **GPT + soutien local**, à partir du niveau Assistant et avec le soutien activé, Qwen peut préparer une fiche après huit nouveaux extraits et 90 secondes de calme, sur carte disponible et dans le budget des appels automatiques. Dot interrompt cette préparation dès qu’une question arrive. En niveau Observation, on peut la demander sur le PC dans **Mémoire → Résumés**. Une fiche reprend jusqu’à 24 extraits, séparément par projet et confidentialité. Elle peut comporter des erreurs. Seule une fiche ordinaire autorisée peut servir au retour de GPT. Effacer un groupe invalide les fiches de sa discussion. Le soutien se règle sous **Réglages → Modèles**.

Le calcul des extraits et la recherche par mots se font sans IA. Dot peut inclure dans la question suivante quelques extraits pertinents des échanges plus anciens, y compris après un changement de modèle, si les autorisations le permettent. Cette sélection peut manquer une reformulation. Les résumés sont activés au départ et peuvent être désactivés dans cette page. Désactiver suspend la création et l’utilisation. Supprimer un groupe efface tout le résumé correspondant, même en présence d’un filtre. Les messages d’origine restent dans la conversation et peuvent encore faire partie de l’historique récent.

### Adapter les réponses

**Mémoire → Habitudes** est facultatif et désactivé au départ. Une fois activé, Dot s’appuie sur les nouvelles demandes formulées depuis le PC. Il peut retenir la longueur, la présentation, la langue, le tutoiement ou le vouvoiement et le souhait d’avoir des exemples. Il faut trois demandes concordantes et une majorité sur les six dernières observations de la même catégorie dans les 60 derniers jours. La préférence doit correspondre à la dernière observation. Une consigne explicite pour la question reste prioritaire.

Trois bilans à la même heure sur trois jours distincts peuvent faire apparaître une suggestion de planning à confirmer. Une habitude ne donne aucune autorisation. Chaque type peut être oublié, bloqué ou réautorisé. Une réinitialisation efface aussi les observations en cours et les blocages de cette discussion. Le réglage général de mémoire coupe l’apprentissage et l’usage des souvenirs et des résumés. L’historique récent reste disponible pour suivre la conversation.

## Missions

Le service vérifie le planning au démarrage puis environ toutes les 15 secondes, même sans onglet. Le PC et NEXUS doivent rester allumés. La discussion manuelle reste disponible en Observation. Après une coupure, une échéance récurrente passée donne lieu à un rattrapage unique. Une mission interrompue en cours d’exécution reste à vérifier. Les rappels horaires sont enregistrés même pendant une longue réponse.

Depuis la discussion générale, **Revue de plusieurs projets** propose de 1 à 12 projets choisis explicitement. Les projets confidentiels se consultent séparément. Le bilan local regroupe l’avancement, le journal récent, les demandes d’accord, les échéances et les prochaines étapes disponibles. Il reste dans la discussion générale du PC. Pour un seul projet, on peut aussi utiliser la commande « Fais le point » dans sa discussion.

Un rappel apparaît dans la discussion et dans **Activité**. Pour une notification du navigateur, laisser NEXUS ouvert et autoriser les notifications de NEXUS. Un événement privé est annoncé sans son texte. Les avis peuvent être regroupés.

| Plafond | Ce que le niveau ajoute |
| --- | --- |
| 0 · Observation | Rappels et bilans locaux sans IA. Niveau initial des nouvelles installations. |
| 1 · Assistant | Questions programmées à Dot et soutien automatique. |
| 2 · Avis | Avis de Codex, Gemini, Claude ou avis croisés avec synthèse GPT. Choix du projet, partage et confirmation requis. |
| 3 · Actions | Actions déjà déclarées dans `actions.json` et cochées pour ce projet. Les travaux de fond et les commandes GPU sont exclus. |
| 4 · Enchaînement | Mission après la réussite d’une autre mission du même projet. On peut joindre explicitement jusqu’à 4 000 caractères du résultat. |

Le niveau le plus bas entre les réglages généraux et le projet s’applique. La discussion générale ne dépasse pas le niveau 1. Les autorisations sont revérifiées avant chaque lancement. N’autoriser que des scripts de confiance. La vérification de la définition et des arguments de la commande ne certifie pas le comportement du programme qu’elle appelle.

Le déclenchement peut être immédiat, ponctuel, quotidien, hebdomadaire ou lié à une condition. Les conditions incluent la disponibilité de la carte, le retour d’un quota, la fin des fils déjà en cours, une demande d’accord après un délai choisi, une période d’inactivité ou la réussite d’une mission précédente.

Dans **Réglages → Identité**, trois options indépendantes permettent de surveiller les fins de travaux et les attentes d’accord, de signaler la remontée des quotas et la fin des travaux graphiques, et d’annoncer les événements pendant un appel. Elles sont désactivées au départ. La veille utilise les compteurs locaux, sans solliciter de modèle. Pendant l’appel, Dot attend un moment libre pour parler et ignore les événements privés. Le mode Gaming, la détection d’un jeu et le profil Nuit coupent les annonces. **Silence pendant une heure** laisse le planning fonctionner. Pour interrompre aussi le travail en cours, utiliser la pause générale.

Une modification demande une confirmation immédiate sur le PC. Elle ne peut pas être planifiée ou relancée automatiquement après une interruption. Une modification en cours d’exécution peut déjà avoir produit des effets au moment d’un arrêt. Vérifier son résultat avant toute nouvelle demande. Une mission bloquée reste consultable avec son motif.

## Coordonner des agents · V3

### Distribuer le travail

1. Sur le PC, choisir le projet. Dans **Réglages → Autorisations**, vérifier le plafond général et le niveau du projet. Les avis exigent au moins **2 · Avis en lecture seule** aux deux endroits. Les projets confidentiels sont exclus. Sans partage, les choix se limitent au PC.
2. Ouvrir **Missions → Coordination → Répartir une mission**. Indiquer un objectif et choisir de un à quatre participants. **Rôles prédéfinis** prépare la répartition sur le PC. **GPT · un appel** transmet immédiatement l’objectif et la liste des participants à GPT, qui propose les rôles et leur ordre. Le planificateur ne peut ajouter aucun agent ni modifier ses permissions.
3. Pour chaque intervenant, choisir l’avis seul ou, quand il est autorisé, le fil T3 voulu. Un avis ordinaire porte sur un extrait du projet et de son journal, sans navigation ni accès direct aux fichiers. Un fil T3 dispose des outils et des droits de son environnement.
4. Choisir le bilan. **Réunir les contributions** assemble les textes sans appel supplémentaire. **Synthèse locale** demande une synthèse à Qwen sur la carte. **Synthèse GPT** envoie aussi les contributions à GPT. L’option de transmission entre intervenants est séparée et requiert le niveau 4. Sans elle, chacun reçoit sa propre consigne et le contexte commun.
5. Pour ajouter une revue locale, sélectionner jusqu’à douze autres projets, chacun autorisé au niveau 1 ou supérieur. La revue est intégrée après les appels. Elle reste hors des requêtes aux modèles. Pour publier dans **Aperçu**, autoriser le partage de tous les projets concernés et cocher la publication. Le document en texte brut reste dans NEXUS, accessible aux appareils qui ont accès à cet espace.
6. Cliquer sur **Préparer le plan**. Vérifier les modèles, les fils, les limites, le nombre d’appels, le bilan et les échéances. **Ajuster les consignes** permet de corriger les instructions avant tout lancement et sans autre consultation de GPT. Le brouillon précédent devient caduc. Chaque brouillon expire en cinq minutes.
7. Cliquer sur **Valider et lancer**. L’exécution suit l’ordre annoncé, un participant à la fois. Les modèles des étapes approuvées sont fixes. Dot contrôle les autorisations et le budget à chaque étape. Le plan peut continuer une fois l’onglet fermé tant que NEXUS et le PC restent en marche.

### Reprendre un travail dans T3

Les interventions T3 demandent le niveau **4 · Enchaînement**, un projet local modifiable et partageable, **Autoriser les plans T3 avec confirmation sur ce PC**, puis la confirmation visuelle des droits et des comptes du plan. Laisser ce réglage désactivé si l’instance T3 peut facturer à l’usage. Dot vérifie les connexions aux logiciels, les configurations reconnues et les quotas disponibles. L’environnement d’un serveur T3 déjà lancé et ses règles de facturation restent indépendants. Une intervention T3 peut consommer plusieurs opérations internes sur l’abonnement.

Dot propose les fils disponibles du dossier exact. Les sous-agents, dossiers de travail distincts, fils clos, occupés ou en attente sont écartés. Pour un nouveau fil, le projet doit déjà être ouvert dans T3. Un changement de fil, de droits ou un travail concurrent détecté au départ bloque l’envoi. Le résultat doit appartenir au tour marqué par Dot et avoir un état terminé. Si le suivi dépasse 24 heures ou qu’un incident rend l’envoi incertain, examiner le fil. Dot ne rejoue pas l’opération.

Une intervention T3 peut modifier le dossier. Pour une simple analyse sans modification, préférer **Avis en lecture seule**. **Arrêter le suivi** empêche les étapes suivantes. Tout travail déjà transmis continue dans T3, où il faut répondre aux demandes d’accord ou arrêter cet agent. La pause de Dot suspend ses propres opérations. **Oublier cette mission** retire son suivi et son bilan de Dot. Les fils et les documents Aperçu se gèrent séparément.

### L’exemple du départ au travail

> Je pars au boulot, regarde où en sont mes projets, demande à Claude de terminer ce qu’il faisait hier et prépare-moi un bilan pour dix-huit heures. Économise mes quotas aujourd’hui.

Dans un projet, cette phrase ouvre le formulaire sur le PC. Vérifier la consigne extraite et la demande d’origine. Choisir le fil Claude si la reprise est voulue, les autres projets de la revue et la date du bilan. La phrase « hier » ne prouve pas l’identité du fil. Sans fil sélectionné, Claude donnera un avis. Le profil temporaire **Travail** s’applique jusqu’à minuit seulement après validation. Il privilégie le PC pour les conversations. Un intervenant distant explicitement inclus reste consommateur de quota. Un créneau Gaming ou Confidentiel empêche ce remplacement de profil.

L’échéance est celle du bilan, dans les 31 jours qui suivent. Les étapes commencent après confirmation. Si le plan attend encore un agent à l’échéance, Dot prépare un point provisoire sans nouvel appel puis le bilan complet à la fin. La case **Aperçu** couvre les deux documents. Le traitement se fait au prochain passage disponible du service. Une pause, un calcul long ou un PC éteint peuvent le retarder. Un blocage ou un retrait de droits peut l’empêcher.

En appel dans la page du PC, « Coordonne Claude et Gemini sur la revue du dossier » prépare des avis. « Confirme la coordination » suffit pour les avis simples. Les interventions T3, la transmission des contributions, la publication, la revue jointe et le changement de profil nécessitent une validation à l’écran. « Annule le plan », « Où en sont les agents ? », « Montre le rapport », « Lis-moi le bilan des agents » et « Arrête le suivi des agents » agissent sur le projet affiché. La lecture donne un extrait, le texte complet reste à l’écran.

## Téléphone

1. Utiliser uniquement l’accès HTTPS Tailscale **déjà configuré** dans NEXUS. Dot ne crée pas de partage réseau.
2. Sur le PC, cocher l’accès distant dans **Réglages → Autorisations**.
3. Depuis le navigateur connecté au compte Tailscale du propriétaire, ouvrir la page habituelle de NEXUS, puis **Mon assistant**. Autoriser le micro pour appeler.

L’accès distant permet de discuter et d’appeler. Les réglages du serveur, la gestion de la mémoire, les commandes de projet et la planification sont réservés au PC. Les modes locaux stricts, la pause et la désactivation coupent l’accès distant de Dot.

Dans **Réglages → Autorisations** sur le PC, choisir séparément les profils temporaires, les bilans et la confirmation d’Astra depuis la page mobile. Ces trois accès sont initialement fermés. Un bilan sur téléphone nécessite aussi d’inclure explicitement chaque projet. Il peut montrer le nom du projet, l’agent, l’état, la source et l’heure de dernière activité. Aucun titre de fil, message de session, lien d’ouverture ou extrait de journal dans ces bilans. Ces règles concernent le bilan de Dot. Les autres pages NEXUS et les discussions habituelles gardent leurs propres règles.

En appel sur petit écran, retrouver les commandes en bas. **Point**, **Qui attend ?** et **Précise** lancent les commandes locales. Les droits restent révocables sur le PC.

## Appels et compagnons · protocole 4

### Parler avec moins d’attente

L’option **Réglages → Appel → Réponse rapide en appel** est propre au navigateur. Après 200 ms de silence, le PC commence une transcription anticipée. Si la parole reprend, cette première lecture est écartée. Le navigateur attend 560 ms de silence en conversation libre, 680 ms sans réponse rapide. Une fin de mot atténuée peut prolonger la prise de parole. Si Dot te coupe pendant tes hésitations, cocher **Attendre 0,9 seconde de silence avant de répondre** ou utiliser **Maintenir pour parler**. Aucune hypothèse de transcription n’est transmise au modèle de discussion avant la fin. Dot peut lire progressivement les cinq premières phrases simples. Les blocs de code et longues réponses détaillées restent consultables à l’écran.

**Dictée sur le PC** et **Réponse rapide en appel** sont indépendantes dans le navigateur. La dictée **Précise** utilise par défaut Whisper Small sur deux fils du processeur, sans carte graphique. Elle peut être plus lente. La dictée **Légère** commence avec le moteur facultatif [Whisper Base](https://huggingface.co/Systran/faster-whisper-base) sur processeur. Quand il reconnaît une confirmation, une demande de rappel ou une phrase peu sûre, Dot peut demander une seconde transcription à Whisper Small. La reconnaissance reste faillible, notamment sur les noms et horaires. Sans Base, Small reste disponible. Les compagnons demandent le mode rapide quand il est installé. La durée dépend aussi du réseau, du modèle de conversation et du démarrage à froid.

Pour une question vocale courte en hybride, Dot peut choisir Luna avec l’effort faible. Si les conditions le permettent, le processus Codex peut être réutilisé dans le même appel, jusqu’à huit tours, avec 45 secondes d’inactivité au maximum. Chaque question garde son propre fil éphémère. Le compte et les limites sont revérifiés. Raccrocher demande la libération de cette connexion.

**Réglages → Appel → Délai avant la voix** sépare le silence de détection, la transcription restante, l’arrivée du premier texte, l’attente de la fin de phrase et la préparation du son. Le chronomètre s’arrête au lancement du son par le navigateur. Les 40 dernières mesures restent dans ce navigateur, sans texte, son ni identifiant. La médiane et, à partir de dix réponses du même type, le délai couvrant 90 % des cas permettent de comparer les essais. **Effacer les mesures** réinitialise ces chiffres.

### Compagnon Windows

L’application **Dot.exe** cible Windows x64 et le runtime .NET Desktop 8. Démarrer NEXUS, puis le compagnon. Il se connecte à `127.0.0.1:4242`, ou au port local précisé par `Dot.exe --port 4243`. Il ouvre la discussion générale, avec son propre micro, la sortie audio par défaut et la voix Siwis. Le bouton **Économie** change le mode du service quand le sélecteur le permet. Pour préparer une mission de projet, utiliser la page Dot du PC.

| Raccourci Windows | Effet |
| --- | --- |
| Ctrl + Alt + D | Afficher ou masquer le compagnon |
| Ctrl + Alt + Espace | Maintenir pour parler, y compris sans appel ouvert. Relâcher une touche termine la prise de parole. |
| Ctrl + Alt + M | Couper ou réactiver le microphone d’un appel |
| Ctrl + Alt + Fin | Raccrocher et interrompre la réponse en cours |

**Épingler** garde la fenêtre au premier plan. La réduction la range dans la zone de notification. Un appel continue après réduction. L’icône permet de rouvrir Dot, de raccrocher ou de quitter. **Alertes discrètes** permet des notifications génériques tant que l’application est lancée. Fermer l’application termine l’appel et libère les raccourcis. Aucun démarrage automatique n’est installé.

Le compagnon utilise [RegisterHotKey de Windows](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-registerhotkey). En cas de conflit, les touches concernées sont signalées dans la fenêtre. La compatibilité avec un jeu particulier doit être testée. Pendant la réponse, le compagnon évite de se réécouter. Utiliser **Couper** ou maintenir le raccourci de parole pour l’interrompre.

### iPhone

Le [projet Xcode](compagnons/iphone/GUIDE.md) vise iOS 17 ou ultérieur. Compiler avec Xcode sur Mac, puis signer pour l’appareil avec Xcode ou utiliser un paquet non signé et AltStore Classic. L’appel est déclenché volontairement par **Appeler**. Le projet prévoit une [session audio d’enregistrement et de lecture](https://developer.apple.com/documentation/avfaudio/avaudiosession/category-swift.struct/playandrecord) et le [mode audio en arrière-plan](https://developer.apple.com/documentation/xcode/configuring-background-execution-modes). Le maintien écran verrouillé doit être essayé sur l’appareil cible.

Utiliser l’adresse HTTPS du PC Tailscale du propriétaire, sans chemin. La discussion est générale. Les profils et le bilan réduit suivent les droits accordés par le PC. Le compagnon ne reçoit aucun historique de projet, aucune commande T3 et aucun droit de modifier les autorisations. Le micro est coupé en fin d’appel, lors d’une interruption audio prise en charge ou en cas de perte durable de la liaison. L’application n’essaie jamais de rétablir automatiquement le micro après une interruption système.

### Notifications mobiles

Deux options indépendantes sont disponibles. En activer une seule pour éviter d’être prévenu deux fois du même rappel.

- **Rappels sur cet iPhone → Synchroniser** copie les prochaines échéances générales et non privées des sept jours à venir, une occurrence par rappel, avec une limite de 32. Seuls un identifiant et une date sont récupérés. La notification locale est générique. La copie continue d’exister quand le PC est déconnecté. Après une annulation, un changement d’heure ou une pause sur le PC, synchroniser de nouveau ou utiliser **Retirer de cet iPhone**.
- **Web Push** fonctionne avec le service de notification de l’appareil. Sur le PC, activer l’accès distant et les abonnements dans **Réglages → Mobile**. Donner un courriel de contact que le fournisseur de notifications pourra recevoir. Sur l’appareil, ouvrir la page Dot via Tailscale puis choisir **Réglages → Mobile → Activer sur cet appareil**. Sur iPhone, [ajouter d’abord la page Dot à l’écran d’accueil et la rouvrir depuis son icône](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/). NEXUS doit rester allumé pour produire les alertes, même lorsque la page est fermée.

Web Push utilise des clés locales et envoie un signal chiffré sans texte de discussion, contenu du rappel ni nom de projet. Le fournisseur reçoit les informations réseau et de livraison nécessaires. Le mode privé, le silence, les périodes Nuit ou Gaming et les événements privés excluent l’envoi. Les bilans de coordination et les demandes d’accord T3 gérées par la coordination restent sur le PC. Huit appareils au maximum. Retirer l’accès distant ou désactiver les abonnements efface les clés et inscriptions du PC. Une notification déjà livrée ne peut pas être rappelée.

## Recherche et sources locales · V4

**Mémoire → Recherche** accepte des reformulations, par exemple « Où devait-on dîner ? » pour retrouver une note qui parle de restaurant. On peut aussi dire « Cherche dans mes souvenirs les vacances en Bretagne ». Le modèle facultatif [MiniLM multilingue](https://huggingface.co/sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2) compare sur CPU les souvenirs globaux et ceux de la discussion active. La case de recherche dans les échanges inclut jusqu’à 500 extraits récents, si les résumés sont autorisés. Le classement propose au plus douze résultats, y compris des contenus privés visibles sur le PC. Un rapprochement par sens peut être erroné. Ouvrir l’original pour trancher. Les vecteurs ne sont pas conservés. Quand le modèle est absent ou indisponible, la recherche fonctionne par mots.

Dans **Réglages → Sources**, l’agenda et la messagerie sont désactivés séparément au départ. Enregistrer ses choix puis utiliser **Voir mon agenda** ou **Voir mes mails**. « Montre mon agenda » et « Montre mes mails » affichent les détails sur le PC et annoncent uniquement le nombre d’éléments en appel. Ces lectures se font à la demande. Les résultats restent hors de l’historique, des modèles et des notifications.

| Source | Données lues |
| --- | --- |
| `data/.local/dot-sources/agenda` | Exports `.ics`, événements du jour et des sept jours suivants, dates, titres et journées entières. Récurrences quotidiennes, hebdomadaires, mensuelles ou annuelles courantes. |
| `data/.local/dot-sources/courrier` | En-têtes d’exports `.eml`, date, objet et expéditeur. Aucun lien suivi ni pièce jointe ouverte. |
| Outlook classique sur Windows | Application déjà ouverte, calendrier et boîte de réception par défaut. Aucune connexion automatique, modification ou réponse à un message. |

Les dossiers ne sont pas synchronisés automatiquement. Les exports complexes, endommagés ou trop volumineux peuvent être omis. Limites de lecture des fichiers par demande, 500 fichiers, 12 Mio de données et 50 résultats affichés. L’accès Outlook dépend de l’installation et des autorisations de l’utilisateur. Les exports d’origine restent dans leurs dossiers tant qu’ils n’en sont pas retirés.

## Installation et vérification techniques

### Mac Apple Silicon

La sonde Windows de mémoire vidéo dédiée ne mesure pas la mémoire unifiée du Mac. Dot ne réserve donc pas automatiquement le GPU pour Ollama quand son état est inconnu. Pour le texte local, choisis **Processeur uniquement** avec le moteur CPU installé. Le secours CPU respecte aussi les tâches Images, les calculs locaux, le profil Gaming et le contrôle de mémoire vive. Un état GPU inconnu reste bloquant sur les plateformes sans indication de mémoire unifiée. Les bilans sans modèle restent disponibles.

La discussion écrite est utilisable sans installer la voix. Pour les options Python, utilise Python 3.12 arm64 et un environnement personnel. Avec l’application, ouvre Terminal et exécute d’abord les deux lignes suivantes. Avec les sources, place-toi à la racine du dépôt et utilise le dossier de données de cette installation.

```bash
cd /Applications/NEXUS.app/Contents/Resources/nexus
export NEXUS_DATA_DIR="$HOME/Library/Application Support/NEXUS Mac/data"
```

Installe seulement la fonction voulue après avoir vérifié l’espace disponible et les licences. Compte environ 1 à 2 Go de téléchargement pour la voix, environ 2 Go pour le modèle CPU, selon les paquets déjà installés. Aucun modèle n’est inclus dans le DMG.

```bash
# Voix françaises et transcription locale
python3.12 -I -B -X utf8 outils/dot-modeles.py --installer
python3.12 -I -B -X utf8 outils/dot-modeles.py --verifier

# Modèle CPU facultatif, nécessite les outils de compilation Xcode
python3.12 -I -B -X utf8 outils/dot-modeles.py --cpu --installer
python3.12 -I -B -X utf8 outils/dot-modeles.py --cpu --verifier
```

Le moteur CPU est compilé depuis les sources vérifiées de llama-cpp-python, avec Metal désactivé. Prévois aussi les outils de compilation Apple et de la place pour les fichiers temporaires. Si le moteur CPU annonce une accélération GPU, le contrôle refuse le paquet. Les essais réels du microphone et des voix restent à effectuer sur le Mac du volontaire. Autorise le micro uniquement pour la page locale. Les mentions d’Outlook classique et du compagnon Windows ci-dessous concernent Windows.

### Windows et références communes

Dot utilise `node:sqlite` à la demande. Prévoir Node.js avec ce module disponible sans option, par exemple Node.js 26 utilisé pour les essais. Sur un environnement incompatible, le reste de NEXUS peut démarrer. La variable `NEXUS_NO_DOT=1` désactive le service Dot au lancement.

Le texte sur GPU utilise Ollama déjà installé. Le texte en ligne utilise Codex connecté à ChatGPT. Les deux environnements Python sont facultatifs et indépendants. Les commandes suivantes s’exécutent à la racine de l’installation avec Python 3.12 x64 sous Windows. Elles ne sont à lancer que pour une nouvelle installation ou une réparation.

```powershell
$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
python.exe -I -X utf8 outils/dot-modeles.py --installer
python.exe -I -X utf8 outils/dot-modeles.py --cpu --installer
```

Le téléchargement est explicite. Les versions des bibliothèques principales et les empreintes des modèles sont définies dans `outils/dot-modeles.py`. Les dossiers cibles sont `data/.local/dot-voice` et `data/.local/dot-cpu`. Pour une autre racine de données, utiliser `NEXUS_DATA_DIR` ou `--data-dir`. Pour vérifier hors ligne, utiliser les commandes suivantes.

```powershell
python.exe -I -B -X utf8 outils/dot-modeles.py --verifier
python.exe -I -B -X utf8 outils/dot-modeles.py --cpu --verifier
node --test tests/dot.test.mjs tests/dot-v2.test.mjs tests/dot-v3.test.mjs tests/dot-v4.test.mjs
node --test --test-concurrency=2 tests/
```

L’essai facultatif `outils/essai-dot.mjs` ouvre un serveur de test sur la boucle locale avec données temporaires, Edge sans profil utilisateur, micro synthétique et sortie muette. Il utilise `playwright-core` installé séparément. Renseigner `DOT_PLAYWRIGHT` avec son fichier `index.mjs` et `DOT_EDGE` avec le chemin du navigateur. Les modèles sont simulés par défaut. `DOT_VOICE_DATA` et `DOT_CPU_DATA` peuvent désigner le dossier de données qui contient les moteurs pour un essai réel local. L’outil n’utilise aucun compte IA.

### Références techniques

Le dialogue GPT s’appuie sur [Codex App Server](https://learn.chatgpt.com/docs/app-server). Le moteur hors ligne associe [Qwen3 1,7 B GGUF](https://huggingface.co/Qwen/Qwen3-1.7B-GGUF) à [llama-cpp-python](https://github.com/abetlen/llama-cpp-python).

La transcription utilise [faster-whisper](https://github.com/SYSTRAN/faster-whisper) et [son modèle small](https://huggingface.co/Systran/faster-whisper-small). La lecture utilise [Piper](https://github.com/OHF-Voice/piper1-gpl) et [les voix françaises](https://huggingface.co/rhasspy/piper-voices/tree/main/fr/fr_FR). Les fiches des voix et la licence du modèle CPU sont conservées avec les fichiers téléchargés. La mini-fenêtre utilise [Document Picture-in-Picture](https://developer.chrome.com/docs/web-platform/document-picture-in-picture/) quand le navigateur le propose.

### Extensions facultatives de la V4

Les commandes suivantes préparent les extensions dans le dossier des données choisi. Les modèles et paquets sont téléchargés seulement lors d’une installation explicite. Le moteur de recherche s’appuie sur l’environnement Python de la voix installé plus haut. Les extensions Node comprennent `ical.js`, `postal-mime` et `web-push`. Leurs versions sont figées dans `outils/dot-extensions/package-lock.json`. La commande d’installation n’exécute aucun script des paquets tiers.

```powershell
python.exe -I -B -X utf8 outils/dot-modeles.py --rapide --installer
python.exe -I -B -X utf8 outils/dot-modeles.py --semantique --installer
node outils/dot-extensions/installer.mjs --installer
```

Pour une vérification hors ligne après installation, utiliser le même dossier avec `--verifier`. Les essais suivants emploient des échantillons synthétiques. Aucun contact extérieur ni ouverture du microphone n’est nécessaire.

```powershell
python.exe -I -B -X utf8 outils/dot-modeles.py --rapide --verifier
python.exe -I -B -X utf8 outils/dot-modeles.py --semantique --verifier
node outils/dot-extensions/installer.mjs --verifier
node outils/essai-dot-local.mjs data
node outils/mesurer-dot.mjs data
```

Le test Edge accepte également `DOT_EXTENSION_DATA` pour les modèles additionnels, le calendrier, les messages d’exemple et la recherche par sens. Il n’inscrit aucun appareil aux notifications.

### Construire le compagnon Windows

Depuis la racine du projet, avec le SDK .NET 8 ou compatible et les composants de bureau Windows, exécuter les commandes suivantes. Le dossier `data/.local` reste propre au PC.

```powershell
dotnet publish compagnons/windows/Dot.csproj --configuration Release --runtime win-x64 --self-contained false --artifacts-path data/.local/dot-compilation -p:PublishSingleFile=true -p:TreatWarningsAsErrors=true -o data/.local/dot-windows
$exe = (Resolve-Path -LiteralPath 'data/.local/dot-windows/Dot.exe').Path
$test = Start-Process -FilePath $exe -ArgumentList '--self-test' -WindowStyle Hidden -PassThru -Wait
if ($test.ExitCode) { throw 'Échec de l’autotest Windows' }
node outils/essai-compagnon.mjs "$exe" data
```

L’autotest vérifie le détecteur de parole et le protocole. Le second essai utilise le vrai exécutable avec un serveur NEXUS isolé sur un port temporaire, une voix synthétique et une réponse de démonstration. La validation en jeu et le réglage du casque restent à effectuer sur le poste cible.
