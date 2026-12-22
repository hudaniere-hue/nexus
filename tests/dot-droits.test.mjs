import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { linkMail } from '../installation/dot-hub.mjs';
import { cockpit } from '../dot-hub/integration/nexus/host.mjs';
import { hubVersion } from '../dot-hub/integration/nexus/hub.mjs';
import { mailbox } from '../dot-hub/integration/nexus/mail.mjs';
import { projects, responder } from '../dot-hub/integration/nexus/personal.mjs';
import { prepareHub } from '../dot-hub/integration/nexus/policy.mjs';
import { BRANCHE } from '../server/veilleur-veille.mjs';
import { notifierMac } from '../server/veilleur.mjs';
import { fakeGmail } from './faux-gmail.mjs';

function profil(t, options = {}, mail = false) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'dot-droits-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const vault = join(base, 'coffre'), root = join(base, 'hub');
  mkdirSync(vault);
  mkdirSync(root);
  writeFileSync(join(root, 'dot-options.json'), JSON.stringify({ enabled: true, vault, projects: 'all-state-journal', ...options }));
  if (mail) writeFileSync(join(root, 'courrier.json'), JSON.stringify({ schema: 1, cle: 'x' }));
  prepareHub(root, join(base, 'prive'));
  const config = join(root, 'user', '.gemini', 'config');
  const file = (f) => readFileSync(join(config, f), 'utf8');
  return { base, root, file, allow: JSON.parse(file('config.json')).userSettings.globalPermissionGrants.allow };
}
const names = (list) => list.filter((x) => x.startsWith('mcp(')).map((x) => x.slice(18, -1));

test('Droits · serveur réel, consignes et autorisations proposent la même liste', (t) => {
  const agents = ['dot_bilan', 'dot_suivre', 'dot_t3_fils'], replies = ['dot_t3_preparer', 'dot_t3_confirmer'];
  const mails = ['dot_mails', 'dot_mail_lire', 'dot_mail_preparer', 'dot_mail_envoyer'];
  for (const [t3, mail] of [[null, false], [{ enabled: true, home: tmpdir(), version: '0.1.16', reply: false }, false], [{ enabled: true, home: tmpdir(), version: '0.1.16', reply: true }, true]]) {
    const p = profil(t, { t3 }, mail);
    const server = JSON.parse(p.file('mcp_config.json')).mcpServers['dot-personnel'];
    const input = [{ method: 'initialize' }, { method: 'tools/list' }].map((x) => JSON.stringify({ jsonrpc: '2.0', id: 1, ...x })).join('\n') + '\n';
    const r = spawnSync(server.command, server.args, { input, encoding: 'utf8', windowsHide: true, timeout: 8000 });
    assert.equal(r.status, 0, r.stderr);
    const shown = JSON.parse(r.stdout.trim().split('\n')[1]).result.tools.map((x) => x.name);
    assert.deepEqual(shown.filter((n) => n !== 'dot_oublier').sort(), names(p.allow).sort());
    for (const n of agents) assert.equal(shown.includes(n), !!t3, n);
    for (const n of replies) assert.equal(shown.includes(n), !!t3?.reply, n);
    for (const n of mails) {
      assert.equal(shown.includes(n), mail, n);
      assert.equal(p.file('AGENTS.md').includes(n.slice(4) + '('), mail, n);
    }
    assert.ok(!shown.includes('dot_chercher'), 'aucun index de sources dans une installation ordinaire');
    assert.ok(shown.includes('dot_rappeler') && shown.includes('dot_aide'));
    assert.ok(p.file('AGENTS.md').length < 4900, String(p.file('AGENTS.md').length));
    // La preuve « Oui, envoie » est posée dès qu'un envoi devient possible.
    assert.equal(!!JSON.parse(p.file('hooks.json'))['dot-nexus-t3'], !!t3?.reply || mail);
  }
});
test('Droits · un droit retiré disparaît aussi des autorisations gardées', (t) => {
  const p = profil(t, {}, true);
  assert.ok(names(p.allow).includes('dot_mail_envoyer'));
  rmSync(join(p.root, 'courrier.json'));
  prepareHub(p.root, join(p.base, 'prive'));
  const allow = JSON.parse(p.file('config.json')).userSettings.globalPermissionGrants.allow;
  assert.ok(!names(allow).some((n) => n.startsWith('dot_mail')));
  assert.equal(JSON.parse(p.file('hooks.json'))['dot-nexus-t3'], undefined);
});
test('Droits · sans lecture T3, le retour à la maison ne transmet aucun bilan', async () => {
  for (const canView of [false, true]) {
    const reader = projects({ fetcher: async (url) => Response.json(url.endsWith('/presence') ? { presence: 'maison', retour: true } : { priorites: ['Agent bloqué'] }) });
    const respond = responder({ style: () => ({}) }, Object.assign(reader, { canView }));
    await respond({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    const { result } = await respond({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'dot_presence', arguments: { mode: 'maison' } } });
    assert.equal(/Agent bloqué/.test(result.content[0].text), canView);
  }
});
test('Droits · la page du téléphone sait si les réponses aux agents sont autorisées', (t) => {
  for (const [t3, attendu] of [[null, false], [{ enabled: true, reply: false }, false], [{ enabled: true, reply: true }, true]]) {
    const p = profil(t, { t3 });
    assert.equal(cockpit({ profileRoot: p.base }).replies, attendu);
  }
  assert.equal(cockpit({ profileRoot: join(tmpdir(), 'dot-absent') }).replies, false);
});
test('Courrier · une connexion est essayée avant d’être gardée', async (t) => {
  const { root } = profil(t);
  const g = fakeGmail({ mails: [] });
  const same = async (v) => v;
  await assert.rejects(linkMail(g.line.slice(0, -4) + '0000', root, { fetcher: g.fetch, seal: same }), /relier à nouveau/);
  assert.ok(!existsSync(join(root, 'courrier.json')));
  await linkMail(g.line, root, { fetcher: g.fetch, seal: same });
  assert.deepEqual((await mailbox(root, { fetcher: g.fetch, unseal: same }).ask('chercher')).mails, []);
});
test('Hub · correctifs 1.6.x acceptés, autre branche refusée, même repère dans la veille', () => {
  for (const v of ['1.6.1', '1.6.2\n', ' 1.6.14 ', BRANCHE + '.9']) assert.equal(hubVersion(v), true, v);
  for (const v of ['1.7.0', '1.60.1', '2.6.1', '1.6', '1.6.2-beta', '', undefined]) assert.equal(hubVersion(v), false, String(v));
});
test('Mac · notification acceptée par le système', { skip: process.platform !== 'darwin' }, () =>
  notifierMac('Essai', 'Texte avec "guillemets" & $(accents) é'));
