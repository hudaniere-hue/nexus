import test from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../public/js/api.mjs';
import { brancherAtelier, capaciteAtelier, cibleAtelier, insererBrouillon } from '../public/js/atelier-pont.mjs';

const origine = 'http://127.0.0.1:49137';
const chemin = '/env%3A1/fil-1';
const route = { type: 'nexus-t3', version: 1, chemin, projetT3: '' };
const native = {
  type: 'nexus-atelier', version: 1, action: 'cible', chemin,
  projetT3: 't3-un', threadId: 'fil-1', environmentId: 'env:1',
};
const demande = { projectId: 'un', threadId: 'fil-1', environmentId: 'env:1', texte: 'Relire, ne pas envoyer' };
const conserver = { ...native, action: 'conserver', messageId: 'm1', format: 'html', contenu: '<i>Essai</i>' };
const projet = { ...native, action: 'projet', section: 'etat' };
const suivant = () => new Promise(resolve => setImmediate(resolve));

function atelier(t) {
  const evenements = [], messages = [], affiches = [];
  const parent = globalThis.window = new EventTarget();
  for (const nom of ['cible-atelier', 'capacite-atelier', 'projet', 'conserver'])
    parent.addEventListener('nexus:' + nom, e => evenements.push([nom, e.detail]));
  const cadre = { origine, chemin, environnement: 'env:1', pret: true };
  const cadreT3 = { postMessage: (data, origin, ports) => messages.push({ data, origin, ports }) };
  let destination = 'un', visible = true;
  const pont = brancherAtelier({
    cadre, fenetre: () => cadreT3, visible: () => visible,
    local: id => ['un', 'deux'].includes(id), projetActif: () => destination,
    afficher: id => { affiches.push(id); destination = id; },
  });
  const requetes = t.mock.method(api, 't3Affiche', async ({ fil, projetT3 }) => {
    assert.ok(!fil !== !projetT3);
    if (fil === 'fil-1' || projetT3 === 't3-un') return { connu: true, projetId: 'un' };
    if (fil === 'fil-2' || projetT3 === 't3-deux') return { connu: true, projetId: 'deux' };
    return { connu: true, projetId: 'inconnu' };
  });
  t.after(() => {
    pont.oublier();
    delete globalThis.window;
    for (const m of messages) m.ports?.[0]?.close();
  });
  return {
    evenements, messages, affiches, cadre, requetes,
    recevoir: (data, extra) => pont.recevoir({ data, source: cadreT3, origin: origine, ...extra }),
    masquer: () => { visible = false; },
  };
}

test('T3 standard · le fil est résolu en lecture seule, sans brouillon ni capture automatique', async t => {
  const f = atelier(t);
  await f.recevoir(route, { source: {} });
  await f.recevoir(route, { origin: 'http://localhost:49137' });
  assert.equal(f.requetes.mock.callCount(), 0);
  await f.recevoir(route);
  const c = cibleAtelier();
  assert.deepEqual(c, { projectId: 'un', threadId: 'fil-1', environmentId: 'env:1', projetT3: '', chemin });
  assert.ok(Object.isFrozen(c));
  assert.equal(capaciteAtelier(), 'copie');
  await f.recevoir({ ...route, veille: true });
  assert.equal(f.requetes.mock.callCount(), 1);
  assert.deepEqual(await insererBrouillon(demande), { ok: false, code: 'copie' });
  await f.recevoir(conserver);
  await f.recevoir(projet);
  assert.deepEqual(f.messages, []);
  assert.deepEqual(f.evenements, [['cible-atelier', c], ['capacite-atelier', 'copie']]);
  for (const chemin of ['/settings', '/autre/fil-2', '/env%3A1/%ZZ', '/env%3A1/%2f', '/env%3A1/inconnu']) {
    f.cadre.chemin = chemin;
    await f.recevoir({ ...route, chemin });
    assert.equal(cibleAtelier(), null);
  }
  assert.deepEqual(f.evenements.at(-2), ['cible-atelier', null]);
});

test('T3 natif · route confirmée, double contrôle du projet, un seul port et un accusé explicite', async t => {
  const f = atelier(t);
  await f.recevoir(route);
  await f.recevoir({ ...native, projetT3: 't3-deux' });
  assert.equal(capaciteAtelier(), 'copie');
  await f.recevoir(native);
  assert.equal(cibleAtelier().projetT3, 't3-un');
  assert.equal(capaciteAtelier(), 'native');
  assert.deepEqual(f.evenements.at(-1), ['capacite-atelier', 'native']);
  for (const mauvaise of [{ projectId: 'deux' }, { threadId: 'fil-2' }, { environmentId: '' }, { texte: '\0' }, { texte: 't'.repeat(48001) }])
    assert.equal((await insererBrouillon({ ...demande, ...mauvaise })).ok, false);
  assert.deepEqual(f.messages, []);
  const ajout = insererBrouillon(demande);
  await suivant();
  assert.equal((await insererBrouillon(demande)).code, 'occupe');
  assert.equal(f.messages.length, 1);
  const { data, origin, ports } = f.messages[0];
  assert.deepEqual(data, { ...native, action: 'inserer', texte: demande.texte });
  assert.equal(origin, origine);
  assert.equal(ports.length, 1);
  ports[0].postMessage({ ok: true, code: 'ajoute' });
  assert.deepEqual(await ajout, { ok: true, code: 'ajoute' });
  f.requetes.mock.mockImplementation(async () => ({ connu: true, projetId: 'deux' }));
  assert.deepEqual(await insererBrouillon(demande), { ok: false, code: 'cible' });
  assert.equal(f.messages.length, 1);
  assert.equal(cibleAtelier(), null);
});

test('Seules les actions natives de la bonne iframe passent, avec texte borné et sans lien signé', async t => {
  const f = atelier(t);
  await f.recevoir(route);
  await f.recevoir(native);
  f.evenements.length = 0;
  await f.recevoir(conserver, { source: {} });
  await f.recevoir(conserver, { origin: 'null' });
  await f.recevoir({ ...projet, section: 'executer' });
  for (const ajout of [
    { type: 'autre' }, { version: 2 }, { version: '1' }, { projetT3: 't3-deux' }, { projectId: 'deux' },
    { environmentId: 'autre' }, { threadId: 'fil-2' }, { chemin: '/env%3A1/fil-2' },
    { contenu: '' }, { contenu: '😶'.repeat(1048577) }, { contenu: 'x\0y' }, { contenu: 42 }, { format: 'js' },
    { contenu: '<iframe src="/api/assets/secret/a.html"></iframe>' },
    { sourcePath: 'a.html?sig=secret' }, { contenu: '<a href="x?i=1&amp;X-Amz-Signature=secret">lien</a>' },
    { sourcePath: '../rapport.md' }, { sourcePath: 'C:\\externe.txt' }, { contenu: '&#47;api&#47;assets&#47;secret/x' },
    { contenu: '\\u002fapi\\u002fattachments\\u002fupload/secret/x' }, { contenu: 'x%253ftoken%253dsecret' },
    { titre: '?token=secret' }, { runId: {} }, { messageId: ['m1'] }, { attachmentId: '../m1' },
  ]) await f.recevoir({ ...conserver, ...ajout });
  assert.deepEqual(f.evenements, []);
  for (const section of ['etat', 'journal', 'consignes']) {
    await f.recevoir({ ...projet, section });
    assert.deepEqual(f.evenements.pop(), ['projet', { ...projet, section, projectId: 'un' }]);
  }
  for (const format of ['markdown', 'html', 'svg', 'code', 'text']) {
    await f.recevoir({ ...conserver, format });
    assert.deepEqual(f.evenements.pop(), ['conserver', { ...conserver, format, projectId: 'un' }]);
  }
  assert.deepEqual(f.messages, []);
});

test('Les signaux du relais ne renouvellent pas la capacité native et le silence périme aussi la route', async t => {
  let now = 100;
  t.mock.method(Date, 'now', () => now);
  const f = atelier(t);
  await f.recevoir(native);
  assert.equal(cibleAtelier(), null);
  assert.deepEqual(f.messages[0].data, { type: 'nexus-redire' });
  await f.recevoir(route);
  assert.equal(capaciteAtelier(), 'native');
  now += 9000;
  await f.recevoir({ ...route, veille: true });
  now += 1100;
  assert.equal(capaciteAtelier(), 'copie');
  assert.equal(cibleAtelier().threadId, 'fil-1');
  assert.equal((await insererBrouillon(demande)).ok, false);
  now += 10000;
  assert.equal(cibleAtelier(), null);
  assert.deepEqual(f.evenements.at(-2), ['cible-atelier', null]);
});

test('Un brouillon natif périmé ne bascule pas silencieusement vers un collage standard', async t => {
  let now = 100;
  t.mock.method(Date, 'now', () => now);
  const f = atelier(t);
  const chemin = f.cadre.chemin = '/draft/brouillon';
  const brouillon = { ...route, chemin, projetT3: native.projetT3, threadId: 'fil-1', environmentId: 'env:1' };
  await f.recevoir(brouillon);
  assert.equal(capaciteAtelier(), 'brouillon');
  await f.recevoir({ ...native, chemin });
  assert.equal(capaciteAtelier(), 'native');
  now += 8000;
  await f.recevoir({ ...brouillon, veille: true });
  now += 2500;
  assert.equal(capaciteAtelier(), 'copie');
  assert.equal((await insererBrouillon(demande)).ok, false);
  assert.deepEqual(f.messages, []);
});

test('Changement de fil pendant la vérification ou avant l’accusé · jamais de transfert tardif', async t => {
  const f = atelier(t);
  const vers = chemin => { f.cadre.chemin = chemin; return f.recevoir({ ...route, chemin }); };
  const attente = Promise.withResolvers();
  f.requetes.mock.mockImplementationOnce(() => attente.promise);
  const premier = f.recevoir(route);
  await vers('/env%3A1/fil-2');
  attente.resolve({ connu: true, projetId: 'un' });
  await premier;
  assert.deepEqual(f.affiches, ['deux']);
  await vers(chemin);
  await f.recevoir(native);
  const controle = Promise.withResolvers();
  f.requetes.mock.mockImplementationOnce(() => controle.promise);
  const tentative = insererBrouillon(demande);
  await vers('/settings');
  controle.resolve({ connu: true, projetId: 'un' });
  assert.equal((await tentative).ok, false);
  assert.deepEqual(f.messages, []);
  await vers(chemin);
  await f.recevoir(native);
  const enCours = insererBrouillon(demande);
  await suivant();
  f.masquer();
  f.messages[0].ports[0].postMessage({ ok: true, code: 'ajoute' });
  assert.deepEqual(await enCours, { ok: false, code: 'incertain' });
  assert.equal(cibleAtelier(), null);
});

test('Un accusé mal formé ou absent ne vaut jamais confirmation et ne déclenche aucun deuxième collage', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = atelier(t);
  await f.recevoir(route);
  await f.recevoir(native);
  const essai = insererBrouillon(demande);
  await suivant();
  f.messages[0].ports[0].postMessage({ ok: 'true', code: 'ajoute' });
  assert.deepEqual(await essai, { ok: false, code: 'incertain' });
  const silence = insererBrouillon(demande);
  await suivant();
  t.mock.timers.tick(3400);
  assert.deepEqual(await silence, { ok: false, code: 'incertain' });
  assert.equal(f.messages.length, 2);
});
test('Obsidian · insérer uniquement dans le fil reconnu, conserver le texte si la cible change', async t => {
  const { passage } = await import('../public/js/views/notes/passage.mjs');
  const f = atelier(t);
  const elements = new Map();
  function champ(key) {
    if (!elements.has(key)) elements.set(key, Object.assign(new EventTarget(), {
      checked:false, disabled:false, hidden:false, setAttribute() {}, focus() {}, replaceChildren() {}, querySelector:champ,
    }));
    return elements.get(key);
  }
  globalThis.document = { getElementById:champ };
  t.after(() => { champ('[data-close]').onclick?.(); delete globalThis.document; });
  const un = { id:'un', name:'Atlas' };
  const notices = [];
  const ctx = { state:{ projects:[un], obsidian:{folders:{un:'Atlas'}} },
    activeView:()=>'t3', notify:text=>notices.push(text) };
  await f.recevoir(route);
  passage('un', demande.texte, { ctx, currentProject:()=>un, visit(){} });
  const insertion = champ('#nc-insert');
  assert.equal(insertion.hidden,true);
  await f.recevoir(native);
  assert.equal(insertion.hidden,false);
  assert.equal(f.messages.length,0);
  champ('input').checked = true;
  let terminer;
  t.mock.method(api, 'getProjectContext', () => new Promise(resolve => { terminer=resolve; }));
  const lent = insertion.onclick();
  await f.recevoir({ ...route, chemin:'/env%3A1/fil-2' });
  terminer({ preview:'Fiche du projet' });
  await lent;
  assert.equal(f.messages.length,0);
  assert.equal(champ('textarea').value,demande.texte);
  assert.equal(champ('nc-passage').hidden,false);
  champ('input').checked = false;
  await f.recevoir(route);
  await f.recevoir(native);
  const ajout = insertion.onclick();
  await suivant();
  assert.equal(f.messages.length,1);
  assert.deepEqual(f.messages[0].data,{ ...native, action:'inserer', texte:demande.texte });
  f.messages[0].ports[0].postMessage({ok:true, code:'ajoute'});
  await ajout;
  assert.equal(champ('nc-passage').hidden,true);
  assert.match(notices[0],/Aucun envoi/);
});
