/**
 * Version 1.10.0 (fiche B2 de l'audit) : le tableau des pistes d'un projet.
 * Lecture seule d'un fichier « leads.json » rangé dans le projet (`<dossier>/data/leads.json`, ou un niveau plus bas,
 * par exemple `data\leads.json`). Rien n'est jamais écrit dans le projet.
 * Les noms des personnes citées viennent de `data/persons/*.json` à côté, s'il existe.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

export const PISTE_STATUSES = {
  archive_en_ligne: 'Archive en ligne',
  a_demander: 'À demander',
  a_verifier: 'À vérifier',
  bloque: 'Bloquée',
  resolue: 'Résolue',
};
export const PISTE_PRIORITIES = { haute: 'Haute', moyenne: 'Moyenne', basse: 'Basse' };
const MAX_PISTES = 500;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.cache']);

const cache = new Map(); // fichier → { mtimeMs, personsMtime, value }

async function exists(file) {
  try { return (await fs.stat(file)).isFile(); } catch { return false; }
}

/** Cherche leads.json dans <dossier>/data puis dans <dossier>/<sous-dossier>/data (un niveau). */
export async function findLeadsFile(projectPath) {
  if (!projectPath) return '';
  const direct = path.join(projectPath, 'data', 'leads.json');
  if (await exists(direct)) return direct;
  let entries = [];
  try { entries = await fs.readdir(projectPath, { withFileTypes: true }); } catch { return ''; }
  for (const e of entries.filter((x) => x.isDirectory() && !x.name.startsWith('.') && !SKIP_DIRS.has(x.name)).sort((a, b) => a.name.localeCompare(b.name))) {
    const f = path.join(projectPath, e.name, 'data', 'leads.json');
    if (await exists(f)) return f;
  }
  return '';
}

async function readPersons(dataDir) {
  const dir = path.join(dataDir, 'persons');
  const names = new Map();
  let newest = 0;
  let files = [];
  try { files = (await fs.readdir(dir)).filter((f) => f.endsWith('.json')); } catch { return { names, newest }; }
  for (const f of files) {
    try {
      const full = path.join(dir, f);
      newest = Math.max(newest, (await fs.stat(full)).mtimeMs);
      const arr = JSON.parse(await fs.readFile(full, 'utf8'));
      for (const p of Array.isArray(arr) ? arr : []) {
        if (!p?.id) continue;
        const name = [p.given, p.surname].filter(Boolean).join(' ').trim();
        const year = String(p.birth?.date || p.birth || '').match(/\d{4}/)?.[0] || '';
        names.set(p.id, `${name || p.id}${year ? ` (${year})` : ''}`);
      }
    } catch { /* fichier illisible : les identifiants restent affichés */ }
  }
  return { names, newest };
}

async function personsMtime(dataDir) {
  let newest = 0;
  try {
    for (const f of await fs.readdir(path.join(dataDir, 'persons'))) newest = Math.max(newest, (await fs.stat(path.join(dataDir, 'persons', f))).mtimeMs);
  } catch { /* pas de personnes */ }
  return newest;
}

/** Les pistes d'un projet de ce PC, ou { available: false } s'il n'en a pas. */
export async function projectPistes(project) {
  const file = await findLeadsFile(project?.path || '');
  if (!file) return { available: false, reason: 'Ce projet n’a pas de fichier de pistes (data\\leads.json).' };
  const dataDir = path.dirname(file);
  const st = await fs.stat(file);
  const pMtime = await personsMtime(dataDir);
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.personsMtime === pMtime) return hit.value;
  let raw;
  try {
    raw = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (err) {
    return { available: false, source: file, reason: `Fichier de pistes illisible : ${err.message}` };
  }
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.leads) ? raw.leads : null;
  if (!list) return { available: false, source: file, reason: 'Fichier de pistes illisible : un tableau de pistes est attendu.' };
  const { names } = await readPersons(dataDir);
  const pistes = list.filter((l) => l && typeof l === 'object' && l.id && l.title).slice(0, MAX_PISTES).map((l) => ({
    id: String(l.id),
    saga: String(l.saga || ''),
    title: String(l.title),
    text: String(l.text || ''),
    status: String(l.status || ''),
    priority: String(l.priority || ''),
    hint: String(l.hint || ''),
    persons: (Array.isArray(l.persons) ? l.persons : []).map((id) => ({ id: String(id), name: names.get(String(id)) || String(id) })),
  }));
  const counts = { total: pistes.length, status: {}, priority: {}, saga: {} };
  for (const p of pistes) {
    counts.status[p.status] = (counts.status[p.status] || 0) + 1;
    counts.priority[p.priority] = (counts.priority[p.priority] || 0) + 1;
    counts.saga[p.saga] = (counts.saga[p.saga] || 0) + 1;
  }
  const value = { available: true, source: file, updatedAt: new Date(st.mtimeMs).toISOString(), counts, statuses: PISTE_STATUSES, priorities: PISTE_PRIORITIES, pistes };
  cache.set(file, { mtimeMs: st.mtimeMs, personsMtime: pMtime, value });
  return value;
}

/** Texte de la demande « Travailler cette piste » (la page et l'outil s'en servent). */
export function pisteDemandeText(p) {
  const persons = p.persons?.length ? `\nPersonnes : ${p.persons.map((x) => (x.name && x.name !== x.id ? `${x.name} [${x.id}]` : x.id)).join(', ')}.` : '';
  return `Piste de recherche « ${p.title} » (${p.id} ; branche ${p.saga || '?'} ; ${PISTE_STATUSES[p.status] || p.status || 'état inconnu'} ; priorité ${p.priority || '?'}).

${p.text.trim()}
${p.hint ? `\nIndice : ${p.hint.trim()}` : ''}${persons}

Fais avancer cette piste : rappelle ce qu'on sait déjà (contexte du projet), dis ce qu'il reste à chercher et où, puis cherche ce que tu peux. Donne tes sources ; ne devine pas un nom ou une date.`;
}
