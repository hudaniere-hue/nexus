import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { api } from '../public/js/api.mjs';
import { cibleAtelier } from '../public/js/atelier-pont.mjs';
import { textesEnAttente } from '../public/js/texte-en-attente.mjs';

const suivant = () => new Promise(resolve => setImmediate(resolve));
const origine = 'http://127.0.0.1:49137';
const etat = {
  disponible: true, configure: true, url: origine, environmentId: 'env',
  providers: [{ id: 'claudeAgent' }, { id: 'antigravity' }],
};

class Element extends EventTarget {
  value = '';
  hidden = true;
  checked = true;
  classList = { toggle() {}, contains: () => false };
  getAttribute(nom) { return this[nom]; }
  setAttribute(nom, valeur) { this[nom] = valeur; }
  set innerHTML(html) { this.value = html.match(/<option value="([^"]*)" selected/)?.[1] || ''; }
  querySelector() { return null; }
  replaceChildren() {}
  focus() {}
  fire(type) { this.dispatchEvent(new Event(type, { cancelable: true })); }
}

test('Tiroir NEXUS · les réglages, le texte et les résultats des lancements restent affectés au bon projet', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // Isoler le panneau F10 et son flux SSE. Le vrai formulaire, la navigation et la passerelle communiquent ensemble.
  const panneau = new URL('../public/js/views/t3-apercu.mjs', import.meta.url).href;
  const doublure = registerHooks({
    load(url, contexte, suite) {
      if (url !== panneau) return suite(url, contexte);
      return {
        shortCircuit: true, format: 'module',
        source: 'export function initApercu() {} export function ouvrirApercuPanel() {} ' +
          'export function setApercuProject() {} export function toggleApercuPanel() {}',
      };
    },
  });
  const { montrerT3, ouvrirDansT3 } = await import('../public/js/views/t3.mjs').finally(() => doublure.deregister());
  const elements = new Map([
    't3-zone', 't3-drawer', 't3-drawer-msg', 't3-drawer-close', 't3-submit-btn', 't3-projet', 'nc-passage',
    't3-modele', 't3-effort', 't3-avec-contexte', 't3-texte', 't3-cadre', 't3-ctx-summary', 't3-offline',
    't3-offline-title', 't3-offline-detail', 't3-offline-dot', 't3-retry-btn', 't3-notes-btn', 't3-snap-btn',
    't3-notes-drawer', 't3-compose-btn',
  ].map(id => [id, new Element()]));
  const $ = id => elements.get('t3-' + id);
  const [claude, agy] = etat.providers.map(({ id }) => Object.assign(new Element(), { 'data-t3-provider': id }));
  const appels = [], alertes = [], messages = [];
  const cadre = $('cadre').contentWindow = { postMessage: (data, origin) => messages.push({ data, origin }) };
  globalThis.document = Object.assign(new Element(), {
    body: new Element(), documentElement: { dataset: {} }, getElementById: id => elements.get(id) || null,
    querySelectorAll: selecteur => selecteur === '[data-t3-provider]' ? [claude, agy] : [],
  });
  globalThis.window = new EventTarget();
  globalThis.location = new URL('http://127.0.0.1:49317');
  globalThis.Option = class {};
  t.after(async () => {
    await montrerT3(false);
    for (const nom of ['window', 'document', 'location', 'Option']) delete globalThis[nom];
  });
  t.mock.method(globalThis, 'fetch', () => { throw Error('Réseau interdit dans cette fixture.'); });
  t.mock.method(api, 'getProjectContext', async () => ({ etatVide: true }));
  const verifier = t.mock.method(api, 't3Etat', async () => etat);
  const identifier = t.mock.method(api, 't3Affiche', async ({ fil }) => ({ connu: true, projetId: fil === 'f-1' ? 'un' : 'deux' }));
  t.mock.method(api, 't3Discuter', async demande => { appels.push(demande); return { page: origine + '/env/lance' }; });
  const data = { projects: [
    { id: 'un', name: 'Un', path: 'Un', context: { preferred: { agent: 'agy', model: 'gemini-4-carbon', effort: 'high' } } },
    { id: 'deux', name: 'Deux', path: 'Deux' },
  ] };
  const ctx = { activeView: () => 't3', notify: (message, nature) => alertes.push({ message, nature }) };
  const ouvrir = (projectId, text = '') => ouvrirDansT3({ projectId, compose: true, text }, data, ctx);
  const taper = texte => { $('texte').value = texte; $('texte').fire('input'); };
  assert.deepEqual(textesEnAttente(), []);
  const navigation = async (chemin, source = cadre, origin = origine) => {
    window.dispatchEvent(Object.assign(new Event('message'), {
      source, origin, data: { type: 'nexus-t3', version: 1, chemin, projetT3: '' },
    }));
    await suivant();
  };
  await montrerT3(true, data, ctx);
  await navigation('/env/f-1', {});
  await navigation('/env/f-1', cadre, 'null');
  assert.equal(cibleAtelier(), null);
  await navigation('/env/f-1');
  assert.equal(cibleAtelier().projectId, 'un');
  assert.equal($('projet').value, 'un');
  assert.match($('notes-btn').title, /Un/);
  assert.match($('snap-btn').title, /Un/);
  await ouvrir('un', 'Première demande');
  assert.equal($('modele').value, 'gemini-4-carbon');
  assert.equal($('effort').value, 'high');
  $('avec-contexte').checked = false;
  $('avec-contexte').fire('change');
  assert.match($('ctx-summary').textContent, /Aucun contexte/);

  const attente = Promise.withResolvers();
  verifier.mock.mockImplementationOnce(() => attente.promise);
  $('drawer').fire('submit');
  $('drawer').fire('submit');
  assert.equal($('submit-btn').disabled, true);
  assert.match($('drawer-msg').textContent, /Vérification/);
  taper('Deuxième demande');
  claude.fire('click');
  $('modele').value = 'claude-opus-5-5';
  $('modele').fire('change');
  $('effort').value = 'max';
  $('effort').fire('change');
  $('avec-contexte').checked = true;
  $('avec-contexte').fire('change');
  await ouvrir('deux', 'Pour deux');
  assert.equal($('submit-btn').disabled, false);
  assert.equal($('modele').value, 'claude-sonnet-5-5');
  assert.equal($('texte').value, 'Pour deux');
  // Recharger la page effacerait ces textes : elle doit le savoir, sans exposer leur contenu.
  assert.deepEqual(textesEnAttente(), ['une demande pour l’Atelier']);
  assert.equal(appels.length, 0);
  attente.resolve(etat);
  await suivant();
  assert.deepEqual(appels, [{
    projet: 'un', texte: 'Première demande', provider: 'antigravity', modele: 'gemini-4-carbon',
    effort: 'high', avecContexte: false,
  }]);
  assert.match(alertes.at(-1).message, /Un.*sans le contexte NEXUS/);
  assert.equal($('drawer').hidden, false);
  assert.equal($('texte').value, 'Pour deux');
  assert.ok(messages.every(m => m.data.type !== 'nexus-aller'));
  await ouvrir('un');
  assert.equal($('texte').value, 'Deuxième demande');
  assert.equal($('modele').value, 'claude-opus-5-5');
  assert.equal($('effort').value, 'max');
  assert.equal($('avec-contexte').checked, true);
  const seconde = Promise.withResolvers();
  verifier.mock.mockImplementationOnce(() => seconde.promise);
  $('drawer').fire('submit');
  taper('Troisième demande');
  seconde.resolve(etat);
  await suivant();
  assert.equal(appels[1].texte, 'Deuxième demande');
  assert.equal(appels[1].provider, 'claudeAgent');
  assert.equal($('texte').value, 'Troisième demande');
  assert.equal($('drawer').hidden, false);
  assert.match(alertes.at(-1).message, /avec le contexte NEXUS/);
  await ouvrir('deux', 'Un modèle');
  assert.equal($('texte').value, 'Pour deux\n\nUn modèle');
  verifier.mock.mockImplementationOnce(async () => ({ ...etat, disponible: false }));
  $('drawer').fire('submit');
  await suivant();
  assert.equal(appels.length, 2);
  assert.equal(alertes.at(-1).nature, 'err');
  assert.match($('drawer-msg').textContent, /n’est pas prêt/);
  assert.equal($('texte').value, 'Pour deux\n\nUn modèle');
  assert.equal(cibleAtelier(), null);
  $('drawer').fire('submit');
  await suivant();
  assert.equal($('texte').value, '');
  assert.equal($('drawer').hidden, true);
  assert.equal(appels[2].projet, 'deux');
  assert.equal(messages.filter(m => m.data.type === 'nexus-aller').length, 1);
  await navigation('/env/lance');
  assert.equal(cibleAtelier().projectId, 'deux');
  await navigation('/settings');
  assert.equal(cibleAtelier(), null);
  await ouvrir('un');
  assert.equal($('texte').value, 'Troisième demande');
  const projetEnCours = Promise.withResolvers();
  identifier.mock.mockImplementationOnce(() => projetEnCours.promise);
  await navigation('/env/f-2');
  assert.equal(cibleAtelier(), null);
  assert.equal($('notes-btn').disabled, true);
  assert.equal($('snap-btn').disabled, true);
  assert.equal($('submit-btn').disabled, true);
  projetEnCours.resolve({ connu: true, projetId: 'deux' });
  await suivant();
  assert.equal(cibleAtelier().projectId, 'deux');
  assert.equal($('texte').value, '');
  assert.match($('notes-btn').title, /Deux/);
  await navigation('/env/f-1');
  assert.equal($('texte').value, 'Troisième demande');
  verifier.mock.mockImplementationOnce(async () => ({ ...etat, lectureSeule: true, diagnostic: 'T3 incompatible' }));
  $('drawer').fire('submit');
  await suivant();
  assert.equal(appels.length, 3);
  assert.equal($('texte').value, 'Troisième demande');
  assert.equal($('compose-btn').disabled, true);
  assert.equal($('retry-btn').hidden, true);
  assert.equal($('offline-detail').textContent, 'T3 incompatible');
});
