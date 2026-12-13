#!/usr/bin/env node
/**
 * Version 1.10.1 : donne un nom neutre (date_heure_s<graine>) aux images de la galerie de NEXUS
 * dont le nom reprend encore le début de la description (images d'avant, ou faites dans le Studio).
 *
 *   node outils/images-noms-neutres.mjs           dit combien d'images seraient renommées (rien ne change)
 *   node outils/images-noms-neutres.mjs --faire   les renomme (image + fiche .json)
 *   --dossier <chemin>                            autre dossier que celui réglé dans NEXUS
 *
 * Confidentialité : n'affiche JAMAIS un nom de fichier ni une description, seulement des nombres.
 * Refuse pendant une création d'images (NEXUS ou Studio). La corbeille n'est pas touchée.
 */
import fs from 'node:fs';
import path from 'node:path';
import { getDataPaths } from '../server/config.mjs';
import { anonymizeImageFile, isNeutralImageName, gpuStatus } from '../server/images.mjs';

const args = process.argv.slice(2);
const faire = args.includes('--faire');
const di = args.indexOf('--dossier');
const out = (s) => process.stdout.write(`${s}\n`);
const fail = (s) => { process.stderr.write(`${s}\n`); process.exit(1); };

let outDir = di >= 0 ? args[di + 1] : '';
if (di >= 0 && (!outDir || outDir.startsWith('--'))) fail('--dossier : indique un chemin.');
if (!outDir) {
  try {
    const settings = JSON.parse(fs.readFileSync(path.join(getDataPaths().dataDir, 'settings.json'), 'utf8'));
    outDir = settings?.images?.outDir || path.join(getDataPaths().dataDir, 'images');
  } catch {
    outDir = path.join(getDataPaths().dataDir, 'images');
  }
}
outDir = path.resolve(outDir);
if (!fs.existsSync(outDir)) fail('Dossier des images introuvable (rien à faire).');

if (fs.existsSync(path.join(outDir, '_nexus_en_cours.json'))) fail('NEXUS est en train de créer des images : réessaie quand le lot sera fini.');
if (faire && !process.env.NEXUS_NOMS_SANS_CARTE) {
  const gpu = await gpuStatus({ force: true }).catch(() => ({ reasons: [] }));
  if (gpu.reasons.some((r) => /Studio Images Local est en train|travail Python/.test(r))) fail('Le Studio (ou un autre travail Python) est en train de créer des images : réessaie quand il aura fini.');
}

const todo = fs.readdirSync(outDir).filter((f) => /\.png$/i.test(f) && !isNeutralImageName(f.slice(0, -4)));
const total = fs.readdirSync(outDir).filter((f) => /\.png$/i.test(f)).length;
if (!faire) {
  out(`${total} image(s) dans la galerie, dont ${todo.length} au nom encore tiré de la description.`);
  if (todo.length) out('Pour les renommer : ajoute --faire (la description reste dans la fiche .json, la galerie ne change pas).');
  process.exit(0);
}

let done = 0;
let skipped = 0;
for (const f of todo) {
  const stem = f.slice(0, -4);
  let seed;
  try { seed = JSON.parse(fs.readFileSync(path.join(outDir, `${stem}.json`), 'utf8'))?.seed; } catch { /* sans fiche */ }
  const when = fs.statSync(path.join(outDir, f)).mtime;
  const res = anonymizeImageFile(outDir, f, { seed, when });
  if (res !== stem) done += 1;
  else skipped += 1;
}
out(`${done} image(s) renommée(s)${skipped ? `, ${skipped} laissée(s) telle(s) quelle(s) (fichier occupé ? relance plus tard)` : ''}.${skipped ? '' : ' Plus aucun nom ne reprend une description.'}`);
