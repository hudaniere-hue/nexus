import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findModel, modelOptionsHtml, parseAgyModels, resolveModelChoice, setAgyModels } from '../public/js/models.mjs';

test('Helium remplace aussi Hydrogen dans les réglages existants et la commande agy', () => {
  for (const effort of ['low', 'medium', 'high', 'xhigh']) {
    const choice = resolveModelChoice('agy', 'gemini-4-hydrogen', effort);
    assert.equal(choice.modelArg, `gemini-helium-${effort}`);
    assert.equal(choice.passEffort, false);
  }
  const html = modelOptionsHtml('agy', 'gemini-4-hydrogen');
  assert.match(html, /value="gemini-helium" selected>Gemini Helium/);
  assert.doesNotMatch(html, /hydrogen/i);
  assert.equal(findModel('claude', 'gemini-4-hydrogen'), null);
});

test('détection Gemini, efforts triés, reprise après erreur et libellés sûrs', () => {
  const ids = parseAgyModels([
    'Fetching available models...', 'gemini-4-hydrogen-high\tGemini Hydrogen (High)',
    'gemini-helium-medium\tGemini Helium (Medium)', 'gemini-test-high\t<img onerror=alert()>',
    'gemini-test-low\tTest (Low)', 'gemini-test-high', 'gemini-"><script>-low',
    'claude-test-high', '--help', 'gemini-test-inconnu',
  ].join('\r\n'));
  assert.deepEqual(ids, ['gemini-4-hydrogen-high', 'gemini-helium-medium', 'gemini-test-high', 'gemini-test-low']);
  assert.ok(setAgyModels(ids));
  assert.deepEqual(findModel('agy', 'gemini-test').efforts, ['low', 'high']);
  assert.equal(resolveModelChoice('agy', 'gemini-test', 'xhigh').modelArg, 'gemini-test-high');
  assert.deepEqual(findModel('agy', 'gemini-helium').efforts, ['medium']);
  assert.equal(setAgyModels(parseAgyModels('erreur')), false);
  assert.equal(setAgyModels(['gemini-4-hydrogen-medium', '<img>', 'gemini-pro-orchestrator-high']), false);
  const html = modelOptionsHtml('agy');
  assert.match(html, /Gemini Test/);
  assert.doesNotMatch(html, /hydrogen|<img|<script|claude-test/i);
  assert.equal(findModel('agy', 'gemini-pro-orchestrator').noEffort, true);
  assert.ok(setAgyModels(['gemini-helium-low']));
  assert.equal(findModel('agy', 'gemini-test'), null);
  assert.throws(() => resolveModelChoice('agy', 'gemini-test', 'low'), /refusé/);
});
