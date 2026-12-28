# Changements

## 1.30.0 (28/12/2026) — Livrables, recherche et restauration sûre

- **Dot déjà configuré : ferme-le avant la mise à jour, puis rouvre-le.** Première installation de Dot : suis [SETUP-DOT.md](SETUP-DOT.md).
- **T3 ne change pas.** NEXUS garde T3 0.1.16. Ne lance pas `t3 update`. Voir [T3 dans NEXUS](MISE-A-JOUR-T3.md).
- **Restaurer un projet devient sûr.** Avant, une restauration pouvait perdre un fichier récent de plus de 2 Mo, accepter une copie abîmée ou remplacer les données de NEXUS. Maintenant, c’est tout ou rien, et chaque fichier remplacé est gardé. Un snapshot ne contient ni images, ni PDF, ni gros fichiers : l’écran le dit.
- **Sécurité.** Une page HTML produite par une IA et ouverte par son lien direct pouvait agir dans NEXUS. Elle est maintenant isolée. « Édition : aucune » vaut aussi pour les missions, duels et relais. **Mise à jour conseillée à tous.**
- **[Livrables](LIVRABLES.md)** remplace Aperçu, dans le menu et avec F10 : versions, comparaison, remarques, validation, export, fiche de décision.
- **Ctrl + K cherche partout** : pages, projets, notes, échanges IA, livrables, demandes passées et fils T3.
- **Brouillons gardés 30 jours** dans ton navigateur, même après un rechargement ou une mise à jour. Les fichiers joints ne sont pas gardés : NEXUS prévient avant et rappelle leur nom.
- **Historique complet**, archives comprises, avec recherche. Brouillons et pièces jointes séparés par projet.
- **Obsidian** : fiches de décision, liens durables et recherche de liens plus rapide.
- **Dot** : page du téléphone refaite, « À régler », « Quoi de neuf ? », réponse directe à un agent depuis le téléphone, onglet Consommation, rappels et bilan réparés. Aucune nouvelle autorisation.
- **Atelier T3** : un relevé incomplet n’est plus pris pour une liste vide, et T3 n’est plus relancé pendant un travail. Les nouveaux fils suivent le réglage d’accord de T3, sur « demande d’accord » après une installation.
- **Réparé** : page vide avec « Ouvrir dans un onglet » et « Imprimer », NEXUS bloqué à partir de sept pages ouvertes, réponse d’IA perdue si l’historique était verrouillé, notes Obsidian refusées avec Node.js 22.16.

## 1.26.0 (22/12/2026) — Dot · suivis, mails et téléphone

- **Si Dot est déjà configuré, ferme-le avant la mise à jour puis rouvre-le.** Les mails et les alertes du téléphone se règlent ensuite, étapes 8 et 9 de [SETUP-DOT.md](SETUP-DOT.md). Première installation : suis le guide en entier.
- **Dot s’ouvre de nouveau.** Les correctifs Antigravity 1.6.x sont acceptés. La 1.25 exigeait la 1.6.1 et refusait la 1.6.2. Une autre branche reste refusée, avec un message clair.
- **Suivis et rappels, même Dot fermé.** « Préviens-moi quand Codex a fini », « Rappelle-moi dans 20 minutes », « Je pars », « Je suis rentré », « Tous les soirs à 19 h, fais-moi le bilan ». NEXUS surveille lui-même, sans IA ni quota. En jeu, absent ou couché, les alertes attendent ton retour, sauf un rappel à heure fixe. Le bouton **Bilan et suivis** les affiche et les annule. Il remplace **Contexte et suivis**, dont les données restent sur le disque.
- **Mails, sur option.** Dot cherche, lit et résume tes mails Gmail, puis répond ou écrit après « Oui, envoie ». L’accès passe par un script que tu installes dans ton propre compte Google. Un seul destinataire, texte simple, 10 envois par jour. Ni suppression, ni transfert, ni pièce jointe.
- **Téléphone.** Par Tailscale, une page donne le bilan, règle ta présence et permet d’écrire à Dot. Alertes sur option quand tu es absent, sans nom de projet ni extrait.
- **Pages Web et nouveautés.** « Chaque lundi, regarde si cette page a changé. » Dot suit aussi les nouveautés officielles d’Antigravity qui le concernent.
- Dot connaît tes quotas Gemini, Codex et Claude, et répond plus vite.
- Chaque droit reste séparé. Sans lecture T3, Dot ne voit pas le bilan de tes agents. Sans configuration de Dot, rien de tout cela ne tourne.

## 1.25.2 (20/12/2026) — Dot · validation des réponses T3

- **Le bouton de mise à jour seul ne suffit pas pour le raccourci.** Hors appel, relance la configuration de Dot avec tes options et les droits souhaités, recharge l’extension Edge Dot 1.3.0 puis NEXUS. Voir [SETUP-DOT.md](SETUP-DOT.md).
- Dot sait préparer un brouillon depuis le relais vocal Antigravity. Après relecture, tu peux valider par un raccourci facultatif dans le même fil, sous deux minutes. L’accord écrit « Oui, envoie » reste possible. Aucun logiciel de transcription requis.

## 1.25.1 (20/12/2026) — Dot · appel après le message de style

- **Recharge l’extension Edge Dot 1.2.1 puis NEXUS hors appel.** Si tu utilises une copie de l’extension, remplace son contenu avant de la recharger. Le bouton de mise à jour seul ne suffit pas. Pour une première installation, suis [SETUP-DOT.md](SETUP-DOT.md).
- Le raccourci reconnaît le fil local que Dot vient de préparer même si le Hub masque les sélecteurs. Un nouvel appel dans ce fil ne renvoie pas les préférences.

- **Style vocal facultatif** dans Dot. Recharge l’extension Edge 1.2.1 puis NEXUS hors appel. Après accord, un seul message à Google reprend les six préférences à jour avant le premier appel dans un fil neuf. Voir le [guide de configuration](SETUP-DOT.md#style-vocal-facultatif) pour le quota et les limites.

## 1.25.0 (20/12/2026) — Dot et Obsidian · configuration supplémentaire requise

**Mise à jour particulière · Dot 1.25.0.** Le bouton « Mettre à jour » installe le code. **Configuration supplémentaire nécessaire pour le nouveau Dot.** Lis [SETUP-DOT.md](SETUP-DOT.md) avant toute activation. Le parcours classique reste disponible.

- Ouvre **Configurer Dot · 1.25** dans NEXUS et transmets la consigne à ton IA. Le [guide de Dot](dot-hub/GUIDE-DOT.md) couvre les usages au quotidien.
- Le volet Antigravity accompagne la navigation. Texte et voix utilisent le Hub local en mode This Computer → No Project. L’extension Edge et le programme des touches sont nécessaires pour les raccourcis globaux.
- Les trois actions se personnalisent dans Dot → Raccourcis avec le clavier ou les boutons latéraux Souris 4 et Souris 5. Le volet reconnaît les conversations déjà nommées. Recharge l’extension Dot 1.1.0 puis NEXUS hors appel.
- Dot relit six réglages de dialogue au début de la conversation. Le comportement dès le premier mot dépend du Hub vocal.
- Avec la lecture T3 activée, Dot retrouve aussi les fils ouverts dont le dernier tour est terminé. Avec le droit de réponse, une relance démarre un nouveau tour après relecture et confirmation explicite.
- La mémoire personnelle se range dans un coffre Obsidian, séparément des notes de projet. Le Hub exige un accord pour la lecture à la demande des états et journaux de tous les projets, même privés, par Google.
- Les connecteurs, la lecture des fils T3 et l’envoi après relecture et confirmation sont à autoriser séparément. Les comptes et données personnelles restent hors de l’archive.

**IA chargée de la mise à jour**, préviens la personne même si le code est déjà à jour. Propose le setup séparé. Attends son accord pour les téléchargements, le partage avec Google de tous les projets (même privés), T3 et le redémarrage. Distingue dans ton bilan code installé, fonctions configurées, permissions accordées et essais réussis. Une version à jour ne prouve aucun de ces accès.

## 1.24.1 (20/12/2026) — Gemini Helium, quotas Claude Code et menu simplifié

- **Aperçus HTML dans les fils T3.** Les pages intégrées aux messages peuvent de nouveau s’afficher dans l’Atelier. Elles restent isolées de la conversation et ne reçoivent pas le script de navigation de NEXUS.
- **Échanges IA** rejoint le menu principal au-dessus d’**Historique**. Pour retrouver **Nouvelle demande**, **Missions** ou **Duel & Relais**, ouvre la palette avec **Ctrl + K** et saisis le nom de la page. Les liens existants fonctionnent toujours.
- L’accueil, le bandeau, l’Atelier T3, la file et `nexus quota` affichent les pourcentages restants de Claude Code sur 5 h et 7 j quand son relevé local est disponible. « ≈ » signale une mesure de 15 minutes ou plus. Dans **File et quota**, « Relire » consulte le dernier relevé enregistré par Claude Code. Les périodes échues et les relevés de 24 h ou plus sont masqués.
- Helium remplace Hydrogen dans les menus et pour les anciens choix enregistrés. Les conversations passées restent intactes.
- Au chargement, NEXUS lit les modèles Gemini et leurs efforts avec `agy models` sur la machine hôte. Résultat conservé dix minutes. Clique sur l’encadré des outils puis rouvre le menu pour actualiser la liste. En cas d’échec, la dernière liste valide ou celle fournie avec NEXUS reste disponible.
- L’Atelier transmet le modèle et l’effort séparément à T3. La commande Antigravity conserve le niveau dans le nom du modèle.

## 1.24.0 (19/12/2026) — Notes Obsidian, Atelier et Dot V5

- **Obsidian à côté du fil.** Relie un projet local à un nouveau coffre Markdown. F10 réunit Aperçus, Notes et Carte. Garde un rapport avec ses annotations, retrouve les notes depuis Ctrl + K, relie-les avec `[[…]]` et compare les versions avant d’enregistrer. L’ancien panneau reste accessible dans les réglages Obsidian.
- **Un passage vers T3.** Relis la sélection et insère-la dans le brouillon du même projet. Dans un fil existant, utilise Copier. L’envoi reste manuel. Le panneau NEXUS pour Obsidian est facultatif.
- **Mémoire par projet.** À la première liaison, le mode Autonome permet aux IA de conserver leurs propres fiches au cours d’un travail autorisé. Les modes Assisté et Manuel sont disponibles dans Mémoire. Tu choisis les versions de tes notes personnelles accessibles aux outils. L’état et le journal restent dans NEXUS.
- **Dot V5.** Bilans des projets, des attentes et des dernières réponses, questions de suivi, profils Travail, Maison et Gaming, contrôle des ressources, plafonds et réglages mobiles. L’essai de dictée affiche la transcription et le vocabulaire personnel aide à reconnaître les noms. Les compagnons restent au protocole 4.
- **Accords et quotas.** Dot démarre en Observation sur une installation neuve. Astra demande une confirmation pour chaque question. Un ancien choix permanent d’Astra ou du mode expert est conservé à part et désactivé. Les autres préférences sont reprises. Les nouvelles autorisations mobiles et la bascule automatique des questions programmées vers le cloud sont désactivées au départ.

**Pour mettre à jour**, enregistre tes brouillons et termine les appels et travaux en cours. Utilise le bouton habituel, puis actualise les onglets ouverts. Aucune réinstallation de T3, aucun téléchargement de modèle, aucun import ni ouverture automatique de coffre. Ouvre **Projets → Relier à Obsidian** quand tu veux essayer. Voir [Obsidian](OBSIDIAN.md) et [Dot](DOT.md).

## 1.23.1 (18/12/2026) — Un guide court pour reprendre NEXUS

- **Moins de lecture au démarrage.** Pour le projet NEXUS sans configuration personnalisée, seul le guide court est systématique. Le README, cet historique et la référence technique restent accessibles à la demande.
- **Consignes communes.** Codex, Claude Code et Gemini disposent des mêmes repères. Les commandes et exemples du guide précédent se trouvent dans `REFERENCE-IA.md`.
- **Tes choix restent en place.** Les autres projets et les contextes personnalisés sont conservés. Si ta fiche impose le README, passe-le sur « Sur demande » dans Projets pour adopter le guide court. Aucune règle personnelle n’est modifiée. T3 reste à la même version.

## 1.23.0 (18/12/2026) — Dot et quotas GPT dans NEXUS

- **Mon assistant** ouvre Dot pour discuter, préparer un bilan et retrouver des échanges. Pour commencer sans interroger un modèle, écris « Fais le point » dans la discussion générale.
- **GPT via Codex** utilise la connexion ChatGPT et refuse les clés d’API. En hybride, Dot privilégie le PC quand le quota descend à 25 % ou moins. À 20 % ou moins, ou si le quota est inconnu, il ne lance plus de nouvelle question GPT. Les modèles disponibles dépendent du compte et de ce qui est installé sur le PC.
- **Jauges Codex et Gemini** dans l’accueil, la file, l’Atelier T3 et la commande `nexus quota`. Chaque compte affiche les périodes qu’il fournit. Les lectures sont regroupées pendant 90 secondes.
- **Voix et modèles locaux facultatifs** avec Ollama, un moteur de secours sur processeur, Whisper et Piper. Les sources des compagnons Windows et iPhone sont incluses. Le guide `DOT.md` décrit les installations séparées et la signature iOS.
- **Autorisations**. Dot démarre en Observation sur une installation neuve. L’accès distant, les notifications, l’agenda, le courrier et l’apprentissage restent désactivés au départ. Les tâches automatiques, les avis et les actions demandent les droits correspondants. Une coordination dans T3 nécessite une confirmation sur le PC.
- **Corrections**. La file affiche un rang cohérent même lorsqu’elle avance pendant la lecture de T3. Dot ouvre la réponse d’une mission immédiate même si l’interface reçoit une actualisation en même temps. Le diagnostic reconnaît Codex seul pour Dot.

**Après la mise à jour**, conserve tes réglages et tes données. Aucune réinstallation de T3 n’est nécessaire. Les fonctions facultatives ne téléchargent aucun modèle au démarrage. Pour garder une discussion sur la machine, choisis Confidentiel avant le premier message avec un moteur local disponible.

## 1.22.3 (15/12/2026) : plus de jeu qui passe en arrière-plan (alt-tab) à cause d’Antigravity

- **Fin des « alt-tab » fantômes en plein écran** : environ toutes les 16 minutes, une fenêtre Windows Terminal s’ouvrait une demi-seconde et faisait passer le jeu (ou toute application plein écran) en arrière-plan. Cause : la jauge de quota Gemini appelle `agy usage`, et `agy` lançait alors en douce sa vérification de mise à jour, qui ouvrait une vraie console. NEXUS lance désormais ses appels automatiques à `agy` (jauge de quota, détection de la version) avec `AGY_CLI_DISABLE_AUTO_UPDATE=true`. Les demandes que tu fais à Gemini gardent la mise à jour automatique d’`agy`.
- Cette version contient aussi la 1.22.2 (mémoire projet élargie, journal filtrable, historique d’état), qui n’avait pas eu de release à part.

## 1.22.2 (15/12/2026) : mémoire projet élargie, journal filtrable et historique d’état dans l’interface

- **État du projet plus spacieux et sans troncature silencieuse** : plafond porté de 2 000 caractères / 25 lignes à **4 000 caractères et 40 lignes**, validé dès l’écriture (serveur, CLI et interface partagent désormais la même source de vérité).
- **En-tête donné aux IA enrichi et aligné** : inclut la **date de mise à jour** de l’état, un **aperçu condensé des 3 dernières entrées du journal**, la mention des **réponses gardées** lorsqu’il y en a, ainsi qu’une boîte à outils `nexus.mjs` unifiée entre l’Atelier T3 et `nexus ici`.
- **Journal filtrable et paginé** : recherche insensible aux accents et pagination via `GET /api/projects/:id/state?q=&limit=`, commande CLI `nexus projet journal <id> [--n 20|all] [--chercher "<mot>"]`, commande `nexus projet reponses <id> [--lire <nom>]`, et champ *Filtrer le journal* + bouton *Afficher plus* dans la fiche projet.
- **Fraîcheur de l’état dans les fils longs** : si `etat.md` évolue ailleurs pendant un fil, NEXUS prévient l’IA par une note discrète d’une ligne au tour suivant.
- **Confort dans l’interface** : compteur **caractères + lignes** en direct dans la fiche projet et dans le tiroir *État & Journal* de l’Atelier T3, plus un panneau **Historique** dans la fiche projet pour parcourir les 20 anciennes sauvegardes de l’état et en recharger une dans l’éditeur en 1 clic.

## 1.22.1 (15/12/2026) : mode « Lot » dans Aperçu, copie des paquets d’images par Ctrl+V et barre T3 responsive

- **Mode « Lot » dans le panneau Aperçu** (`nexus presenter --lot <ID>` ou bouton **« Dans Aperçu (T3) »** depuis la page Lots) : affiche la consigne copiable en 1 clic, chaque paquet (`lot-01`, `lot-02`…), les cases « Envoyé » synchronisées et le dépôt de la réponse Gemini sans quitter l’Atelier T3.
- **Copier les paquets d’images dans le presse-papiers Windows (`Ctrl+V`)** : dans Aperçu et dans la page Lots, un bouton **« Copier les N images »** place directement les fichiers du paquet dans le presse-papiers Windows (`CF_HDROP`) — il suffit ensuite de faire **`Ctrl+V`** dans l’appli Gemini pour joindre toutes les images d’un coup, plus un bouton pour ouvrir directement le sous-dossier du paquet.
- **Barre de l’Atelier T3 responsive** : le bouton **Aperçu** passe automatiquement à l’icône œil seule sous 1280 px (et les autres boutons en icônes sous 1080 px) pour éviter tout chevauchement en réduisant la fenêtre.

## 1.22.0 (15/12/2026) : panneau « Aperçu » (IA → Humain), explorateur maison et T3 sans fenêtres terminal

- **Panneau « Aperçu » à droite de l’Atelier T3** (`F10` ou bouton **Aperçu** dans la barre) : un espace confortable et redimensionnable (mode Normal, Large, Plein écran ou Nouvel onglet) où tes IA peuvent pousser de longs rapports, schémas ou visuels sans encombrer le chat.
  - **Rapports Markdown enrichis** : sommaire automatique cliquable, encadrés (`[!NOTE]`, `[!WARNING]`…), checklists, tableaux à défilement horizontal, recherche interne, diagrammes **Mermaid** et graphiques **Chart.js** embarqués hors-ligne (adaptés aux thèmes Clair et Sombre).
  - **Visuels HTML interactifs isolés** : servis directement par NEXUS dans une iframe isolée (aucune erreur de connexion locale, scripts et graphiques actifs sans accès réseau ni API).
  - **SVG & Images** avec zoom et choix de fond, plus glisser-déposer pour ouvrir tes propres fichiers.
  - **Temps réel & discrétion** : pastille de nouveautés + notification cliquable par défaut, avec bouton **« Auto »** pour ouvrir le panneau automatiquement à l’arrivée d’un contenu.
  - **Annoter & Enregistrer** : bouton **Annoter** (capture la sélection, enregistre la note pour les IA ou la copie prête pour T3) et menu discret **Enregistrer** (télécharger, garder dans le projet, copier mis en forme, imprimer/PDF).
- **Explorateur maison dans Projets** : carte *Documents & Explorateur* pour chaque projet local (aperçus associés, documents enregistrés et navigation en lecture seule dans le dossier du projet — secrets et images privées exclus — avec envoi en 1 clic dans l’Aperçu de T3).
- **Outil IA `nexus presenter`** : `node outils/nexus.mjs presenter --titre "…" --fichier <f>` (ou `--stdin`), `apercu liste`, `apercu notes <id>`.
- **Atelier T3 sans fenêtres terminal sous Windows** : T3 est désormais lancé sous `conhost.exe --headless`, ce qui évite les ouvertures de fenêtres console par-dessus les applications ou jeux plein écran.

## 1.21.1 (15/12/2026) : stabilité de l’Atelier T3 et détection des outils sous forte charge

- **Atelier T3 plus léger et plus stable** : NEXUS lit désormais la liste des fils directement dans la base de T3 en lecture seule (~1 ms), sans lancer plusieurs processus `t3.exe` toutes les 15 s ni saturer la base SQLite. Repli automatique sur la commande CLI si une future version de T3 change son format.
- **Moins de fausses déconnexions** : la sonde de vie de T3 tolère un ralentissement passager (délai porté à 8 s, 2 échecs consécutifs avant alerte), la fermeture vérifie le processus plus vite (`tasklist`), et un simple ralentissement affiche « T3 occupé… » dans la barre au lieu de masquer ta conversation.
- **Antigravity (`agy`) et Claude Code** : délai de détection porté à 12 s ; un dépassement de délai ponctuel (PC très chargé) ne les marque plus « Absent » pendant 10 minutes.

## 1.21.0 (14/12/2026) : bouton « Mettre à jour », mode d'emploi pour ton IA, nouveau logo

- **Bouton « Mettre à jour »** : quand une version sort, un bandeau le dit en haut de la page, avec les nouveautés. Un clic (puis une confirmation) : NEXUS se met à jour et redémarre tout seul. Si la nouvelle version ne démarrait pas, il revient seul à l'ancienne. « Vérifier » en bas du menu pour regarder tout de suite. Pas pendant qu'une IA répond ou qu'une image se crée ; jamais si tu as modifié des fichiers de NEXUS toi-même. Cette fois-ci, la mise à jour se fait encore à la main (« mets NEXUS à jour » à ton IA) : le bouton sert à partir de la suivante.
- **`GUIDE-IA.md`** : le mode d'emploi de NEXUS pour ton IA (mémoire des projets, déléguer à Gemini, lui faire créer des fichiers, quota, API). Dis-lui « lis GUIDE-IA.md ». `nexus ici` le signale.
- Outils : `demander.mjs --dossier` (le dossier où Gemini peut écrire ; l'écriture est refusée sans lui) et `nexus fil tour --modifier` (un tour où l'IA modifie les fichiers du projet).
- Accueil : les fils T3 « Clos » n'y apparaissent plus ; les fils « Reportés » ont leur petite section, avec leur heure de retour.
- Nouveau logo (le « N » et son point bleu), aussi dans l'onglet du navigateur.

## 1.20.0 (13/12/2026) : style « Soft UI », clair et sombre

- Nouveau style en relief, avec un bouton Clair / Sombre en haut de page et dans la barre de l’Atelier. Au premier lancement : le thème de Windows.
- L’Atelier T3 suit le thème de NEXUS, sauf si tu as choisi un autre thème dans T3.
- Accueil : jauge du quota de Gemini (5 h ou 7 jours), affichée seulement quand le quota est lu.

## 1.19.0 (13/12/2026) : première version partagée

- Marche avec une seule IA (Claude Code ou Antigravity), sans carte graphique particulière.
- IA locale : la liste suit les modèles installés dans Ollama.
- Images : ComfyUI seul suffit, avec tes recettes dans `data\recettes`. Les outils de retouche apparaissent quand leurs modèles sont là.
- Limites de mémoire calculées selon la carte et le PC.
- Atelier T3 Code 0.1.16 (facultatif).
