# Obsidian dans NEXUS

> **Mise à jour particulière · Dot 1.25.2-mac.alpha.1.** Le bouton « Mettre à jour » ou le remplacement de l’application installe le code. **Pour valider les réponses T3 par raccourci, relance le setup Dot hors appel avec tes options et les droits souhaités, puis recharge l’extension Edge Dot 1.3.0 et NEXUS.** Si tu utilises une copie, mets aussi son dossier à jour. Pour une première installation, la configuration de Dot reste nécessaire. Lis [SETUP-DOT.md](SETUP-DOT.md) avant toute activation. Le parcours classique reste disponible.
>
> Ouvre **Configurer Dot · 1.25** dans NEXUS pour les étapes, le texte à donner à ton IA et le [guide de Dot](dot-hub/GUIDE-DOT.md). Les notes de projet, le profil Antigravity, les connecteurs et l’extension Edge se règlent séparément.

**[Ouvrir le guide interactif](http://127.0.0.1:4242/guide-obsidian.html)** · [Version hors ligne](public/guide-obsidian.html)

Dans NEXUS, ouvre **Obsidian → Guide** pour suivre les étapes à côté de tes notes. Sur un petit écran, cherche le **?** près de **Coffre**. La simulation « Garder en note » utilise un exemple fictif.

| Je veux… | Par où commencer |
| --- | --- |
| [Garder un rapport](public/guide-obsidian.html#debut) | Dans l’Atelier T3 du projet, **F10 → Aperçus → Garder en note** |
| [Créer un lien](public/guide-obsidian.html#liens) | Dans une note, **Modifier → Lien**, puis **Enregistrer → Carte** |
| [Réutiliser un extrait](public/guide-obsidian.html#atelier) | Sélectionne le texte en lecture et clique sur **Vers T3** |
| [Vérifier ce que les IA peuvent lire](public/guide-obsidian.html#ia) | Ouvre **Références IA → Relire** |
| [Ouvrir les fichiers dans l’application](public/guide-obsidian.html#coffre) | **Coffre → Copier le chemin → Gestionnaire de coffres** |
| [Retrouver un bouton ou un brouillon](public/guide-obsidian.html#aide) | Consulte le dépannage par symptôme |

## Ton premier essai sans T3

Si tu vois déjà tes notes, garde le coffre actuel. Un **coffre** est le dossier qui contient les fichiers Markdown de tes notes. L’application Obsidian et son extension sont facultatives.

1. Dans la vue **Obsidian** de NEXUS, vérifie le projet. Clique sur l’icône **Nouvelle note** près de **Notes**.
2. Saisis **Réglage du micro** comme titre. Laisse le dossier vide et écris « Faire une prise de dix secondes et l’écouter au casque. » Clique sur **Créer dans Obsidian**.
3. Crée une autre note intitulée **Essai micro** avec le texte « J’ai placé le micro à 15 cm. Voir [[Réglage du micro]]. »
4. Dans **Essai micro**, clique sur le lien **Réglage du micro**, puis sur **Carte**. Les deux notes doivent être reliées. Pour revenir au texte, choisis **Lecture**.

> **Non partagée** signifie que les outils de mémoire IA ne voient pas ta note. Tu peux la retrouver avec **⌘K** dans NEXUS.

## Si le projet n’est pas encore relié

1. Sur le Mac de NEXUS, choisis **Projets → Relier à Obsidian** sur le projet voulu, ou **Obsidian → Configurer le coffre**.
2. Pour le premier projet, choisis un dossier local vide ou à créer, hors du code, des données de NEXUS et des projets. Pour les suivants, vérifie le coffre indiqué et clique sur **Relier ce projet**.
3. Pour utiliser aussi l’application, clique sur **Coffre → Copier le chemin**, puis sur **Gestionnaire de coffres**. Choisis **Ouvrir un dossier comme coffre** et sélectionne ce chemin. Le mode restreint suffit. Le bouton **Obsidian** d’une note ouvre ensuite son fichier.

Sur une nouvelle installation ou après une mise à jour, aucun projet n’est relié automatiquement. NEXUS n’importe aucun coffre existant. Les projets distants, ceux en lecture seule et ceux qui ont un contrôle de confidentialité particulier sont exclus de la première liaison. Un même coffre est réservé à une seule installation NEXUS. Deux personnes qui ont chacune leur Mac peuvent chacune choisir un coffre local. Une installation commune ne sépare pas les utilisateurs en comptes distincts.

## Quelle information ranger où ?

| Besoin | Où la garder | Exemple |
| --- | --- | --- |
| Reprendre le travail | État du projet dans NEXUS | « Réglage choisi. Prochaine étape, enregistrer la voix. » |
| Retrouver la chronologie | Journal NEXUS | « Vendredi, essai de deux distances. » |
| Réutiliser une méthode | Note Obsidian | « Comment régler le gain de ce micro sans saturation. » |

**Vers Obsidian** depuis l’état, le journal ou une réponse gardée prépare une copie ponctuelle. Le menu **… → Consigner au journal** d’une note permet de relire et d’ajouter une entrée. Les changements ultérieurs de la note restent dans le coffre.

## Les IA et tes notes

Sur un projet que tu viens de relier, **Autonome** est le mode initial. Clique sur **Mémoire** dans la vue Obsidian pour changer ce choix ou consulter les dernières opérations.

| Mode | Ce que les outils IA permettent |
| --- | --- |
| Autonome | Pendant un travail autorisé, une IA peut décider de retenir une méthode, une décision ou un piège reproductible. Elle crée et complète ses fiches dans `Mémoire IA`. Un doute ou une intervention de ta part impose une relecture. |
| Assisté | Chaque ajout passe dans **À relire** pour acceptation ou refus. |
| Manuel | Les IA peuvent consulter les versions partagées. Seul l’utilisateur crée ou modifie les notes. |

Les IA qui reçoivent le contexte d’un nouveau travail disposent d’instructions et d’outils sur demande. Les fils déjà ouverts peuvent nécessiter une nouvelle lecture de `nexus ici`. Le mode Autonome ne lance aucune IA en arrière-plan. Une IA peut choisir de ne rien conserver.

- Une note écrite par toi reste privée pour ces outils. **… → Partager une version** ajoute une copie du fichier aux **Références IA** du projet. Relis le texte, y compris les propriétés de la note, avant de partager.
- Si tu modifies une note partagée, l’ancienne copie est signalée comme dépassée. Les IA ne lisent pas les nouveaux passages tant que tu ne renouvelles pas le partage. Si le fichier disparaît, la lecture est suspendue. Si tu modifies une fiche IA, les ajouts automatiques s’arrêtent sur cette fiche.
- **Références IA → Retirer** retire l’accès pour les prochaines demandes. Les copies locales, les historiques et ce qu’un fil a déjà reçu subsistent. Pour suspendre tout un projet, utilise **Projets → Réglages Obsidian → Déconnecter ce projet**.
- Les restrictions limitent les outils de NEXUS. Un programme local qui a accès au disque conserve les droits de ton compte macOS. Un passage demandé par un modèle distant peut être traité chez son fournisseur. Garde les secrets et les informations sensibles hors des fiches partagées.

## Revenir au travail

- **⌘K** recherche aussi les notes. Les onglets, les liens, les notes qui se citent et la carte aident à naviguer. Pour modifier la même note dans deux applications, enregistre d’abord ta saisie dans l’une. Si elle a changé ailleurs, NEXUS garde le brouillon et propose une comparaison ou une copie.
- **Vers T3** prépare la sélection ou la note dans un tiroir. Relis le projet, le texte et l’option de contexte, décochée au départ. **Insérer dans le brouillon** ajoute le texte à un brouillon du même projet. Dans un fil existant, utilise **Copier**, puis colle le passage. Tu gardes la main sur l’envoi.
- Un aperçu sans projet demande un classement explicite. Pour un visuel, confirme la copie des pièces jointes. Les images prises en charge sont conservées dans `Fichiers`. Les sources HTML et SVG sont copiées en texte. Les lots restent dans Aperçus. Les notes trop grandes pour l’éditeur (128 Kio) restent consultables dans Obsidian.
- Pour retrouver le panneau habituel, coche **Garder l’ancien panneau Aperçu dans ce navigateur** dans les réglages Obsidian. Les notes restent accessibles en pleine page.

## Panneau facultatif dans l’application Obsidian

Ce module de bureau peut afficher l’état et le journal, indiquer la note active ou préparer un passage sélectionné dans **À relire**. La liaison concerne un seul projet. Le suivi est désactivé au départ.

1. Un module tiers dispose des droits de l’application. Si tu souhaites l’utiliser, vérifie les [sources de NEXUS · Atelier](extensions/nexus-atelier). Copie le dossier `nexus-atelier` avec ses trois fichiers dans `.obsidian/plugins/` du coffre choisi. Active le module dans Obsidian uniquement si tu lui fais confiance.
2. Ouvre la vue **Obsidian** de NEXUS, puis **… → Extension facultative → Créer un code**. Dans le panneau NEXUS d’Obsidian, renseigne le port affiché et le code à usage unique, valable deux minutes.
3. En mode édition, sélectionne un passage enregistré et choisis **Préparer le passage sélectionné**. Retrouve-le dans **À relire**. L’association expire au bout de douze heures ou à l’arrêt de NEXUS. **Déconnecter ce panneau** supprime les passages temporaires en attente.

## Sauvegarde et retour en arrière

Avant une mise à jour, termine les appels et les travaux en cours et enregistre tes brouillons. Sauvegarde ensemble le coffre entier (dossiers cachés compris) et le dossier de données de NEXUS, avec notamment `.local/obsidian`, les aperçus et les fiches de projets. Les copies de versions de l’éditeur complètent cette sauvegarde.

Pour un problème limité aux notes, déconnecte le projet dans NEXUS. La reconnexion au même projet reprend le mode et les partages précédents. Si le coffre a été déplacé ou le registre endommagé, remets le dossier à sa place ou compare une sauvegarde dans un dossier séparé. Évite de remplacer isolément un registre. L’état, le journal et l’Atelier restent disponibles sans le coffre.

Une version antérieure de NEXUS ignore les notes. Tu peux continuer à les lire dans Obsidian. Garde les originaux épinglés dans Aperçus et conserve les données récentes en cas de retour à une version précédente du code.
