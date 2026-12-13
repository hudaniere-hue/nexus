import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getDataPaths } from './config.mjs';
import { assertSafeId, isSensitivePath, sanitizeSlug } from './security.mjs';

const MAX_FILE_SIZE_BYTES = 2 * 1024 * 1024; // 2 Mo
const MAX_SNAPSHOT_FILES = 1500;
const HEAVY_BINARY_EXT = new Set([
  '.zip', '.7z', '.rar', '.tar', '.gz', '.jar', '.exe', '.dll',
  '.mp4', '.mkv', '.avi', '.mov', '.iso', '.bin', '.png', '.jpg',
  '.jpeg', '.webp', '.gif', '.pdf', '.ogg', '.mp3', '.wav',
]);

function formatSnapshotTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
  ].join('-') + '_' + [
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('-');
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function collectProjectFiles(projectRoot) {
  const root = path.resolve(projectRoot);
  const collected = [];
  const skipped = { limite: false, gros: 0 }; // ce qui manque au snapshot : dit à l'utilisateur

  async function walk(dir) {
    if (collected.length >= MAX_SNAPSHOT_FILES) { skipped.limite = true; return; }
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (collected.length >= MAX_SNAPSHOT_FILES) { skipped.limite = true; return; }
      const fullPath = path.join(dir, entry.name);
      const relPath = path.relative(root, fullPath).replace(/\\/g, '/');
      if (isSensitivePath(relPath)) continue;

      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (HEAVY_BINARY_EXT.has(ext)) continue;
        try {
          const st = await fs.stat(fullPath);
          if (st.size <= MAX_FILE_SIZE_BYTES) {
            collected.push({ fullPath, relPath, sizeBytes: st.size });
          } else skipped.gros += 1;
        } catch {
          // ignorer fichier inaccessible
        }
      }
    }
  }

  await walk(root);
  return { collected, skipped };
}

function getSnapshotDir(projectId, snapId) {
  assertSafeId(projectId);
  assertSafeId(snapId);
  const { snapshotsDir } = getDataPaths();
  return path.join(snapshotsDir, projectId, snapId);
}

/**
 * Liste les snapshots existants pour un projet.
 */
export async function listSnapshots(projectId) {
  assertSafeId(projectId);
  const { snapshotsDir } = getDataPaths();
  const projDir = path.join(snapshotsDir, projectId);
  try {
    const entries = await fs.readdir(projDir, { withFileTypes: true });
    const list = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const manifestPath = path.join(projDir, entry.name, 'manifest.json');
      try {
        const raw = await fs.readFile(manifestPath, 'utf8');
        const manifest = JSON.parse(raw);
        list.push({
          id: manifest.id,
          projectId: manifest.projectId,
          label: manifest.label,
          createdAt: manifest.createdAt,
          fileCount: manifest.files.length,
          totalBytes: manifest.totalBytes,
          autoBackup: Boolean(manifest.autoBackup),
        });
      } catch {
        // ignorer snapshot sans manifest valide
      }
    }
    return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (err) {
    if (err && err.code === 'ENOENT') return [];
    throw err;
  }
}

/**
 * Crée un snapshot léger et horodaté du projet (hors secrets et gros binaires).
 */
export async function createSnapshot(project, label = 'Sauvegarde manuelle', { autoBackup = false } = {}) {
  assertSafeId(project.id);
  const root = path.resolve(project.path);
  const st = await fs.stat(root);
  if (!st.isDirectory()) {
    throw new Error('Chemin projet invalide pour le snapshot.');
  }

  const slug = sanitizeSlug(label);
  const snapId = `${formatSnapshotTimestamp()}_${slug}`.slice(0, 72);
  const snapDir = getSnapshotDir(project.id, snapId);
  const filesRoot = path.join(snapDir, 'files');
  await fs.mkdir(filesRoot, { recursive: true });

  const { collected: candidates, skipped } = await collectProjectFiles(root);
  const incomplet = [
    skipped.limite ? `seuls les ${MAX_SNAPSHOT_FILES} premiers fichiers sont gardés` : '',
    skipped.gros ? `${skipped.gros} fichier${skipped.gros > 1 ? 's' : ''} de plus de 2 Mo laissé${skipped.gros > 1 ? 's' : ''} de côté` : '',
  ].filter(Boolean).join(', ');
  const manifestFiles = [];
  let totalBytes = 0;

  for (const item of candidates) {
    const buf = await fs.readFile(item.fullPath);
    const dest = path.join(filesRoot, item.relPath);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, buf);
    totalBytes += buf.length;
    manifestFiles.push({
      relPath: item.relPath,
      sizeBytes: buf.length,
      sha256: sha256(buf),
    });
  }

  const manifest = {
    id: snapId,
    projectId: project.id,
    projectName: project.name,
    label: label.trim() || 'Sauvegarde manuelle',
    createdAt: new Date().toISOString(),
    autoBackup,
    totalBytes,
    files: manifestFiles,
  };

  await fs.writeFile(path.join(snapDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

  return {
    id: manifest.id,
    projectId: manifest.projectId,
    label: manifest.label,
    createdAt: manifest.createdAt,
    fileCount: manifest.files.length,
    totalBytes: manifest.totalBytes,
    autoBackup: manifest.autoBackup,
    incomplet,
  };
}

/**
 * Compare un snapshot avec l'état courant du projet avant toute restauration.
 */
export async function previewRestore(project, snapId) {
  const snapDir = getSnapshotDir(project.id, snapId);
  const manifestRaw = await fs.readFile(path.join(snapDir, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestRaw);
  const projectRoot = path.resolve(project.path);

  const unchanged = [];
  const willOverwrite = [];
  const willRecreate = [];

  for (const f of manifest.files) {
    if (isSensitivePath(f.relPath)) continue;
    const targetPath = path.resolve(projectRoot, f.relPath);
    try {
      const currentBuf = await fs.readFile(targetPath);
      const currentHash = sha256(currentBuf);
      if (currentHash === f.sha256) {
        unchanged.push(f.relPath);
      } else {
        willOverwrite.push(f.relPath);
      }
    } catch {
      willRecreate.push(f.relPath);
    }
  }

  return {
    snapshotId: manifest.id,
    label: manifest.label,
    createdAt: manifest.createdAt,
    totalSnapshotFiles: manifest.files.length,
    unchangedCount: unchanged.length,
    willOverwrite,
    willRecreate,
  };
}

/**
 * Restaure un snapshot après création automatique d'un backup de sécurité.
 */
export async function executeRestore(project, snapId) {
  const snapDir = getSnapshotDir(project.id, snapId);
  const manifestRaw = await fs.readFile(path.join(snapDir, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestRaw);
  const projectRoot = path.resolve(project.path);
  const filesRoot = path.join(snapDir, 'files');

  const safetyBackup = await createSnapshot(
    project,
    `auto-avant-restauration-${snapId.slice(0, 19)}`,
    { autoBackup: true },
  );

  let restoredCount = 0;
  for (const f of manifest.files) {
    if (isSensitivePath(f.relPath)) continue;
    const src = path.resolve(filesRoot, f.relPath);
    const dst = path.resolve(projectRoot, f.relPath);
    const rootWithSep = projectRoot.endsWith(path.sep) ? projectRoot : projectRoot + path.sep;
    if (!dst.startsWith(rootWithSep)) continue;

    const buf = await fs.readFile(src);
    await fs.mkdir(path.dirname(dst), { recursive: true });
    await fs.writeFile(dst, buf);
    restoredCount++;
  }

  return {
    restoredSnapshotId: snapId,
    restoredCount,
    safetyBackup,
  };
}
