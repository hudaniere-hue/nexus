/**
 * Branche un ComfyUI déjà installé sur la page Images. N'installe rien, ne télécharge rien.
 *   node installation/brancher-images.mjs --comfy "/Users/moi/ComfyUI" [--port 8188] [--python <python>] [--options "--lowvram"]
 *   … --recette-exemple <fichier du dossier models\checkpoints>   pose une première recette simple
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { RACINE, arreter, option } from './outils-communs.mjs';

const comfy = option('comfy') && path.resolve(option('comfy'));
if (!comfy) arreter('Indique le dossier de ComfyUI : --comfy "C:\\chemin\\ComfyUI" (celui qui contient « models », « input » et « output »).');
if (!fs.existsSync(path.join(comfy, 'models'))) arreter(`Pas de dossier « models » dans ${comfy} : ce n’est pas le bon dossier. Avec la version portable, c’est le sous-dossier « ComfyUI ».`);

const { findComfyPython, imageConfig, validateImageSettings } = await import('../server/images.mjs');
const { getSettings, saveSettings } = await import('../server/store.mjs');
const python = option('python') || findComfyPython(comfy);
if (!python || !fs.existsSync(python)) arreter('Le Python de ComfyUI n’a pas été trouvé : indique-le avec --python "…/bin/python".');
const pil = spawnSync(python, ['-I', '-c', 'import PIL'], { windowsHide: true, timeout: 60000 });
if (pil.status !== 0) arreter(`${python} n’a pas Pillow : ce n’est sans doute pas le Python de ComfyUI.`);

const avant = (await getSettings()).images || {};
const port = Number(option('port')) || avant.comfyPort || 8188;
let reglage;
try { reglage = validateImageSettings({ ...avant, comfyDir: comfy, comfyPython: python, comfyPort: port, comfyOptions: option('options') || avant.comfyOptions || '' }); } catch (err) { arreter(err.message); }
await saveSettings({ images: reglage });
const config = await imageConfig();
fs.mkdirSync(config.recettesDir, { recursive: true });
console.log(`ComfyUI branché : ${comfy}\nPython : ${python}\nPort : ${port}\nDossier des recettes : ${config.recettesDir}`);
if (!fs.existsSync(path.join(comfy, 'main.py'))) console.log('À savoir : pas de main.py ici (ComfyUI Desktop ?). NEXUS ne pourra pas le lancer lui-même : garde ComfyUI ouvert quand tu crées des images.');

const dossier = path.join(comfy, 'models', 'checkpoints');
const modeles = fs.existsSync(dossier) ? fs.readdirSync(dossier).filter((f) => /\.(safetensors|ckpt)$/i.test(f)) : [];
const choisi = option('recette-exemple');
if (choisi) {
  if (!modeles.includes(choisi)) arreter(`« ${choisi} » n’est pas dans ${dossier}. Présents : ${modeles.join(', ') || 'aucun'}.`);
  const cible = path.join(config.recettesDir, 'exemple-simple.json');
  if (fs.existsSync(cible)) arreter(`${cible} existe déjà : rien n’est remplacé.`);
  const recette = JSON.parse(fs.readFileSync(path.join(RACINE, 'recettes', 'exemple-simple.json'), 'utf8'));
  recette['1'].inputs.ckpt_name = choisi;
  recette._nexus.modele = `${choisi.replace(/\.\w+$/, '').slice(0, 50)} (ComfyUI)`;
  fs.writeFileSync(cible, JSON.stringify(recette, null, 2));
  console.log(`Recette posée : ${cible}`);
} else console.log(modeles.length ? `Modèles complets trouvés (pour --recette-exemple) : ${modeles.join(', ')}` : 'Aucun modèle complet dans models\\checkpoints : bâtis ta recette dans ComfyUI, puis suis recettes\\LISEZ-MOI.md.');
