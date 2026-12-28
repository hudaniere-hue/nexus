# Banc d’essai T3

Essaie une version de T3 avec NEXUS **et avec Dot**, sur de vrais programmes T3, sans compte IA ni donnée réelle. À lancer avant d’ajouter une version dans `server/t3-version.mjs`.

## Étanchéité

- Dossiers jetables, ports 5842 à 5950. Les ports 4242, 4770 et 4771 sont refusés par `banc.mjs`.
- Un faux agent (`agent-factice.mjs`) remplace Claude, Antigravity et Codex. Le profil utilisateur est factice : T3 ne trouve aucune connexion.
- T3 relit le PATH de Windows au démarrage. Il peut donc voir qu’un programme `claude` existe, mais pas ses identifiants.
- Aucun script ne ferme un processus qu’il n’a pas lancé.

## Préparer le labo

Le téléchargement demande l’accord de la personne (environ 190 Mo par version).

```powershell
$v = '0.1.19'; $d = "D:\labo-t3\t3-$v"
New-Item -ItemType Directory "$d\lanceur", "$d\home" | Out-Null; Set-Location "$d\lanceur"
npm init -y; npm install --ignore-scripts "t3@$v"
$env:T3CODE_HOME = "$d\home"; $env:T3CODE_TELEMETRY_ENABLED = 'false'; node node_modules\t3\bin\t3.mjs --version
Remove-Item Env:T3CODE_HOME
```

`T3CODE_HOME` doit viser le labo. Sans lui, T3 s’installe dans le dossier personnel.

## Les essais

| Script | Ce qu’il prouve | Durée |
| --- | --- | --- |
| `banc.mjs` | Même parcours NEXUS et Dot dans l’ancienne et la nouvelle version, relecture après transformation, commandes croisées, retour | 3 à 5 min |
| `parite-dot.mjs` | Dot reçoit la même chose de deux versions de NEXUS : au repos, accord en attente, T3 éteint | 1 min |
| `banc-dot.mjs` | Durée des commandes de Dot, réponse à une question à choix fermé | 1 min |
| `banc-atelier.mjs` | Atelier complet dans Chrome, à travers le relais | 1 min |
| `banc-bascule.mjs` | `basculer-t3.mjs` pour de vrai : `--scenario temoin`, `passage`, `echec` ou `occupe` | 1 à 2 min |

Pour l’Atelier dans une version autre que `T3_VERSION`, donner une base déjà à son format avec `--base <dossier userdata>`.

## Lire les résultats

- `INFO` et `CONSTAT` décrivent un comportement, sans juger.
- Un `ÉCHEC` accompagné de « délai imparti » sur une machine très chargée doit être rejoué au calme avant toute conclusion.
- `banc.mjs` pose les versions par jonctions, que T3 n’efface jamais. Seul `banc-bascule.mjs` montre l’effacement des anciennes versions.

## Ce que le banc ne montre pas

Le faux agent ne délègue jamais de travail. Une base utilisée contient des fils délégués et des sous-agents au repos : garder `tests/t3-base-reelle.test.mjs`, et essayer aussi la lecture d’une vraie base, sans la modifier.
