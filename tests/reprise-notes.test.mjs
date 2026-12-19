import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { createDisk } from '../server/coffre.mjs';

// Le dossier temporaire de macOS peut passer par /var → /private/var.
// Créer les données de test au chemin physique, sans assouplir les contrôles du coffre.
const tempRoot = await fs.realpath(os.tmpdir());

for (const stage of ['prepared', 'held', 'installed']) {
  test('Arrêt forcé en cours d’écriture puis reprise · ' + stage, async () => {
    const root = await fs.mkdtemp(path.join(tempRoot, 'nx-reprise-'));
    const meta = path.join(root, 'registre');
    const folder = path.join(root, 'Projet');
    const uid = randomUUID();
    try {
      await fs.mkdir(meta);
      await fs.mkdir(folder);
      await fs.writeFile(path.join(folder, 'Test.md'), 'Avant');
      const ctx = { id: 'a', root: folder, meta, p: { id: 'a', name: 'Projet' } };
      const script = [
        'import {createDisk} from ' + JSON.stringify(new URL('../server/coffre.mjs', import.meta.url).href),
        'const ctx=' + JSON.stringify(ctx),
        'const disk=createDisk({vault:' +
          JSON.stringify(root) +
          ',folders:{a:"Projet"},port:4500,checkpoint:async s=>{if(s==="' +
          stage +
          '")process.exit(53)}})',
        'const old=await disk.read(ctx,"Test.md")',
        'await disk.save(ctx,"' + uid + '",{file:"Test.md",version:old.version,text:"Après"})',
      ].join(';\n');
      const out = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        windowsHide: true,
        encoding: 'utf8',
        timeout: 15000,
      });
      assert.equal(out.status, 53, out.stderr);
      const disk = createDisk({ vault: root, folders: { a: 'Projet' }, port: 4500 });
      await disk.recover(ctx);
      await disk.recover(ctx);
      assert.equal((await disk.read(ctx, 'Test.md')).text, stage === 'installed' ? 'Après' : 'Avant');
      const { versions } = await disk.history(ctx, uid);
      assert.equal((await disk.history(ctx, uid, versions[0])).text, 'Avant');
      assert.deepEqual(await fs.readdir(folder), ['Test.md']);
    } finally {
      if (path.dirname(root) === tempRoot && path.basename(root).startsWith('nx-reprise-'))
        await fs.rm(root, { recursive: true, force: true });
    }
  });
}
