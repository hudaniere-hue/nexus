import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isSensitivePath } from './security.mjs';

const execFileAsync = promisify(execFile);

const MAX_DEPTH = 4;
const MAX_ENTRIES = 4000;
const DAY_MS = 24 * 60 * 60 * 1000;

async function readGitInfo(projectPath) {
  const gitMarker = path.join(projectPath, '.git');
  if (!fsSync.existsSync(gitMarker)) {
    return { isRepo: false, branch: null, dirtyCount: 0, statusLines: [], recentCommits: [] };
  }
  try {
    const [statusRes, logRes] = await Promise.all([
      execFileAsync('git', ['-C', projectPath, 'status', '--short', '--branch'], {
        timeout: 4000,
        windowsHide: true,
        maxBuffer: 256 * 1024,
      }),
      execFileAsync('git', ['-C', projectPath, 'log', '-n', '8', '--format=%h|%ad|%s', '--date=short'], {
        timeout: 4000,
        windowsHide: true,
        maxBuffer: 256 * 1024,
      }).catch(() => ({ stdout: '' })),
    ]);

    const statusLines = statusRes.stdout
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter(Boolean);
    const branchLine = statusLines[0]?.startsWith('## ') ? statusLines[0].slice(3) : 'inconnu';
    const changeLines = statusLines.filter((l) => !l.startsWith('## ')).slice(0, 20);

    const recentCommits = logRes.stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [hash, date, ...rest] = line.split('|');
        return { hash, date, subject: rest.join('|') };
      });

    return {
      isRepo: true,
      branch: branchLine,
      dirtyCount: statusLines.filter((l) => !l.startsWith('## ')).length,
      statusLines: changeLines,
      recentCommits,
    };
  } catch {
    return { isRepo: true, branch: 'indisponible', dirtyCount: 0, statusLines: [], recentCommits: [] };
  }
}

/**
 * Scanne un dossier projet en lecture seule en excluant strictement tout élément sensible.
 * @param {{ id: string, name: string, path: string }} project
 */
export async function scanProject(project) {
  const root = path.resolve(project.path);
  let rootStat;
  try {
    rootStat = await fs.stat(root);
  } catch {
    throw new Error(`Le dossier projet est inaccessible : ${root}`);
  }
  if (!rootStat.isDirectory()) {
    throw new Error(`Le chemin n’est pas un dossier : ${root}`);
  }

  let scannedFiles = 0;
  let scannedDirs = 0;
  let totalBytes = 0;
  let truncated = false;
  const extCounts = new Map();
  const filesList = [];
  const now = Date.now();

  async function walk(currentDir, depth) {
    if (depth > MAX_DEPTH || scannedFiles + scannedDirs >= MAX_ENTRIES) {
      truncated = true;
      return;
    }
    let entries;
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (scannedFiles + scannedDirs >= MAX_ENTRIES) {
        truncated = true;
        return;
      }
      const fullPath = path.join(currentDir, entry.name);
      const relPath = path.relative(root, fullPath).replace(/\\/g, '/');

      if (isSensitivePath(relPath)) {
        continue;
      }

      if (entry.isDirectory()) {
        scannedDirs++;
        await walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        scannedFiles++;
        try {
          const st = await fs.stat(fullPath);
          totalBytes += st.size;
          const ext = path.extname(entry.name).toLowerCase() || '(sans ext.)';
          extCounts.set(ext, (extCounts.get(ext) || 0) + 1);
          const ageMs = now - st.mtimeMs;
          filesList.push({
            relPath,
            sizeBytes: st.size,
            mtimeMs: st.mtimeMs,
            modifiedAt: new Date(st.mtimeMs).toISOString(),
            badge: ageMs <= DAY_MS ? '< 24h' : ageMs <= 7 * DAY_MS ? '< 7j' : null,
          });
        } catch {
          // Ignorer un fichier illisible
        }
      }
    }
  }

  await walk(root, 0);

  filesList.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const recentFiles = filesList.slice(0, 25).map(({ mtimeMs, ...rest }) => rest);

  const topExtensions = Array.from(extCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([ext, count]) => ({ ext, count }));

  const git = await readGitInfo(root);

  return {
    projectId: project.id,
    projectName: project.name,
    rootPath: root,
    scannedAt: new Date().toISOString(),
    scannedFiles,
    scannedDirs,
    totalBytes,
    truncated,
    topExtensions,
    recentFiles,
    git,
  };
}
