# Dot sur iPhone

Dot ouvre la discussion générale de NEXUS, par écrit ou avec le microphone de l’iPhone et les voix du PC. L’application SwiftUI vise iOS 17 ou ultérieur. Le dépôt ne contient aucun compte, certificat, service de relais ou clé d’API.

## Produire et tester le paquet

Le dossier `compagnons/iphone` contient les sources de Dot 4.0 (2), le schéma partagé, les tests et les scripts de compilation. Aucun compte de signature ni workflow GitHub Actions n’est inclus. Utiliser une copie Git propre du dépôt et ouvrir un terminal dans ce dossier sur Mac.

1. Sélectionner Xcode. L’environnement validé est Xcode 27.2 avec le SDK iOS 27.2. Lancer `bash ci/build.sh` pour compiler la version Release à destination d’un iPhone, vérifier le binaire arm64 et produire `Build/export/Dot.ipa` sans signature. Ce script utilise Git pour noter la révision.
2. Depuis `Build/export`, vérifier les empreintes avec `shasum -a 256 -c SHA256SUMS`. Pour valider le paquet indépendamment depuis le dossier du projet iPhone, utiliser `python3 ci/verify.py Build/export/Dot.ipa --check-report "$(git rev-parse HEAD)"`.
3. Pour les essais facultatifs avec le simulateur iPhone 17 sous iOS 27.2, lancer `bash ci/simulator.sh` depuis le dossier du projet. Les données, le micro, les réponses et le lecteur sont simulés. Le fonctionnement écran verrouillé et la qualité audio demandent un essai sur appareil.

Pour utiliser l’app directement sur un Mac avec l’iPhone branché, suivre la section sur Xcode plus bas. Sur Windows, il faut disposer au préalable de son propre paquet compilé pour iPhone. Garder les certificats, les identifiants et les données de l’appareil hors du dépôt.

## Installer depuis Windows

1. Suivre la [procédure officielle d’AltStore Classic pour Windows](https://faq.altstore.io/altstore-classic/how-to-install-altstore-windows). Brancher l’iPhone déverrouillé au PC en USB, accepter la confiance puis installer AltStore depuis le menu d’AltServer. Saisir soi-même son compte Apple dans l’outil. Suivre les demandes de confiance du profil et de mode développeur de l’iPhone.
2. Sur l’iPhone, enregistrer `Dot.ipa` dans Fichiers, par transfert privé depuis son PC. Dans AltStore Classic, ouvrir **My Apps → +**, sélectionner l’IPA et attendre la fin de la signature et de l’installation. Ne jamais déposer l’IPA ou les sources sur un hébergeur public.
3. Avec [une équipe personnelle gratuite](https://developer.apple.com/help/account/basics/about-your-developer-account/), prévoir le renouvellement avant sept jours. Vérifier **Refresh All** puis rouvrir Dot avec [AltServer accessible](https://faq.altstore.io/altstore-classic/altserver) en USB ou sur le même Wi-Fi. Les signatures d’AltStore et de Dot sont toutes deux à surveiller.

## Autre possibilité sur son propre Mac

1. Sur un Mac avec Xcode, ouvrir `Dot.xcodeproj`. Sélectionner la cible **Dot** et son équipe de signature dans **Signing & Capabilities**. Choisir un identifiant d’application personnel si le nom proposé est indisponible. Garder la capacité audio en arrière-plan.
2. Pour une première vérification du code et des ressources, une compilation sans signature est possible depuis le répertoire où se trouve ce guide.
3. Pour l’appel réel, connecter son iPhone, le sélectionner dans Xcode, lancer l’application signée et autoriser le microphone au premier appel.

```sh
xcodebuild -project Dot.xcodeproj -scheme Dot -configuration Debug -destination 'generic/platform=iOS' -derivedDataPath ./Build CODE_SIGNING_ALLOWED=NO build
```

Le projet utilise [la catégorie audio playAndRecord](https://developer.apple.com/documentation/avfaudio/avaudiosession/category-swift.struct/playandrecord) et [le mode audio en arrière-plan](https://developer.apple.com/documentation/xcode/configuring-background-execution-modes). Le fonctionnement réel dépend du téléphone, de l’état audio, des permissions, de la connexion Tailscale et de la disponibilité du PC.

## Premier essai conseillé

- Activer Tailscale avec le compte du propriétaire. Sur le PC avec le serveur Dot V4, vérifier **Réglages → Autorisations → Autoriser le chat et les appels via mon accès Tailscale existant**. Utiliser uniquement l’adresse HTTPS de son PC, de la forme `https://pc.reseau.ts.net`. Les chemins, les informations de connexion dans l’adresse et les redirections sont refusés. Essayer d’abord en Wi-Fi puis sur le réseau mobile.
- Choisir **Économie** sur le PC pour l’essai si l’on veut garder les réponses sur les modèles locaux. Un mode strictement local ou confidentiel coupe l’accès distant. Utiliser des phrases fictives.
- Se connecter et poser une question écrite. Vérifier la réponse, puis appeler volontairement et poser une question orale. Vérifier les voix Siwis et Tom.
- Verrouiller le téléphone pendant l’appel. Attendre une minute. Poser deux questions et vérifier la reprise de l’écoute. Déverrouiller, couper puis réactiver le microphone, interrompre une réponse et raccrocher. Vérifier que l’usage du micro s’arrête.
- Faire un essai au casque. Vérifier que le retrait du périphérique ou une interruption système met fin à l’appel. Une reprise volontaire est nécessaire après l’interruption. Si la connexion disparaît, le compagnon coupe l’appel après les échecs de contrôle. Aucune relance automatique.
- Vérifier les rappels avec une échéance générale non privée. Dans **Rappels sur cet iPhone**, lancer **Synchroniser**. Vérifier que l’alerte ne contient aucun texte de rappel. Contrôler ensuite **Retirer de cet iPhone**.

## Vie privée

Les segments de parole sont transmis au PC de l’utilisateur. Le PC conserve le texte du dialogue selon ses réglages et peut utiliser un compte distant pour la réponse. Aucune consultation des projets, des messages, du calendrier ou des réglages n’est disponible dans cette application. L’adresse du PC reste sur le téléphone après une connexion réussie. **Déconnecter** efface cette adresse et l’affichage du dernier échange.

Les notifications locales sont une copie ponctuelle des dates des prochains rappels généraux non privés, une occurrence par rappel, au maximum 32 dans les sept jours. Le PC ne peut pas retirer une échéance déjà copiée sur le téléphone. Après modification, retrait d’accès ou mise en pause, synchroniser à nouveau ou retirer la copie sur l’iPhone. Cette option est distincte du Web Push facultatif de la page Dot.
