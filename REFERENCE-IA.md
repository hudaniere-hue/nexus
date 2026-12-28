# NEXUS : mode d'emploi pour l'IA

> **Mise à jour particulière · Dot 1.30.0-mac.alpha.1.** Le bouton « Mettre à jour » ou le remplacement de l’application installe le code. **Si Dot est déjà configuré, ferme-le avant la mise à jour puis rouvre-le.** Les mails et les alertes du téléphone sont facultatifs et se règlent ensuite. Pour une première installation, la configuration de Dot reste nécessaire. Lis [SETUP-DOT.md](SETUP-DOT.md) avant toute activation. Le parcours classique reste disponible.
>
> **IA chargée de la mise à jour**, préviens la personne même si le code est déjà à jour. Propose le setup séparé. Attends son accord pour les téléchargements, le partage avec Google de tous les projets (même privés), T3 et le redémarrage. Distingue dans ton bilan code installé, fonctions configurées, permissions accordées et essais réussis. Une version à jour ne prouve aucun de ces accès.

Tu es Codex, Claude Code ou Gemini par Antigravity sur le PC d'une personne qui a installé NEXUS. Ce guide dit comment t'en servir : mémoire des projets, délégation à Gemini (y compris pour créer des fichiers), file d'attente, pièges connus. Pour installer ou mettre à jour NEXUS, c'est `INSTALLER.md`.

Dans ce guide, `NEXUS` est le dossier de NEXUS et `nexus` veut dire `node "NEXUS\outils\nexus.mjs"`. NEXUS doit tourner (page http://127.0.0.1:4242). S'il ne répond pas, dis-le en une ligne et continue sans lui.

## 1. Ce qu'est NEXUS, vu de toi

- Un serveur local (Node.js, `127.0.0.1:4242`) qui lance **Claude Code** (`claude.exe`), **Gemini** (`agy.exe`, Antigravity) et, si elle est branchée, une **IA locale** (Ollama). Tout ce qu'il lance apparaît dans la page de la personne : elle voit ce que tu délègues.
- Une **mémoire par projet** : un état court (`etat.md`), un journal daté et des consignes. C'est à toi de la lire et de la tenir à jour : la personne ne fait pas ce secrétariat.
- Une **file d'attente** commune : deux Gemini à la fois au plus, dont un seul long (effort `high` ou plus) ; deux Claude à la fois. Une demande de trop attend son tour, elle n'échoue pas.
- Trois façons de lui parler : l'outil `outils/nexus.mjs` (le plus simple : conversations, mémoire, file), `outils/demander.mjs` (une demande ponctuelle, y compris faire écrire Gemini dans un dossier), l'API HTTP (tout le reste).

`nexus aide` donne la liste complète des commandes. Code de sortie 0 si tout a réussi, 1 sinon ; les réponses sortent sur la sortie standard.

## 2. Premiers réflexes

| Situation | Commande |
|---|---|
| Début d'un vrai travail dans un dossier | `nexus ici` : le projet du dossier, son état, ses consignes, les commandes utiles. « Hors projet NEXUS. » : continue sans insister. |
| « Où on en est ? » | `nexus accueil` (ce qui attend la personne, ce qui tourne, ses projets) |
| Avant de lancer du Gemini long | `nexus quota` (jauges 5 h et semaine) et `nexus file` |
| Retrouver un projet | `nexus projets` (id, nom, état en une ligne) |

Un dossier qui n'est pas encore un projet : propose à la personne de l'ajouter dans la page « Projets » (elle choisit aussi si les IA peuvent y modifier des fichiers).

## 3. La mémoire des projets

À la **fin d'une tâche importante** (pas à chaque échange) :

1. `nexus projet etat <id>` : relis l'état. La sortie donne sa **version**.
2. Réécris-le sans effacer les autres chantiers, sous la forme `## Où on en est` puis `## Prochaines étapes` (40 lignes, 4 000 caractères au plus) :
   `nexus projet etat <id> --ecrire - --version <version lue>` (le texte sur l'entrée standard).
   Refusé parce que l'état a changé entre-temps (une autre IA l'a écrit) : relis, fusionne, recommence. Ne force jamais.
3. Ajoute une entrée au journal : ce qui est fait, ce qui a été trouvé, ce qui reste, les pièges.
   `nexus projet consigner <id> --auteur "Claude" --texte "Fait : … | Trouvé : … | Reste : …"`

- Les IA lancées par NEXUS reçoivent l'**état**, les **consignes** et un aperçu du journal récent : l'état doit se suffire à lui-même.
- Passage effacé par erreur : `nexus projet versions <id>` (les 20 dernières versions).
- **Alerte de confidentialité** (un projet peut avoir un contrôle qui cherche, par exemple, des noms de personnes vivantes) : n'utilise **jamais** `--forcer` sans avoir montré le texte à la personne et reçu son accord.

Pour que tu suives ces règles dans tous ses projets, pas seulement dans le dossier de NEXUS, la personne peut ajouter `installation/REGLE-MEMOIRE.md` à ses consignes personnelles. Ne le fais qu'avec son accord, après lui avoir montré le texte.

## 4. Déléguer à Gemini

Pourquoi : Gemini a son propre quota (Antigravity), souvent large ; il fait bien la recherche, la relecture, les maquettes, les seconds avis. Toi, tu gardes la décision et la vérification.

### Quel chemin choisir

| Besoin | Chemin | Gemini écrit des fichiers ? |
|---|---|---|
| Un avis, une relecture, une recherche, une réponse | `nexus fil creer … --attendre` | non (lecture seule) |
| La suite d'une même conversation | `nexus fil tour <id> --texte "…" --attendre` | non |
| Un deuxième avis sur une conversation existante | `nexus fil avis <id> --agent agy --attendre` (`--relire` pour une relecture) | non |
| **Gemini crée ou modifie des fichiers dans un dossier** | `demander.mjs --mode accept-edits --dossier <chemin>`, ou l'API (section 4.3) | **oui**, dans ce dossier |
| Un tour d'écriture dans une conversation liée à un projet | `nexus fil tour <id> --modifier --texte "…" --attendre` | oui, un tour seulement |
| Une maquette ou un plan rendu en fichier, sans toucher au projet | `node NEXUS\outils\demander.mjs --agent agy --artefacts …` | dans son propre dossier ; NEXUS les rapporte à la fin |

### 4.1 Une question à Gemini (lecture seule)

```
nexus fil creer --projet <id> --agent agy --effort medium --titre "Relecture du plan" --question-fichier question.md --joindre plan.md notes.txt --attendre
```

- Sans `--modele` : `gemini-4-neon`. Autres modèles : `gemini-4-carbon`, `gemini-helium` (effort low à high ou xhigh), `gemini-pro-orchestrator…` (sans effort). `agy models` donne la liste à jour sur ce PC.
- Effort : `low` (rapide), `medium` (par défaut), `high` et plus (long, un seul à la fois dans la file). Sans délai donné, le temps laissé suit l'effort (5 min en low, 10 en medium, 20 en high…).
- `--projet <id>` : NEXUS ajoute l'état et les consignes du projet en tête, et ouvre le dossier du projet à Gemini **en lecture**. Il lit les fichiers lui-même : donne-lui des chemins, ne recopie pas leur contenu.
- Fichiers joints (`--joindre`, 10 au plus, 20 Mo) : copiés à part et ouverts en lecture. Préfère-les à un long texte collé. Au-delà de 20 000 caractères, NEXUS met de toute façon le surplus dans un fichier.
- Relancer la même commande dans les 24 h rend la conversation déjà créée au lieu d'en ouvrir une seconde (clé anti-doublon). Pour une vraie nouvelle conversation : `--cle <texte>`.
- Sans `--attendre`, l'outil rend l'id tout de suite ; plus tard : `nexus fil attendre <id>`, puis `nexus fil lire <id> --dernier`.
- `nexus fil reflexion <id>` montre la réflexion de Gemini pour sa dernière réponse (utile quand sa réponse surprend).

### 4.2 Écrire une bonne demande à Gemini

- Une tâche, un résultat attendu, un format de réponse. Dis-lui ce qu'il ne doit pas faire.
- Donne les chemins des fichiers à lire, et le dossier où écrire s'il doit écrire.
- Demande-lui de finir par la liste des fichiers créés ou modifiés : tu vérifies ensuite.
- **Il ne peut pas demander la permission.** Lancé par NEXUS, Gemini n'a pas de terminal où poser la question : toute commande hors de son bac à sable (installer un paquet, lancer un script, Drive, Gmail…) est refusée d'office et il s'arrête. NEXUS affiche alors une erreur qui l'explique. Donne-lui ce qu'il faut (fichiers joints, contexte) ou fais ces commandes toi-même.

### 4.3 Faire créer ou modifier des fichiers par Gemini

C'est le chemin à prendre pour lui confier un vrai travail d'écriture (une page, un script, une maquette dans le projet). Règles :

- **Accord de la personne d'abord**, pour cette tâche et ce dossier. Pour un projet qui compte, propose une sauvegarde avant (page Projets, « Snapshot »), ou vérifie que le dossier est sous Git et propre.
- Donne **toujours** le dossier où il travaille (`--dossier`, ou `cwd` dans l'API). Sans lui, Gemini écrirait dans le dossier de NEXUS ; `demander.mjs` refuse donc l'écriture sans `--dossier`.
- `mode: "accept-edits"` : il modifie les fichiers sans demander. `auto` n'existe pas pour Gemini (NEXUS le ramène à `accept-edits`). `--dangerously-skip-permissions` est bloqué par NEXUS, ne le cherche pas.
- `directAnswer: false` : sinon NEXUS lui ajoute la consigne « réponds directement, sans plan ni fichier ».
- Ensuite, **vérifie** : `git diff` ou lecture des fichiers, tests du projet. C'est toi qui dis à la personne si c'est bon.

Le plus simple, en une commande (la réponse de Gemini sort à la fin) :

```
node "NEXUS\outils\demander.mjs" --agent agy --mode accept-edits --dossier "C:\chemin\du\dossier" --effort medium --artefacts --question-fichier demande.md --attente 1800
```

- `--artefacts` retire la consigne « réponds directement, sans plan ni fichier ». `--modele gemini-4-carbon` pour changer de modèle, `--simulation` pour voir la commande sans rien lancer.

Par l'API (pour l'intégrer dans un script, ou donner le contexte d'un projet avec `projectId`), à écrire dans un fichier `.mjs` d'un dossier temporaire, puis `node gemini-ecrit.mjs "C:\chemin\du\dossier" demande.md` :

```js
// gemini-ecrit.mjs : confie à Gemini une tâche d'écriture dans un dossier, par NEXUS, et attend la fin.
import fs from 'node:fs';
const [cwd, demandeFichier] = process.argv.slice(2);
const B = 'http://127.0.0.1:4242';
const H = { 'Content-Type': 'application/json', 'X-Nexus-Client': 'claude-code' };
const r = await fetch(`${B}/api/run/mission`, { method: 'POST', headers: H, body: JSON.stringify({
  title: 'Gemini : tâche d’écriture',
  prompt: fs.readFileSync(demandeFichier, 'utf8'),
  agent: 'agy', nodeId: 'local', cwd, mode: 'accept-edits', directAnswer: false,
  effort: 'medium',              // model: 'gemini-4-carbon' pour changer de modèle ; projectId: '<id>' pour le contexte du projet
}) });
let run = await r.json();
if (!r.ok) { console.error(r.status, run.error || run); process.exit(1); }
console.error(`[NEXUS] demande ${run.id} lancée`);
while (!['success', 'error', 'cancelled', 'dry-run'].includes(run.status)) {
  await new Promise((s) => setTimeout(s, 5000));
  run = await (await fetch(`${B}/api/runs/${run.id}`)).json();
}
console.log(run.status, run.reason || '');
console.log(run.entries?.[0]?.stdout || run.entries?.[0]?.stderr || '');
process.exit(run.status === 'success' ? 0 : 1);
```

- `"dryRun": true` dans le corps : rien n'est lancé, NEXUS rend la commande exacte (utile pour vérifier le dossier et le mode).
- `status` vaut `queued` puis `running` pendant l'attente ; à la fin `success`, `error` ou `cancelled`. `reason` précise : `quota` (quota épuisé, avec l'heure de remise à zéro), `partial` (réponse coupée par le délai), `timeout`, `restart` (NEXUS a redémarré).
- Délai : `timeoutSec` (sinon il suit l'effort).
Dans une **conversation** rattachée à un projet de ce PC, un tour d'écriture se demande ainsi (un tour seulement, dans le dossier du projet ; jamais pendant un échange automatique ; refusé si le projet est réglé « édition : aucune ») :

```
nexus fil tour <id> --modifier --texte "…" --attendre
```

(API : `POST /api/threads/<id>/turn` avec `{ "target": "a", "text": "…", "mode": "accept-edits", "confirmEdit": true }`.)

### 4.4 Quota, file d'attente, pannes

- `nexus quota` avant un travail long. Sous 15 %, préviens la personne.
- **Quota épuisé** (erreur 429) : la file Gemini se met en pause jusqu'à l'heure de remise à zéro ; ce qui attend repartira seul. Si c'est urgent : `--agent claude`.
- Réponse coupée par le délai : dans une conversation, le bouton « Continuer la réponse » de la page (ou `POST /api/threads/<id>/turn` avec `{ "continuePartial": true }`) la reprend au même endroit.
- Gemini « absent » : `agy --version` dans un terminal neuf, sinon la personne doit se reconnecter (`agy login`).

## 5. Les autres IA de NEXUS

- **Claude par NEXUS** : `nexus fil creer --agent claude …`. `--accord` : chaque commande, téléchargement ou modification qu'il voudrait faire est demandé à la personne dans un panneau de la page (seul Claude sait faire ça).
- **IA locale** (si Ollama est branché) : `nexus local demander --question "…"`. Sans quota, rien ne sort du PC, mais **ses réponses sont à vérifier** (elle invente parfois noms, dates, citations). Une seule à la fois sur la carte graphique, refusée si une image se crée. Pas d'écriture de fichiers.
- **Deux IA dans une conversation** : `nexus fil avis <id> --agent claude|agy|local` ajoute une deuxième IA qui reçoit toute la conversation.

### Dot et Codex

`nexus quota` affiche les périodes connues de Gemini et de Codex (cache de 90 secondes) et le dernier relevé local de Claude Code. En JSON les champs Gemini restent à la racine, `codex` porte les jauges GPT et `claude` indique les valeurs restantes et l’heure de mesure (`measuredAt`). Une mesure Claude de 15 minutes ou plus est signalée par `stale`. Vérifie dans `/usage` en cas de doute. Une valeur indisponible ne donne aucune autorisation de dépense.

Pour le dialogue GPT, utiliser **Mon assistant** avec Codex connecté au compte ChatGPT. Les commandes de mission classiques gardent leurs propres agents. Vérifier les règles du projet avant de partager un contexte. Voir [DOT.md](DOT.md) pour les modes, l’autonomie et les droits. Le contrôle `GET /api/dot/status` ne lance aucune question. Une mise à jour attend la fin des réponses et des travaux de Dot.

## 6. L'Atelier T3 Code

Si la personne l'a installé, l'Atelier (onglet de la page NEXUS) est une discussion plus fluide avec terminal et demandes d'accord. Tu peux t'y trouver lancé. Ce guide y vaut pareil : `nexus ici` et la mémoire des projets marchent de la même façon. Si tes outils T3 proposent eux-mêmes de déléguer à une autre IA, tu peux t'en servir pour un travail suivi dans l'Atelier ; passe par NEXUS (sections 4.1 à 4.3) quand le travail doit apparaître dans la page et suivre la file d'attente et le quota de NEXUS.

- NEXUS pilote T3 **0.1.16** et **0.1.18**, selon la base de la personne : jamais `t3 update`. Une simple commande d’une version plus récente peut transformer cette base sans sauvegarde. Passage volontaire : [MISE-A-JOUR-T3.md](MISE-A-JOUR-T3.md).
- **[Livrables](LIVRABLES.md)** s’ouvre avec F10, depuis un échange ou dans l’Atelier. Présenter un document avec `nexus presenter --projet <id> --titre "Étude" --fichier rapport.md`. Pour une révision, ajouter `--parent <ap-id>` avec la dernière version du même projet. Les identifiants de fil, de tour et d’environnement doivent venir de la vraie source.
- `GET /api/recherche?q=…` cherche ensemble dans les fils T3, échanges IA, livrables et demandes passées.
- Les commandes `nexus apercu liste --projet <id>` et `nexus apercu notes <ap-id>` rendent les identifiants, les états et les remarques. Une annotation à replacer demande une vérification humaine.
- Les nouveaux fils suivent le réglage d’accord de T3 : « demande d’accord » après une installation. Ne change pas ce réglage sans la personne. Si le lancement n’est pas confirmé, vérifie le fil dans T3 avant tout nouvel essai. La préparation des corrections et des passages de notes ne déclenche aucun envoi.

## 7. Mettre NEXUS à jour

- Le plus simple pour la personne : le bouton « Mettre à jour » du bandeau en haut de la page (ou « Vérifier » en bas du menu). Il refuse pendant qu'une IA répond : si c'est toi qui tournes par NEXUS, termine d'abord.
- Par l'API : `GET /api/mise-a-jour` (état), `POST /api/mise-a-jour/verifier`, `POST /api/mise-a-jour/lancer` (NEXUS redémarre : ta connexion à NEXUS coupe quelques secondes). Seulement avec l'accord de la personne.
- Refusé pour « fichiers modifiés » : ne les écrase pas. Montre-les à la personne (`git status`, `git diff`) et suis la section « Mettre à jour » d'`INSTALLER.md`.
- Problème après une mise à jour : `data\logs\mise-a-jour.log` et `data\mise-a-jour.json` disent ce qui s'est passé (retour automatique compris).

## 8. L'API, en bref

Tout ce que fait la page passe par l'API ; les outils aussi.

- Adresse : `http://127.0.0.1:4242` (ou le port choisi). Aucune clé : NEXUS refuse tout ce qui ne vient pas de ce PC.
- Écritures (`POST`, `PUT`, `DELETE`) : corps en `Content-Type: application/json` obligatoire. Un appel depuis le terminal (Node `fetch`, `curl`) passe ; ajoute `X-Nexus-Client: claude-code` pour que la page affiche « lancé par Claude Code ».
- Routes utiles :
  - `GET /api/home` (accueil), `GET /api/quota`, `GET /api/queue`, `GET /api/health`
  - `POST /api/run/mission` (une demande à une IA), `GET /api/runs/<id>` (son résultat), `POST /api/run/<id>/cancel`
  - `GET /api/threads`, `POST /api/threads` (créer une conversation), `GET /api/threads/<id>`, `POST /api/threads/<id>/turn`, `POST /api/threads/<id>/participants` (deuxième IA)
  - `GET /api/projects`, `POST /api/projects` (`{ name, path }`), `GET|PUT /api/projects/<id>/state`, `POST /api/projects/<id>/journal`
  - `GET|POST /api/apercus` pour Livrables, `GET|PATCH /api/apercus/<id>`, `POST /api/apercus/<id>/notes`, `PATCH|DELETE /api/apercus/<id>/notes/<note>`, `GET /api/apercus/flux` (SSE)
  - `GET /api/t3/reponse?projet=…&fil=…&environnement=…` pour une réponse achevée du projet reconnu. `POST /api/notes/fiche-decision` pour créer volontairement une note privée depuis la page locale.
- Pour un essai de code sur NEXUS lui-même : autre port et autres données (`NEXUS_PORT`, `NEXUS_DATA_DIR`), jamais sur le NEXUS de la personne.

## 9. Ce que tu ne fais jamais

- Lire, lister ou résumer `data/images` (images et leurs descriptions), ni `t3/home`. `data/partage-ia` est permis : la personne y met ce qu'elle veut te montrer.
- Lancer Gemini en écriture sans dossier explicite, ni sans l'accord de la personne.
- Ouvrir NEXUS ou T3 vers l'extérieur (pare-feu, redirection, `--lan`), désactiver les demandes d'accord, proposer `--dangerously-skip-permissions`.
- Forcer une alerte de confidentialité, écraser l'état d'un projet sans relire sa version.
- Arrêter un programme que tu n'as pas lancé (`taskkill /IM node.exe` ferme NEXUS et l'Atelier).
- Mettre un mot de passe, une clé ou un jeton dans la conversation.
