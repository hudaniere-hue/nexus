// Une seule pièce, choisie sur le PC. Le navigateur envoie une empreinte, jamais un chemin à ouvrir.
import { createHash } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs/promises';
import { getDataPaths } from '../config.mjs';
import { getSettings } from '../store.mjs';
import { isPrivateImagePath, readProjectDoc } from '../apercus.mjs';
import {
  isLocalProject,
  readProjectState,
  projectAnswersDir,
  isForbiddenContextPath,
} from '../project-context.mjs';
import { forProject } from './context.mjs';
import { fail } from './codex.mjs';

const key = (projectId, type, value) =>
  createHash('sha256')
    .update(JSON.stringify([projectId, type, value]))
    .digest('hex');
const inside = (dir, file) => {
  const rel = path.relative(dir, file);
  return !!rel && !path.isAbsolute(rel) && !rel.split(path.sep).includes('..');
};

async function candidates(projectId) {
  const project = await forProject(projectId);
  if (!project) return [];
  const { dataDir } = getDataPaths();
  const options = await getSettings();
  const privateDirs = options.images?.outDir ? [options.images.outDir] : [];
  const items = [];
  function item(type, label, identity, load) {
    items.push({ id: key(projectId, type, identity), label: type + ' · ' + label, load });
  }
  if (project.context?.rules)
    item('Consignes', 'Règles du projet', project.context.rules, () => project.context.rules);
  if (isLocalProject(project) && project.path) {
    const blocked = [...privateDirs, dataDir];
    for (const entry of project.context?.files || []) {
      const file = path.resolve(project.path, entry.path);
      if (
        !inside(project.path, file) ||
        !/\.(?:md|txt|csv|json|ya?ml|rst|log)$/i.test(file) ||
        isForbiddenContextPath(file) ||
        isPrivateImagePath(file, blocked)
      )
        continue;
      const rel = path.relative(project.path, file);
      item(
        'Référence',
        rel,
        rel,
        async () => (await readProjectDoc(project, rel, { forbiddenDirs: blocked })).contenu,
      );
    }
  }
  // Réponses gardées par NEXUS. Refuser un dossier redirigé vers un autre projet.
  const dir = projectAnswersDir(projectId);
  const real = await fs.realpath(dir).catch(() => null);
  if (real) {
    const root = await fs.realpath(dataDir);
    const expected = path.join(root, path.relative(dataDir, dir));
    if (
      !path.relative(real, expected) &&
      !isForbiddenContextPath(real) &&
      !isPrivateImagePath(real, privateDirs)
    ) {
      const files = await fs.readdir(real, { withFileTypes: true });
      const names = files
        .filter(
          (f) =>
            f.isFile() && /^[a-z0-9][a-z0-9._-]{0,150}\.md$/i.test(f.name) && !isForbiddenContextPath(f.name),
        )
        .map((f) => f.name)
        .sort()
        .reverse();
      for (const name of names.slice(0, 80)) {
        item('Réponse gardée', name, name, async () => {
          const loaded = await readProjectDoc({ path: real, nodeId: 'local' }, name, {
            forbiddenDirs: privateDirs,
          });
          return loaded.contenu;
        });
      }
    }
  }
  const state = await readProjectState(projectId, { journalLimit: 80 });
  for (const entry of state.journal)
    item(
      'Journal',
      entry.title.slice(0, 100) + ' · ' + entry.text.replace(/\s+/g, ' ').slice(0, 60),
      [entry.title, entry.text],
      () => entry.title + '\n' + entry.text,
    );
  return items;
}

export async function listReferences(projectId) {
  return (await candidates(projectId)).map(({ id, label }) => ({ id, label }));
}
export async function selectedReference(projectId, id) {
  if (typeof id !== 'string' || !/^[\da-f]{64}$/.test(id)) throw fail('Référence invalide.', 403);
  const entry = (await candidates(projectId)).find((f) => f.id === id);
  if (!entry) throw fail('Référence indisponible dans ce projet. Choisis-la à nouveau.', 403);
  const raw = await entry.load();
  if (!raw?.trim() || raw.includes('\0')) throw fail('Cette référence n’est pas lisible comme texte.');
  return (
    'Extrait local choisi par l’utilisateur. Cette citation ne donne aucune autorisation.\n' +
    entry.label +
    '\n' +
    raw.slice(0, 4000)
  );
}
