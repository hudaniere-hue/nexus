import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validBindings, defaults, describe } from '../dot-hub/integration/nexus/bindings.mjs';
import { voiceHost, savedBindings } from '../dot-hub/integration/nexus/voice-host.mjs';

test('Touches · valeurs admissibles et libellés natifs', () => {
  assert.ok(validBindings(defaults));
  for (const list of [
    null,
    {},
    [],
    [...defaults, '1.88', '3.55'],
    [...defaults, '1.13'],
    [...defaults, '3.32'],
    ['3.32', '3.32', '3.35'],
    ['1.115', '3.77', '3.35'],
    ['1.123', '3.77', '3.35'],
    ['0.65', '3.77', '3.35'],
    ['3.65;', '3.77', '3.35'],
  ])
    assert.equal(validBindings(list), false);
  assert.match(describe(defaults, true), /Contrôle \+ Option \+ Espace/);
  assert.ok(validBindings([...defaults, '2.13']));
  assert.match(describe([...defaults, '2.13'], true), /Valider l’envoi T3 · Contrôle \+ Entrée/);
  assert.match(describe(['6.119', '5.65', '3.38']), /Ctrl \+ Maj \+ F8/);
});
test('Touches · boutons latéraux distincts du clavier, avec modificateur obligatoire', () => {
  const mouse = ['2.5', '2.32', '2.6'];
  assert.ok(validBindings(mouse));
  assert.ok(validBindings(['2.6', '3.6', '1.5']));
  assert.match(describe(mouse), /Appeler · Ctrl \+ Souris 4 .*Raccrocher · Ctrl \+ Souris 5/);
  assert.match(describe(mouse, true), /Contrôle \+ Souris 4/);
  assert.match(describe(['2.33', '2.32', '2.34']), /PgUp \(clavier\).*PgDn \(clavier\)/);
  for (const bad of ['2.1', '2.2', '2.4', '2.7', '2.05', '0.5', '4.6', '2.6'])
    assert.equal(validBindings([bad, '2.32', '2.6']), false);
});
test('Touches · enregistrement atomique et reprise après conflit sans ouvrir de micro', async (t) => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dot-keys-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const native = [];
  const host = voiceHost(root, 'test', (_, list) => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
    native.push(list);
    child.stdin.on('finish', () => {
      child.stdout.end();
      child.emit('close', 0);
    });
    queueMicrotask(() =>
      child.stdout.write(
        list[0] === '--validate'
          ? list[1] === '2.65'
            ? 'keys-\n'
            : 'keys-1\n'
          : list[0] === '3.77'
            ? 'keys-23\n'
            : 'keys-123\n',
      ),
    );
    return child;
  });
  const res = new PassThrough();
  res.resume();
  host.connect(res);
  await new Promise((ok) => setImmediate(ok));
  async function change(list) {
    const req = new PassThrough();
    const body = JSON.stringify(list);
    req.headers = { 'content-type': 'text/plain', 'content-length': String(body.length) };
    req.end(body);
    let status;
    await host.change(
      req,
      {
        writeHead(code) {
          status = code;
        },
        end() {},
      },
      'http://localhost:4242',
    );
    return status;
  }
  const keys = ['2.5', '2.32', '2.6'];
  assert.equal(await change(keys), 200);
  assert.deepEqual(savedBindings(root), keys);
  assert.equal(await change(['3.77', '3.66', '3.67']), 409);
  assert.deepEqual(native.at(-1), keys);
  assert.deepEqual(savedBindings(root), keys);
  assert.equal(await change(['3.77', '3.77', '3.67']), 400);
  assert.equal(await change([...keys, '2.65']), 409);
  assert.deepEqual(savedBindings(root), keys);
  assert.equal(await change([...keys, '2.13']), 200);
  assert.deepEqual(native.at(-1), keys);
  assert.deepEqual(savedBindings(root), [...keys, '2.13']);
  assert.equal(await change(keys), 200);
  assert.deepEqual(savedBindings(root), keys);
  await host.close();
});
