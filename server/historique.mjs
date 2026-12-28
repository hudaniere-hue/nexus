import fs from 'node:fs/promises';
import path from 'node:path';
import { getDataPaths } from './config.mjs';
import { getRuns, listArchiveMonths } from './store.mjs';
import { assertSafeId } from './security.mjs';

/** Demande sans son texte (question, contexte, réponses) : pour la liste de la page « Historique ». */
export function lightRun(r) {
  const first = Array.isArray(r.entries) ? r.entries[0] || {} : {};
  const out = {};
  for (const k of ['id', 'title', 'kind', 'status', 'reason', 'by', 'threadId', 'projectId', 'createdAt', 'finishedAt', 'durationMs', 'dryRun', 'queued']) {
    if (r[k] !== undefined) out[k] = r[k];
  }
  out.agent = first.agent || '';
  out.effort = first.effort || '';
  out.nodeId = first.nodeId || '';
  out.entriesCount = Array.isArray(r.entries) ? r.entries.length : 0;
  return out;
}

const pages = new Map();
const normalize = s => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

export async function runsBeyondRecent(runs) {
  if (runs.length > 40) return true;
  // Ne jamais lire les réponses archivées au démarrage. Si la liste est
  // indisponible, la vue permettra de réessayer et de voir l'erreur.
  return listArchiveMonths('runs').then(months => Boolean(months.length), () => true);
}

// La projection en mémoire ne contient ni sorties, ni consignes. Un ajout ou
// une rotation de fichier invalide le mois. La dernière version d'un id gagne.
async function monthRows(month, stopped) {
  const name = path.join(getDataPaths().dataDir, 'archives', 'runs-' + month + '.jsonl');
  const file = await fs.open(name, 'r');
  try {
    const s = await file.stat({bigint:true});
    const key = [s.ino, s.mtimeNs, s.ctimeNs, s.size].join(':');
    if (pages.get(name)?.key === key) return pages.get(name);
    const byId = new Map();
    let skipped = 0;
    for await (const line of file.readLines()) {
      if (stopped()) return null;
      if (!line.trim()) continue;
      try {
        const run = JSON.parse(line);
        if (typeof run?.id !== 'string') throw Error();
        assertSafeId(run.id);
        byId.set(run.id, { ...lightRun(run), archivedAt: run.archivedAt || true });
      } catch {
        skipped++;
      }
    }
    const rows = [...byId.values()].sort((a,b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
    const page = { key, rows, skipped };
    pages.delete(name);
    if (rows.length <= 3000) {
      pages.set(name, page);
      if (pages.size > 12) pages.delete(pages.keys().next().value);
    }
    return page;
  } finally { await file.close(); }
}

/**
 * Suit l'ordre de la liste récente puis des mois. Le curseur est l'id de
 * la dernière ligne affichée. Une insertion en tête ne décale pas la page.
 */
export async function runHistory({ q = '', projectId = '', after = '', limit = 40, projects = [], stopped = () => false } = {}) {
  const size = Math.max(1, Math.min(40, Math.trunc(Number(limit)) || 40));
  const terms = normalize(q).split(/\s+/).filter(Boolean);
  const names = new Map(projects.map(p => [p.id, p.name]));
  const seen = new Set(), rows = [];
  let started = !after, skipped = 0;
  const indisponibles = [];

  const take = row => {
    if (!row?.id || seen.has(row.id)) return;
    seen.add(row.id);
    if (!started) {
      if (row.id === after) started = true;
      return;
    }
    if (projectId && row.projectId !== projectId) return;
    const project = names.get(row.projectId) || row.projectId || '';
    if (terms.length) {
      const match = normalize([row.title, project, row.projectId].join(' '));
      if (!terms.every(term => match.includes(term))) return;
    }
    if (rows.length === size) return true;
    rows.push(row);
  };
  const page = more => ({ rows, after: more ? rows.at(-1).id : '', skipped, indisponibles, expired: !started && !indisponibles.length });
  for (const run of await getRuns()) {
    if (take(lightRun(run))) return page(true);
  }
  for (const month of await listArchiveMonths('runs')) {
    if (stopped()) break;
    let chunk;
    // Un fichier verrouillé ou abîmé ne cache que son mois. Son nom suffit, sans chemin ni détail du système.
    try { chunk = await monthRows(month, stopped); }
    catch { indisponibles.push(month); continue; }
    if (!chunk) break;
    skipped += chunk.skipped;
    for (const row of chunk.rows) {
      if (take(row)) return page(true);
    }
  }
  return page(false);
}
