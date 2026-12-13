import fs from 'node:fs/promises';
import path from 'node:path';
import { indexEntry } from '../server/thread-store.mjs';

/**
 * Aide des tests (version 1.7.0, fiche D2b) : les conversations sont rangées une par fichier dans
 * data/fils/<id>.json, avec un index data/fils/index.json. Ces deux fonctions remplacent l'écriture et la
 * lecture directes de l'ancien data/threads.json dans les tests.
 */

/** Remplace toutes les conversations par `liste` (fichiers + index, dans l'ordre donné). */
export async function ecrireFils(dataDir, liste) {
  const dir = path.join(dataDir, 'fils');
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(dir, { recursive: true });
  for (const t of liste) await fs.writeFile(path.join(dir, `${t.id}.json`), JSON.stringify(t), 'utf8');
  await fs.writeFile(path.join(dir, 'index.json'), JSON.stringify(liste.map(indexEntry)), 'utf8');
}

/** Toutes les conversations, dans l'ordre de l'index (la plus récente en tête). */
export async function lireFils(dataDir) {
  const dir = path.join(dataDir, 'fils');
  const index = JSON.parse(await fs.readFile(path.join(dir, 'index.json'), 'utf8'));
  const out = [];
  for (const e of index) out.push(JSON.parse(await fs.readFile(path.join(dir, `${e.id}.json`), 'utf8')));
  return out;
}
