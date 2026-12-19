// Exercice local du DMG sur Mac éphémère. Le canal DevTools passe par deux tubes, sans port réseau.
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';

if (process.platform !== 'darwin' || process.env.GITHUB_ACTIONS !== 'true' || !process.env.RUNNER_TEMP) process.exit(2);

const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless', '--disable-gpu', '--no-first-run', '--disable-background-networking',
  '--no-default-browser-check', '--remote-debugging-pipe', '--enable-automation',
  '--user-data-dir=' + join(process.env.RUNNER_TEMP, 'chrome-nexus'), 'about:blank'
], { stdio: ['ignore', 'ignore', 'inherit', 'pipe', 'pipe'] });

const pending = new Map();
let number = 0, buffer = '';
chrome.stdio[4].setEncoding('utf8');
chrome.stdio[4].on('data', chunk => {
  const parts = (buffer + chunk).split('\0');
  buffer = parts.pop();
  for (const part of parts) {
    if (!part) continue;
    const { id, error, result } = JSON.parse(part);
    if (!pending.has(id)) continue;
    const { resolve, reject } = pending.get(id);
    pending.delete(id);
    if (error) reject(Error(error.message)); else resolve(result);
  }
});
chrome.on('exit', () => {
  for (const { reject } of pending.values()) reject(Error('Chrome a quitté avant la réponse.'));
});
function call(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++number;
    pending.set(id, { resolve, reject });
    chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });
}
const watchdog = setTimeout(() => {
  console.error('Délai de contrôle Chrome dépassé.');
  chrome.kill('SIGKILL');
  process.exit(1);
}, 45000);
try {
  console.log((await call('Browser.getVersion')).product);
  const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
  const { errorText } = await call('Page.navigate', { url: 'http://127.0.0.1:46280/#/projets' }, sessionId);
  assert.equal(errorText, undefined);
  for (let i = 0; i < 80; i++) {
    await wait(300);
    const { result } = await call('Runtime.evaluate', {
      expression: '!!document.querySelector("#btn-add-project") && document.querySelector("#open-palette-btn kbd")?.textContent === "⌘K"',
      returnByValue: true
    }, sessionId);
    if (result?.value === true) break;
    assert.ok(i < 79, 'Page Projets ou raccourci Mac absent.');
  }
  await call('Runtime.evaluate', { expression: 'document.querySelector("#nc-nav").click()' }, sessionId);
  for (let i = 0; i < 40; i++) {
    await wait(200);
    const { result } = await call('Runtime.evaluate', {
      expression: `!!document.querySelector('.nc-start a[href="/guide-obsidian.html#coffre"]')`,
      returnByValue: true
    }, sessionId);
    if (result?.value === true) break;
    assert.ok(i < 39, 'Vue Obsidian ou guide absent avant la première liaison.');
  }
  console.log('Chrome : Projets, raccourci Mac, vue Obsidian et accès au guide vérifiés.');
} finally {
  clearTimeout(watchdog);
  if (chrome.exitCode === null && chrome.signalCode === null) {
    chrome.kill('SIGTERM');
    setTimeout(() => chrome.kill('SIGKILL'), 3500).unref();
  }
}
