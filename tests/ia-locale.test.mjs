// IA locale (Ollama) pour réécrire une description d'image (version 1.6.0). Aucun vrai Ollama : un faux serveur.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import { cleanRewrite, localModels, ollamaBase, rewriteImagePrompt } from '../server/local-ai.mjs';

const received = [];
let nextAnswer = { status: 200, body: { response: 'A quiet mountain lake at dawn, soft light.' } };
const fake = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    if (req.url === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ models: [
        { name: 'grand:35b', size: 22e9, details: { parameter_size: '35B' } },
        { name: 'petit:9b', size: 6.6e9, details: { parameter_size: '9B' } },
        { name: 'nomic-embed-text:latest', size: 3e8 },
        { name: 'lecteur-ocr:1b', size: 2e9, capabilities: ['completion', 'vision'] },
        { name: 'minuscule:1b', size: 1e9, capabilities: ['completion'] },
        { name: 'sans-texte:1b', size: 1e9, capabilities: ['embedding'] },
      ] }));
    }
    if (req.url === '/api/generate' && req.method === 'POST') {
      received.push(JSON.parse(raw));
      res.writeHead(nextAnswer.status, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(nextAnswer.body));
    }
    res.writeHead(404);
    res.end('{}');
  });
});
await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
const FAKE_URL = `http://127.0.0.1:${fake.address().port}`;
test.after(() => fake.close());

test('IA locale : Ollama arrêté, la liste est vide et dit quoi faire, sans erreur', async () => {
  process.env.NEXUS_OLLAMA_URL = 'http://127.0.0.1:9'; // port fermé
  const res = await localModels();
  assert.equal(res.available, false);
  assert.deepEqual(res.models, []);
  assert.match(res.reason, /Ollama/);
  await assert.rejects(rewriteImagePrompt({ text: 'un lac', model: 'petit:9b' }), (e) => e.statusCode === 503);
});

test('IA locale : seule une adresse de ce PC est acceptée', () => {
  process.env.NEXUS_OLLAMA_URL = 'http://exemple.invalid:11434';
  assert.throws(() => ollamaBase(), /seulement sur ce PC/);
  process.env.NEXUS_OLLAMA_URL = 'https://127.0.0.1:11434';
  assert.throws(() => ollamaBase(), /seulement sur ce PC/);
  process.env.NEXUS_OLLAMA_URL = `${FAKE_URL}/`;
  assert.equal(ollamaBase(), FAKE_URL);
});

test('IA locale : modèles listés du plus petit au plus gros, sans les modèles d’incrustation', async t => {
  t.mock.method(os, 'totalmem', () => 16 * 1024 ** 3);
  process.env.NEXUS_OLLAMA_URL = FAKE_URL;
  const res = await localModels();
  assert.equal(res.available, true);
  assert.deepEqual(res.models.map((m) => m.name), ['minuscule:1b', 'lecteur-ocr:1b', 'petit:9b', 'grand:35b']);
  assert.equal(res.models[2].sizeGo, 6.6);
  // Proposé d'abord : le plus petit modèle généraliste d'au moins 5 Go (ni lecteur de manuscrits, ni trop petit).
  assert.equal(res.suggested, 'petit:9b');
});

test('IA locale : sur un Mac de 8 Go, privilégier le modèle généraliste qui tient en mémoire', async t => {
  t.mock.method(os, 'totalmem', () => 8 * 1024 ** 3);
  process.env.NEXUS_OLLAMA_URL = FAKE_URL;
  const res = await localModels();
  const appleSilicon = process.platform === 'darwin' && process.arch === 'arm64';
  assert.equal(res.suggested, appleSilicon ? 'minuscule:1b' : 'petit:9b');
  assert.equal(res.rewriteModel, res.suggested);
  assert.equal(res.models.length, 4); // Le choix manuel reste complet.
});

test('IA locale : la réécriture part vers Ollama seul, modèle déchargé aussitôt (keep_alive 0)', async t => {
  t.mock.method(os, 'totalmem', () => 16 * 1024 ** 3);
  process.env.NEXUS_OLLAMA_URL = FAKE_URL;
  received.length = 0;
  nextAnswer = { status: 200, body: { response: '<think>je réfléchis</think>\n"A quiet mountain lake at dawn,\nsoft light."' } };
  const res = await rewriteImagePrompt({ text: '  un lac de montagne  ', model: 'petit:9b' });
  assert.equal(res.text, 'A quiet mountain lake at dawn, soft light.');
  assert.equal(res.model, 'petit:9b');
  assert.equal(received.length, 1);
  assert.equal(received[0].model, 'petit:9b');
  assert.equal(received[0].keep_alive, 0);
  assert.equal(received[0].think, false);
  assert.equal(received[0].stream, false);
  assert.equal(received[0].prompt, 'Description: un lac de montagne');
  assert.match(received[0].system, /do not remove, soften or judge/);
});

test('IA locale : refus (texte vide, trop long, carte occupée) sans appeler le modèle ; le modèle n’est plus choisi par la page (1.9.0)', async () => {
  process.env.NEXUS_OLLAMA_URL = FAKE_URL;
  received.length = 0;
  await assert.rejects(rewriteImagePrompt({ text: '   ', model: 'petit:9b' }), (e) => e.statusCode === 400);
  await assert.rejects(rewriteImagePrompt({ text: 'x'.repeat(4001), model: 'petit:9b' }), (e) => e.statusCode === 400 && /trop longue/.test(e.message));
  await assert.rejects(rewriteImagePrompt({ text: 'un lac', model: 'petit:9b', busy: true }), (e) => e.statusCode === 409 && /occupée/.test(e.message));
  assert.equal(received.length, 0);
});

test('IA locale : erreur d’Ollama ou réponse vide, message clair', async () => {
  process.env.NEXUS_OLLAMA_URL = FAKE_URL;
  nextAnswer = { status: 500, body: { error: 'model requires more system memory' } };
  await assert.rejects(rewriteImagePrompt({ text: 'un lac', model: 'grand:35b' }), (e) => e.statusCode === 502 && /more system memory/.test(e.message));
  nextAnswer = { status: 200, body: { response: '<think>rien</think>' } };
  await assert.rejects(rewriteImagePrompt({ text: 'un lac', model: 'petit:9b' }), (e) => e.statusCode === 502 && /rien rendu/.test(e.message));
  nextAnswer = { status: 200, body: { response: '', thinking: 'longue réflexion' } };
  await assert.rejects(rewriteImagePrompt({ text: 'un lac', model: 'petit:9b' }), (e) => e.statusCode === 502 && /réfléchi sans conclure/.test(e.message));
});

test('IA locale : nettoyage de la proposition (réflexion, titre, guillemets, retours à la ligne)', () => {
  assert.equal(cleanRewrite('**Prompt:** A red barn.'), 'A red barn.');
  assert.equal(cleanRewrite('réflexion sans début</think>A red barn.'), 'A red barn.');
  assert.equal(cleanRewrite('« A red barn,\n\nin snow. »'), 'A red barn, in snow.');
  assert.equal(cleanRewrite('A "red" barn.'), 'A "red" barn.');
  // 1.11.1 : texte à écrire dans l'image, en tête et en fin : gardé.
  assert.equal(cleanRewrite('"OPEN" hangs on a door under a sign reading "BAKERY"'), '"OPEN" hangs on a door under a sign reading "BAKERY"');
});
