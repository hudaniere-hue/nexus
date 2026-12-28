# Livrables

**Livrables** remplace Aperçu. C’est le même lecteur dans le menu principal et à côté d’un fil T3. Il reste accessible sans T3, sans IA locale et sans coffre Obsidian.

## Essayer en trois minutes

Dans une copie des sources, exécute `npm run essai` et ouvre l’adresse indiquée dans le terminal. La mention **Démo locale** apparaît dans le titre.

1. Le rapport fictif de la médiathèque est ouvert en V2. Clique sur **Comparer** et repère le nouveau budget de 1 800 €. Quitte la comparaison.
2. Ouvre **Annoter**. Une remarque de la V1 a suivi le passage « Confirmer le budget ». Ajoute une autre remarque, ou marque la première comme traitée.
3. Choisis **Préparer la correction**. Relis le message, modifie-le puis place-le dans le fil. Le bouton de préparation n’envoie rien. La démo bloque aussi les lancements.
4. Appuie sur **F10** pour retrouver le document. Ouvre le menu **Enregistrer et exporter** (**Actions** dans un lecteur étroit), puis **Fiche de décision**. Ajoute les raisons de ton choix. La note privée contient un lien vers la version retenue.
5. Le même menu permet d’**Exporter avec les annotations**. Le fichier HTML s’ouvre hors ligne.

Arrête le serveur avec Ctrl+C dans sa fenêtre. Les documents, le projet et le coffre de l’exemple sont conservés à côté du dossier du code. Un autre port se choisit par exemple avec `npm run essai -- 56238`. La démo se limite aux parcours de lecture, d’annotation et de décision. Elle ne sert ni de configuration ni de mise à jour de l’instance habituelle.

## Retrouver un résultat

| Point de départ | Action | Résultat |
| --- | --- | --- |
| Échanges IA | **Ouvrir dans Livrables** sous la réponse | Conserve la réponse ou le fichier texte choisi. Le lien sous le titre ramène au message. |
| Mission, Duel ou Relais | Choisis le résultat A ou B | Garde le bon côté de l’exécution. L’historique permet aussi de retrouver une sortie archivée. |
| Fil NEXUS ou Atelier T3 | **F10**, puis **Dernière réponse** si nécessaire | Ouvre les documents de ce fil. La dernière réponse vérifiable est récupérée à la demande. |
| Projets | **Documents**, puis **Dans Livrables** | Ouvre le fichier choisi ou retrouve sa copie avec les remarques conservées. |
| Menu principal | **Livrables** | Cherche par titre, auteur ou fichier. Choisis un projet et un état. La liste montre la dernière version de chaque document. |
| Fichier local | Bouton d’import du lecteur | Crée une copie. Utilise **Classer dans un projet** pour ranger un import sans projet. |

Le filtre **Ce fil** évite les documents d’une autre conversation. **Ce projet** réunit ses différents fils. **Tous** élargit la recherche. Un lien partagé vers une version désigne son identifiant sur l’instance NEXUS, il ne rend rien public.

Un document n’est marqué lu qu’après son affichage. Dans l’Atelier, l’option **Auto** ouvre un nouveau résultat compatible quand la lecture ne perturbe ni une annotation, ni une comparaison, ni une boîte de dialogue. Ce réglage d’affichage est indépendant du mode Autonome des fiches IA.

## Corriger sans perdre l’ancienne version

- Sélectionne un extrait ou délimite une zone, puis saisis une remarque. Une remarque générale peut aussi rester sans ancre.
- **Préparer les corrections** regroupe les remarques ouvertes choisies. Relis le texte, puis insère-le dans le bon fil ou copie-le. Le texte en cours dans un autre fil reste séparé.
- **Nouvelle version** accepte du texte, un fichier ou la dernière réponse du fil. Un fichier issu d’un projet peut être relu à son emplacement d’origine. Le contenu de chaque version précédente reste disponible.
- Les remarques ouvertes sont reprises par défaut. Un extrait absent, ambigu ou une zone graphique est signalé **à replacer**. Une remarque traitée reste dans sa version. Les lots ne sont pas révisables.
- **Comparer** présente les changements textuels, les passages inchangés repliables ou les deux rendus. Les documents très volumineux ont une comparaison limitée, signalée à l’écran.
- **Valider** choisit une seule version de référence. Une nouvelle révision ne retire pas ce choix. En cas de conflit entre deux fenêtres, relis la version actuelle avant de confirmer à nouveau.
- Un original encore référencé par une note, une version validée ou la source d’une autre révision reste protégé contre la suppression. Les documents annotés, épinglés, conservés ou versionnés échappent au nettoyage automatique des aperçus récents.

## Choisir ce qu’on conserve

**Garder dans le projet** crée une copie du fichier. Deux copies de même nom reçoivent des noms distincts. **Copier le lien** pointe vers cette version. **Télécharger le fichier** récupère l’original. **Exporter avec les annotations** fabrique un HTML autonome qui conserve le rendu et les remarques. Les scripts arbitraires ne sont pas exécutés dans cet export. Un graphique indisponible y garde sa source.

Dans ce menu, **Garder en note** archive la version dans le coffre relié. **Fiche de décision** ouvre un formulaire éditable avec le choix, les options, les raisons, les conséquences et la source. Une décision peut rester privée, y compris si l’écriture des fiches IA est en **Autonome**. Pour le partage et les trois modes, voir [Obsidian](OBSIDIAN.md).

## Formats et limites

Le texte, le code, Markdown, HTML et SVG sont limités à 4 Mio. Les images PNG, JPEG, GIF et WebP acceptent 15 Mio. Les diagrammes Mermaid et graphiques Chart.js utilisent les bibliothèques locales du lecteur. Le HTML est affiché dans un cadre isolé. Pour une page HTML, une zone désigne la partie visible du cadre. La conversion SVG vers PNG du coffre est facultative et réservée aux dessins autonomes compatibles.

La lecture d’une réponse T3 vérifie le projet, le fil et l’environnement. Un état incomplet ne suffit pas pour autoriser une relance silencieuse. Avec le client standard, utilise la copie ou un nouveau brouillon reconnu. Une insertion est limitée à 48 000 caractères, contexte compris. Si le résultat est incertain, vérifie le brouillon avant toute nouvelle tentative.

## Utilisation par une IA

```powershell
node outils/nexus.mjs presenter --projet mon-projet --titre "Étude" --fichier etude.md
node outils/nexus.mjs apercu liste --projet mon-projet
node outils/nexus.mjs apercu notes <id-version>
node outils/nexus.mjs presenter --projet mon-projet --titre "Étude" --fichier etude-v2.md --parent <id-version>
```

Remplace les valeurs d’exemple, notamment `<id-version>`, par celles renvoyées par la première commande. Pour rattacher une publication à une source connue, renseigne `--origine nexus` ou `--origine t3`, `--fil` et les identifiants disponibles parmi `--tour`, `--message`, `--cote`, `--piece`, `--environnement` et `--projet-t3`. Un nom de fichier ou un titre identique ne suffit pas pour associer deux travaux. Les commandes historiques `apercu` restent disponibles.
