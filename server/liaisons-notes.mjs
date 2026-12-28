// Une installation, un coffre dédié, un seul écrivain NEXUS. Les projets existants
// ne sont jamais réécrits pour y stocker des chemins, des modes ou des permissions.
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { directory, validLabel } from './fichiers-notes.mjs';
import { ensure, atomJson, fail, readJson, createDisk } from './coffre.mjs';
import { initializeMemory, createMemory, verifyMemory, checkMode } from './memoire-notes.mjs';
import { ROOT_DIR, getDataPaths } from './config.mjs';
import { getProjects } from './store.mjs';
import { isForbiddenContextPath, isLocalProject } from './project-context.mjs';
import { assertSafeId, sanitizeSlug } from './security.mjs';

const same = (a, b) => path.relative(a, b) === '';
const inside = (root, file) => {
  const rel = path.relative(root, file);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
};
const unique = (list, id) => {
  const matches = list.filter((p) => p.id === id);
  if (matches.length !== 1) throw fail('Projet absent ou ambigu.', 403);
  return matches[0];
};
const uuid = (id) => typeof id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id);
const denied = () => fail('Projet non relié, déplacé ou indisponible. Vérifie la liaison dans Projets.', 403);
const occupied = () => fail('Ce coffre est déjà utilisé par une autre instance de NEXUS.', 409);
const stale = () => fail('Les réglages du coffre ont changé. Actualise NEXUS.', 409);
const defaultVault = () => path.join(os.homedir(), 'NEXUS-Obsidian', 'Coffre');
const exists = async (file) =>
  fs.lstat(file).then(
    () => true,
    (e) => {
      if (e.code === 'ENOENT') return false;
      throw e;
    },
  );
function eligible(p) {
  return !!p && isLocalProject(p) && !p.privacyCheck && typeof p.path === 'string' && path.isAbsolute(p.path);
}
function requireLocal(pathname) {
  if (
    typeof pathname !== 'string' ||
    !path.isAbsolute(pathname) ||
    /^[/\\]{2}/.test(pathname) ||
    /[\x00-\x1f<>|?*"]/.test(pathname) ||
    pathname.slice(2).includes(':') ||
    isForbiddenContextPath(pathname) ||
    pathname.split(/[/\\]/).some((s) => s === '..' || s === '.' || /[. ]$/.test(s))
  )
    throw fail('Choisis un dossier local absolu, sans redirection ni nom sensible.');
  return path.resolve(pathname);
}
function checkLocation(vault, projects) {
  for (const root of [
    ROOT_DIR,
    getDataPaths().dataDir,
    ...projects.filter((p) => isLocalProject(p) && p.path && path.isAbsolute(p.path)).map((p) => p.path),
  ]) {
    if (inside(root, vault) || inside(vault, root))
      throw fail('Le coffre doit rester hors de NEXUS, de ses données et de tes projets.', 409);
  }
}
async function createEmpty(vault) {
  // Valider l’ancêtre réel avant de créer quoi que ce soit, même le dossier parent.
  let ancestor = vault;
  while (!(await exists(ancestor))) {
    const next = path.dirname(ancestor);
    if (next === ancestor) throw fail('Emplacement indisponible.');
    ancestor = next;
  }
  await directory(ancestor);
  for (const name of path.relative(ancestor, vault).split(path.sep).filter(Boolean)) {
    ancestor = await ensure(path.join(ancestor, name));
  }
  const entries = await fs.readdir(vault);
  // Le Finder peut ajouter son fichier de présentation dans un dossier vide.
  // Seul ce fichier ordinaire est toléré. Il n’est ni lu, ni supprimé.
  if (process.platform === 'darwin' && entries.length === 1 && entries[0] === '.DS_Store') {
    const st = await fs.lstat(path.join(vault, '.DS_Store'));
    if (st.isFile() && st.nlink === 1) return;
  }
  if (entries.length)
    throw fail(
      'Ce dossier contient déjà des fichiers. Choisis un nouveau coffre vide, sans importer tes autres notes.',
      409,
    );
}
async function acquire(vault, owner) {
  const root = await directory(path.join(await directory(vault), '.nexus'));
  if ((await readJson(path.join(root, 'coffre.json'), null))?.owner !== owner) throw denied();
  const file = path.join(root, 'instance.json');
  const nonce = randomUUID();
  const prior = await readJson(file, null);
  if (prior) {
    if (!Number.isSafeInteger(prior.pid) || prior.pid < 1 || prior.host !== os.hostname() || !uuid(prior.nonce))
      throw occupied();
    try {
      process.kill(prior.pid, 0);
      throw occupied();
    } catch (e) {
      if (e.code !== 'ESRCH') throw occupied();
    }
    if ((await readJson(file, null))?.nonce !== prior.nonce) throw occupied();
    await fs.unlink(file);
  }
  try {
    await fs.writeFile(file, JSON.stringify({ host: os.hostname(), pid: process.pid, nonce }), { flag: 'wx' });
  } catch {
    throw occupied();
  }
  const verify = async () => {
    await directory(vault);
    await directory(root);
    if (
      (await readJson(path.join(root, 'coffre.json'), null))?.owner !== owner ||
      (await readJson(file, null))?.nonce !== nonce
    )
      throw occupied();
  };
  return {
    verify,
    release: async () => {
      await verify();
      await fs.unlink(file);
    },
  };
}

export function createBindings(port) {
  const data = getDataPaths().dataDir,
    hidden = path.join(data, '.local'),
    dir = path.join(hidden, 'obsidian');
  const file = path.join(dir, 'liaisons.json');
  const guards = path.join(dir, 'temoins');
  let lease = null,
    settings = null,
    disk = null,
    memory = null,
    closed = false;
  const folders = Object.create(null);
  const known = async () => {
    await directory(data);
    await directory(hidden);
    await directory(dir);
    const s = await readJson(file, null);
    if (!s || s.schema !== 1 || !uuid(s.owner) || !Number.isSafeInteger(s.revision) || !Array.isArray(s.projects))
      throw stale();
    requireLocal(s.vault);
    const ids = new Set(),
      names = new Set();
    for (const entry of s.projects) {
      assertSafeId(entry.id);
      if (
        !uuid(entry.binding) ||
        !validLabel(entry.folder) ||
        typeof entry.path !== 'string' ||
        !path.isAbsolute(entry.path) ||
        ids.has(entry.id) ||
        names.has(entry.folder.toLowerCase())
      )
        throw stale();
      ids.add(entry.id);
      names.add(entry.folder.toLowerCase());
    }
    return s;
  };
  const unchanged = async () => {
    if (closed || !settings || JSON.stringify(await known()) !== JSON.stringify(settings)) throw stale();
  };
  function update(s) {
    settings = s;
    for (const id of Object.keys(folders)) delete folders[id];
    for (const row of s.projects) if (row.active === true) folders[row.id] = row.folder;
    if (!disk) {
      disk = createDisk({ vault: s.vault, folders, port, project: context });
      memory = createMemory(disk);
    }
  }
  async function load() {
    if (settings) {
      await unchanged();
      return true;
    }
    if (!(await exists(file))) return false;
    update(await known());
    return true;
  }
  async function checkVault() {
    await unchanged();
    if (!lease) lease = await acquire(settings.vault, settings.owner);
    await lease.verify();
    await directory(guards);
  }
  async function context(id) {
    if (!Object.hasOwn(folders, assertSafeId(id))) throw denied();
    const row = unique(settings.projects, id);
    const projects = await getProjects();
    const p = unique(projects, id);
    if (!eligible(p) || !same(p.path, row.path)) throw denied();
    checkLocation(settings.vault, projects);
    await directory(p.path);
    await checkVault();
    const root = await directory(path.join(settings.vault, row.folder));
    const meta = await directory(path.join(dir, row.binding));
    return { p, id, root, meta, binding: row.binding, guard: path.join(guards, row.binding + '.json') };
  }
  async function apply(rows) {
    await unchanged();
    const s = { ...settings, projects: rows, revision: settings.revision + 1 };
    await atomJson(file, s);
    update(s);
    if (!Object.keys(folders).length && lease) {
      await lease.release().catch(() => {});
      lease = null;
    }
  }
  async function setup(vault, projects) {
    checkLocation(vault, projects);
    await directory(data);
    await ensure(hidden);
    await ensure(dir);
    await ensure(guards);
    if ((await fs.readdir(dir)).some((name) => name !== 'temoins') || (await fs.readdir(guards)).length)
      throw stale();
    await createEmpty(vault);
    const s = { schema: 1, owner: randomUUID(), vault, projects: [], revision: 0 };
    const marker = await ensure(path.join(vault, '.nexus'));
    await atomJson(path.join(marker, 'coffre.json'), { owner: s.owner });
    await atomJson(file, s);
    update(s);
  }
  async function connect({ projectId: id, vault, revision, mode }) {
    assertSafeId(id);
    if (mode !== undefined) checkMode(mode);
    const projects = await getProjects();
    const p = unique(projects, id);
    if (!eligible(p) || p.editPolicy === 'none')
      throw fail(
        'Choisis un projet local autorisé en écriture et sans contrôle de confidentialité particulier.',
        403,
      );
    await directory(p.path);
    if (!(await load())) {
      if (revision !== 0) throw stale();
      await setup(requireLocal(vault), projects);
    }
    if (revision !== settings.revision || (vault && !same(settings.vault, requireLocal(vault)))) throw stale();
    checkLocation(settings.vault, projects);
    await checkVault();
    const previous = settings.projects.find((r) => r.id === id);
    if (previous) {
      if (!same(previous.path, p.path) || previous.active) throw denied();
      const c = {
        meta: await directory(path.join(dir, previous.binding)),
        binding: previous.binding,
        guard: path.join(guards, previous.binding + '.json'),
      };
      await directory(path.join(settings.vault, previous.folder));
      const saved = await verifyMemory(c);
      if (mode !== undefined && saved.mode !== mode)
        throw fail('La reconnexion reprend le mode précédent. Modifie-le ensuite dans Mémoire.', 409);
      await apply(settings.projects.map((r) => (r === previous ? { ...r, active: true } : r)));
    } else {
      const binding = randomUUID();
      const label = validLabel(p.name) && p.name.length <= 70 ? p.name : sanitizeSlug(p.name || id).slice(0, 60);
      let folder = label;
      if (!validLabel(folder)) folder = 'Projet';
      if ((await fs.readdir(settings.vault)).some((n) => n.toLowerCase() === folder.toLowerCase()))
        folder += ' - ' + binding.slice(0, 8);
      disk.verifyFolder(id, folder);
      await fs.mkdir(path.join(settings.vault, folder));
      const meta = await ensure(path.join(dir, binding));
      await initializeMemory({ meta, binding, guard: path.join(guards, binding + '.json') }, mode);
      await apply([...settings.projects, { id, path: p.path, folder, binding, active: true }]);
    }
    return info();
  }
  // La déconnexion ne dépend ni de la présence du coffre ni de la santé du registre.
  async function disconnect({ projectId: id = '', revision }) {
    if (!(await load()) || settings.revision !== revision) throw stale();
    if (typeof id !== 'string' || (id && !Object.hasOwn(folders, id))) throw denied();
    await apply(settings.projects.map((r) => (!id || id === r.id ? { ...r, active: false } : r)));
    return info();
  }
  async function info() {
    const base = {
      folders: Object.create(null),
      modes: Object.create(null),
      issues: Object.create(null),
      linked: [],
      suspended: [],
      revision: 0,
      suggestion: defaultVault(),
      name: '',
      vault: '',
    };
    if (!(await load())) return base;
    Object.assign(base, {
      name: path.basename(settings.vault),
      vault: settings.vault,
      revision: settings.revision,
    });
    for (const r of settings.projects) {
      if (!r.active) {
        base.suspended.push(r.id);
        continue;
      }
      base.linked.push(r.id);
      try {
        base.modes[r.id] = await memory.check(r.id);
        base.folders[r.id] = r.folder;
      } catch (e) {
        base.issues[r.id] = e.statusCode ? e.message : 'Coffre inaccessible. Vérifie le dossier et le registre.';
      }
    }
    return base;
  }
  async function scope(cwd, id) {
    assertSafeId(id);
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw denied();
    const real = await directory(cwd);
    const matches = (await getProjects())
      .filter((p) => isLocalProject(p) && p.path && path.isAbsolute(p.path) && inside(p.path, real))
      .sort((a, b) => path.resolve(b.path).length - path.resolve(a.path).length);
    if (!matches.length || matches[0].id !== id || (matches[1] && same(matches[0].path, matches[1].path)))
      throw denied();
    return (await context(id)).binding;
  }
  return {
    load,
    connect,
    disconnect,
    info,
    scope,
    context,
    folders,
    // Détacher une liaison sous verrou ne doit pas déclencher la reprise de ses notes.
    get revision() {
      return settings?.revision ?? 0;
    },
    get memory() {
      return memory;
    },
    get disk() {
      return disk;
    },
    get vault() {
      return settings?.vault;
    },
    async close() {
      closed = true;
      await lease?.release().catch(() => {});
      lease = null;
    },
  };
}
