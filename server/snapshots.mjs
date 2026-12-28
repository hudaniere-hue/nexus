/**
 * Sauvegardes légères d'un projet et leur restauration.
 *
 * Règle de la restauration : tout ou rien, et rien de remplacé sans copie vérifiée.
 *  1. chaque fichier de la sauvegarde est comparé à son empreinte : une copie abîmée bloque tout ;
 *  2. les fichiers qui vont être remplacés sont copiés d'abord, quels que soient leur taille, leur type et leur nombre ;
 *  3. les données de NEXUS et de T3 ne sont jamais copiées ni restaurées, même si le projet les contient ;
 *  4. chaque fichier est écrit à côté puis mis en place d'un coup ; au premier échec, l'état d'avant est remis.
 */
import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getDataPaths, ROOT_DIR } from './config.mjs';
import { assertSafeId, isSensitivePath, sanitizeSlug } from './security.mjs';
import { renameWithRetry } from './store.mjs';
import { t3Config } from './t3-config.mjs';

const MAX_FILE_SIZE_BYTES = 2 * 1024 * 1024; // 2 Mo
const MAX_SNAPSHOT_FILES = 1500;
const HEAVY_BINARY_EXT = new Set([
  '.zip', '.7z', '.rar', '.tar', '.gz', '.jar', '.exe', '.dll',
  '.mp4', '.mkv', '.avi', '.mov', '.iso', '.bin', '.png', '.jpg',
  '.jpeg', '.webp', '.gif', '.pdf', '.ogg', '.mp3', '.wav',
]);

const refus = (message, statusCode = 409) => Object.assign(new Error(message), { statusCode });
const pluriel = (n, un, des) => `${n} ${n > 1 ? des : un}`;
const citer = (liste) => liste.slice(0, 5).join(', ') + (liste.length > 5 ? `, et ${liste.length - 5} de plus` : '');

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

const cle = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
const dedans = (racine, p) => cle(p) === cle(racine) || cle(p).startsWith(cle(racine.endsWith(path.sep) ? racine : racine + path.sep));

/**
 * Le projet « NEXUS » contient souvent les données de NEXUS et l'Atelier T3. Les remettre à un état ancien effacerait les
 * fils du jour et remplacerait une base ouverte. Rend un test sur un chemin complet situé dans ce projet.
 */
async function donneesReservees(root) {
  const lieux = [getDataPaths().dataDir, path.join(ROOT_DIR, 't3'), t3Config().home].filter(Boolean);
  const reels = await Promise.all(lieux.map((p) => fs.realpath(path.resolve(p)).catch(() => path.resolve(p))));
  const reserves = [...lieux.map((p) => path.resolve(p)), ...reels].filter((p) => dedans(root, p) && cle(p) !== cle(root));
  return (p) => reserves.some((x) => dedans(x, p));
}

/** Lecture par morceaux : un fichier à protéger peut être bien plus gros que ceux des sauvegardes ordinaires. */
function empreinte(fichier) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    createReadStream(fichier).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

async function collectProjectFiles(projectRoot) {
  const root = path.resolve(projectRoot);
  const reserve = await donneesReservees(root);
  const collected = [];
  // Ce qui manque à la sauvegarde : dit à l'utilisateur.
  const skipped = { limite: false, gros: [], types: 0, liens: 0, illisibles: 0 };

  async function walk(dir) {
    if (collected.length >= MAX_SNAPSHOT_FILES) { skipped.limite = true; return; }
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      skipped.illisibles += 1;
      return;
    }
    for (const entry of entries) {
      if (collected.length >= MAX_SNAPSHOT_FILES) { skipped.limite = true; return; }
      const fullPath = path.join(dir, entry.name);
      const relPath = path.relative(root, fullPath).replace(/\\/g, '/');
      if (isSensitivePath(relPath) || reserve(fullPath)) continue;

      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isSymbolicLink()) {
        skipped.liens += 1;
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (HEAVY_BINARY_EXT.has(ext)) { skipped.types += 1; continue; }
        try {
          const st = await fs.stat(fullPath);
          if (st.size <= MAX_FILE_SIZE_BYTES) {
            collected.push({ fullPath, relPath, sizeBytes: st.size });
          } else skipped.gros.push(relPath);
        } catch {
          skipped.illisibles += 1;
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

async function readManifest(projectId, snapId) {
  try {
    const manifest = JSON.parse(await fs.readFile(path.join(getSnapshotDir(projectId, snapId), 'manifest.json'), 'utf8'));
    if (!Array.isArray(manifest?.files)) throw new Error('liste absente');
    return manifest;
  } catch (err) {
    if (err?.statusCode) throw err;
    throw err?.code === 'ENOENT' ? refus('Sauvegarde introuvable.', 404) : refus('Cette sauvegarde est illisible. Rien n’a été modifié.');
  }
}

/** Réserve un dossier neuf. Deux sauvegardes de même nom dans la même seconde reçoivent deux identifiants. */
async function reserveSnapshotDir(projectId, base) {
  await fs.mkdir(path.dirname(getSnapshotDir(projectId, base)), { recursive: true });
  for (let i = 1; ; i++) {
    const id = i === 1 ? base : `${base}-${i}`;
    try {
      await fs.mkdir(getSnapshotDir(projectId, id));
      return id;
    } catch (err) {
      if (err?.code !== 'EEXIST' || i >= 99) throw err;
    }
  }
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
          incomplet: manifest.incomplet || '',
          horsCopie: manifest.horsCopie || '',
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
 * `obligatoires` : chemins relatifs copiés sans aucune limite, avant tout remplacement. L'échec d'un seul fait tout échouer.
 */
export async function createSnapshot(project, label = 'Sauvegarde manuelle', { autoBackup = false, obligatoires = [] } = {}) {
  assertSafeId(project.id);
  // Chemin réel : un projet ouvert par un lien contient quand même les données de NEXUS à laisser de côté.
  const root = await fs.realpath(path.resolve(project.path));
  const st = await fs.stat(root);
  if (!st.isDirectory()) {
    throw new Error('Chemin projet invalide pour le snapshot.');
  }

  const slug = sanitizeSlug(label);
  const snapId = await reserveSnapshotDir(project.id, `${formatSnapshotTimestamp()}_${slug}`.slice(0, 72));
  const snapDir = getSnapshotDir(project.id, snapId);
  const filesRoot = path.join(snapDir, 'files');
  try {
    await fs.mkdir(filesRoot);
    const { collected, skipped } = await collectProjectFiles(root);
    const requis = new Set(obligatoires);
    const candidates = [
      ...obligatoires.map((relPath) => ({ relPath, fullPath: path.join(root, relPath) })),
      ...collected.filter((c) => !requis.has(c.relPath)),
    ];
    const gros = skipped.gros.filter((f) => !requis.has(f)).length;
    const incomplet = [
      skipped.limite ? `seuls les ${MAX_SNAPSHOT_FILES} premiers fichiers sont gardés` : '',
      gros ? `${pluriel(gros, 'fichier de plus de 2 Mo laissé', 'fichiers de plus de 2 Mo laissés')} de côté` : '',
      skipped.illisibles ? pluriel(skipped.illisibles, 'élément illisible', 'éléments illisibles') : '',
    ].filter(Boolean).join(', ');
    const horsCopie = [
      skipped.types ? pluriel(skipped.types, 'fichier image, PDF, son, vidéo ou archive', 'fichiers image, PDF, son, vidéo ou archive') : '',
      skipped.liens ? pluriel(skipped.liens, 'lien', 'liens') : '',
    ].filter(Boolean).join(', ');
    const manifestFiles = [];
    let totalBytes = 0;

    for (const item of candidates) {
      const dest = path.join(filesRoot, item.relPath);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      try {
        await fs.copyFile(item.fullPath, dest);
      } catch (err) {
        // Un fichier ordinaire supprimé entre-temps n'a plus rien à sauvegarder.
        if (err?.code === 'ENOENT' && !requis.has(item.relPath)) continue;
        throw err;
      }
      // L'empreinte est celle de la copie : c'est elle qui servira à restaurer.
      const { size } = await fs.stat(dest);
      totalBytes += size;
      manifestFiles.push({ relPath: item.relPath, sizeBytes: size, sha256: await empreinte(dest) });
    }

    const manifest = {
      id: snapId,
      projectId: project.id,
      projectName: project.name,
      label: label.trim() || 'Sauvegarde manuelle',
      createdAt: new Date().toISOString(),
      autoBackup,
      totalBytes,
      incomplet,
      horsCopie,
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
      horsCopie,
    };
  } catch (err) {
    // Une sauvegarde inachevée n'a pas de liste et n'apparaîtrait nulle part : ne pas la laisser occuper le disque.
    await fs.rm(snapDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

/** Le dossier d'arrivée doit rester dans le projet, même si un sous-dossier est devenu un lien vers ailleurs. */
async function parentDansProjet(root, dst) {
  let d = path.dirname(dst);
  for (;;) {
    try {
      return dedans(root, await fs.realpath(d)) && (await fs.stat(d)).isDirectory();
    } catch (err) {
      if (err?.code !== 'ENOENT' || cle(d) === cle(root)) return false;
      d = path.dirname(d);
    }
  }
}

/**
 * Compare la sauvegarde au projet, sans rien écrire. Chaque fichier est : identique, remplace, recree.
 * `abimes` : copies qui ne correspondent plus à leur empreinte. `obstacles` : destinations impossibles.
 */
async function planifier(project, snapId) {
  const manifest = await readManifest(project.id, snapId);
  const filesRoot = path.join(getSnapshotDir(project.id, snapId), 'files');
  const root = await fs.realpath(path.resolve(project.path));
  const reserve = await donneesReservees(root);
  const items = [], abimes = [], obstacles = [];
  let reserves = 0;

  for (const f of manifest.files) {
    if (typeof f?.relPath !== 'string' || isSensitivePath(f.relPath)) continue;
    const src = path.resolve(filesRoot, f.relPath);
    const dst = path.resolve(root, f.relPath);
    if (!dedans(filesRoot, src) || !dedans(root, dst) || cle(dst) === cle(root)) { obstacles.push(f.relPath); continue; }
    // Les sauvegardes d'avant la 1.30 peuvent en contenir : les laisser de côté, sans bloquer le reste.
    if (reserve(dst)) { reserves += 1; continue; }
    if (await empreinte(src).catch(() => '') !== f.sha256) { abimes.push(f.relPath); continue; }
    if (!await parentDansProjet(root, dst)) { obstacles.push(f.relPath); continue; }
    const item = { relPath: f.relPath, sha256: f.sha256, src, dst };
    try {
      const st = await fs.lstat(dst);
      if (!st.isFile()) { obstacles.push(f.relPath); continue; }
      item.mode = st.mode;
      item.etat = await empreinte(dst) === f.sha256 ? 'identique' : 'remplace';
    } catch (err) {
      // Illisible n'est pas absent : un fichier verrouillé ne doit pas passer pour un fichier à recréer.
      if (err?.code !== 'ENOENT') { obstacles.push(f.relPath); continue; }
      item.etat = 'recree';
    }
    items.push(item);
  }
  return { manifest, root, items, abimes, obstacles, reserves };
}

/**
 * Compare un snapshot avec l'état courant du projet avant toute restauration.
 */
export async function previewRestore(project, snapId) {
  const { manifest, items, abimes, obstacles, reserves } = await planifier(project, snapId);
  const chemins = (etat) => items.filter((i) => i.etat === etat).map((i) => i.relPath);
  return {
    snapshotId: manifest.id,
    label: manifest.label,
    createdAt: manifest.createdAt,
    totalSnapshotFiles: manifest.files.length,
    unchangedCount: chemins('identique').length,
    willOverwrite: chemins('remplace'),
    willRecreate: chemins('recree'),
    abimes,
    obstacles,
    reserves,
    incomplet: manifest.incomplet || '',
    horsCopie: manifest.horsCopie || '',
  };
}

/** Écrit à côté, contrôle, puis met en place d'un coup : jamais de fichier à moitié écrit. */
async function mettreEnPlace({ de, vers, sha256, mode }) {
  const tmp = path.join(path.dirname(vers), `.${path.basename(vers).slice(0, 80)}.${crypto.randomBytes(5).toString('hex')}.nexus-tmp`);
  try {
    await fs.copyFile(de, tmp, fs.constants.COPYFILE_EXCL);
    if (await empreinte(tmp) !== sha256) throw new Error('copie différente de l’original');
    await fs.chmod(tmp, ((mode ?? (await fs.stat(de)).mode) & 0o777) | 0o200);
    const maintenant = new Date();
    await fs.utimes(tmp, maintenant, maintenant);
    await renameWithRetry(tmp, vers);
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => {});
  }
}

const restaurations = new Set();

/**
 * Restaure un snapshot après copie vérifiée des fichiers remplacés. Tout ou rien.
 */
export async function executeRestore(project, snapId) {
  assertSafeId(project.id);
  if (restaurations.has(project.id)) throw refus('Une restauration de ce projet est déjà en cours.');
  restaurations.add(project.id);
  try {
    return await restaurer(project, snapId);
  } finally {
    restaurations.delete(project.id);
  }
}

async function restaurer(project, snapId) {
  const { root, items, abimes, obstacles } = await planifier(project, snapId);
  if (abimes.length) throw refus(`Cette sauvegarde est abîmée (${citer(abimes)}). Rien n’a été modifié.`);
  if (obstacles.length) throw refus(`Restauration impossible pour ${citer(obstacles)} : fichier verrouillé, remplacé par un dossier ou situé hors du projet. Rien n’a été modifié.`);

  const remplaces = items.filter((i) => i.etat === 'remplace');
  const recrees = items.filter((i) => i.etat === 'recree');
  const bilan = { restoredSnapshotId: snapId, restoredCount: items.length, remplaces: remplaces.length, recrees: recrees.length };
  if (!remplaces.length && !recrees.length) return { ...bilan, safetyBackup: null };

  let safetyBackup;
  const gardes = new Map();
  try {
    safetyBackup = await createSnapshot(
      { ...project, path: root },
      `auto-avant-restauration-${snapId.slice(0, 19)}`,
      { autoBackup: true, obligatoires: remplaces.map((i) => i.relPath) },
    );
    for (const f of (await readManifest(project.id, safetyBackup.id)).files) gardes.set(f.relPath, f.sha256);
  } catch (err) {
    throw refus(`La copie de sécurité a échoué (${err?.code || err?.message || 'erreur'}). Rien n’a été modifié.`);
  }
  const securite = path.join(getSnapshotDir(project.id, safetyBackup.id), 'files');

  const faits = [];
  try {
    for (const i of [...remplaces, ...recrees]) {
      if (i.etat === 'remplace') {
        // Une IA ou un éditeur a pu écrire depuis la copie : ce contenu-là n'est protégé nulle part.
        if (!gardes.has(i.relPath) || await empreinte(i.dst) !== gardes.get(i.relPath)) throw new Error(`${i.relPath} a changé pendant l’opération`);
      } else {
        if (await fs.lstat(i.dst).then(() => true, (e) => e?.code !== 'ENOENT')) throw new Error(`${i.relPath} est apparu pendant l’opération`);
        await fs.mkdir(path.dirname(i.dst), { recursive: true });
      }
      if (!await parentDansProjet(root, i.dst)) throw new Error(`${i.relPath} ne mène plus dans le projet`);
      await mettreEnPlace({ de: i.src, vers: i.dst, sha256: i.sha256, mode: i.mode });
      faits.push(i);
    }
  } catch (err) {
    const rates = [];
    for (const i of faits.reverse()) {
      try {
        // Ne toucher qu'à ce que cette restauration a écrit.
        if (await empreinte(i.dst) !== i.sha256) { rates.push(i.relPath); continue; }
        if (i.etat === 'recree') await fs.rm(i.dst);
        else await mettreEnPlace({ de: path.join(securite, i.relPath), vers: i.dst, sha256: gardes.get(i.relPath), mode: i.mode });
      } catch {
        rates.push(i.relPath);
      }
    }
    const motif = err?.code ? `écriture refusée (${err.code})` : err?.message || 'erreur';
    throw refus(rates.length
      ? `Restauration interrompue : ${motif}. À vérifier : ${citer(rates)}. L’état d’avant est dans la sauvegarde « ${safetyBackup.label} ».`
      : `Restauration annulée : ${motif}. Tes fichiers sont revenus à leur état d’avant.`);
  }

  return { ...bilan, safetyBackup };
}
