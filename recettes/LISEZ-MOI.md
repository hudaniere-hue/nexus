# Recettes ComfyUI pour NEXUS

Une **recette** est un fichier `.json` : un enchaînement de nœuds bâti dans ComfyUI, avec tes propres modèles.
Tes recettes vont dans `data\recettes` (jamais touché par les mises à jour). Ce dossier-ci ne contient que ce mode d'emploi et `exemple-simple.json`.
NEXUS les montre tout seul :
- les recettes de **création** apparaissent dans « Moteur » (page Images) ;
- les recettes d'**agrandissement** apparaissent dans « Agrandir… » (fenêtre d'une image).

Ajouter une recette = déposer un fichier dans `data\recettes`, sans rien changer à NEXUS. Elle apparaît dans la page en quelques secondes.

## Bâtir une recette dans ComfyUI

1. Ouvre ComfyUI comme d'habitude (http://127.0.0.1:8188 dans le navigateur ; 8000 avec ComfyUI Desktop).
2. Pars d'une recette existante : glisse dans ComfyUI une image faite avec ComfyUI (elle contient sa recette), ou ouvre un modèle de départ.
3. Règle et essaie jusqu'à ce que le résultat te plaise.
4. Menu **Workflow → Export (API)** : enregistre le fichier dans `data\recettes`. Le nom du fichier sert d'identifiant : lettres, chiffres, `-` ou `_`, sans espace ni accent (par exemple `mon-portrait.json`).
5. Ouvre le fichier dans un éditeur de texte et remplace les valeurs que NEXUS doit fournir par des **trous** (voir ci-dessous).

## Les trous

| Trou | Où le mettre | NEXUS y met |
|---|---|---|
| `"{{DESCRIPTION}}"` | le texte du prompt (nœud CLIPTextEncode, ou dans le texte de TextGenerate) | la description tapée dans NEXUS |
| `"{{GRAINE}}"` | `seed` du KSampler | la graine de chaque image |
| `"{{LARGEUR}}"`, `"{{HAUTEUR}}"` | `width` / `height` de l'image latente vide | la taille selon le format choisi |
| `"{{IMAGE}}"` | `image` du nœud LoadImage (agrandissement) | l'image à agrandir |

Une recette de création doit contenir `{{DESCRIPTION}}`. Une recette d'agrandissement doit contenir `{{IMAGE}}`.
Un trou peut aussi être au milieu d'un texte, par exemple `"User request: {{DESCRIPTION}}"`.

## La clé `_nexus` (description de la recette)

À ajouter en tête du fichier, juste après la première accolade :

```json
"_nexus": {
  "titre": "Mon modèle",
  "type": "creation",
  "description": "Très réaliste. Environ 2 Mpx.",
  "estimationSec": 35,
  "mpx": 2.0,
  "etapes": 8,
  "modele": "Mon modèle (ComfyUI)",
  "reecriture": { "noeud": "16", "encodeur": "6", "apercu": "20" }
},
```

- `type` : `creation` ou `agrandir`.
- `mpx` : la surface visée. Les formats de NEXUS (carré, paysage…) y sont ramenés.
- `etapes` : le nombre d'étapes affiché dans la fiche de l'image.
- `estimationSec` : la durée d'une image, pour l'estimation affichée.
- Pour un agrandissement : `facteur` (2, 4…) et `maxPixels` (taille maximale de l'image de départ, par exemple 2300000).
- `reecriture` (facultatif) : les numéros des nœuds qui réécrivent la description. Avec ce réglage, NEXUS affiche la case « Laisser Qwen3-VL détailler la description ».
  - `noeud` : le nœud TextGenerate ;
  - `encodeur` : le nœud qui reçoit le texte ;
  - `apercu` : le nœud PreviewAny qui montre le texte réécrit.

  Quand la case est décochée, NEXUS retire ces nœuds et envoie ta description telle quelle.

## Règles

- **Un seul nœud « Save Image »**. Si la recette enregistre plusieurs images, NEXUS garde la plus grande. Les copies laissées dans `comfyui\output` sont effacées.
- **Reste à la taille de ta carte.** Moins de 8 Go : vise 0,5 à 1 Mpx et un modèle léger ou « quantifié ». Si la mémoire manque, branche ComfyUI avec l'option `--lowvram` (voir INSTALLER.md), et prends les nœuds **VAE Encode/Decode (Tiled)**.
- `memoireGo` (facultatif, dans `_nexus`) : la mémoire de carte que demande la recette ; NEXUS prévient si elle est déjà prise.
- Les recettes sont lues par NEXUS : n'y mets rien de privé (pas de description d'image personnelle dans un nœud).

## Les LoRA

**LoRA** (depuis la 1.14.0) : une recette qui accepte une LoRA le dit dans `_nexus` : `"lora": {"modele": "<nœud du chargeur du modèle>", "encodeur": "<nœud du texte>"}`. NEXUS branche alors la LoRA choisie juste après le chargeur du modèle (jamais sur SeedVR2) et ajoute son mot déclencheur à la description. `memoireGo` : mémoire de carte que la recette demande, pour l'avertissement « carte occupée ».

## Les outils de retouche

« Retoucher une zone », « Agrandir le cadre », « Détourer »… s'appuient sur des modèles précis, qui ne sont pas fournis. Le bouton n'apparaît que si ses fichiers sont dans `models` de ComfyUI :

| Outil | Fichiers |
|---|---|
| Détourer | `birefnet.safetensors` |
| Zone, cadre, même composition | `z_image_turbo_int8_convrot.safetensors`, `qwen_3_4b.safetensors`, `ae.safetensors`, `Z-Image-Turbo-Fun-Controlnet-Union-2.1-lite-2602-8steps.safetensors` |
| Repasser les détails | les quatre précédents et `wevisone_vl_2b_int8_convrot.safetensors` |

Ces graphes ont été réglés pour une carte de 16 Go et une version récente de ComfyUI. Chaque modèle a sa propre licence.
