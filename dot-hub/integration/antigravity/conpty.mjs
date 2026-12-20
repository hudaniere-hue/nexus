import pty from 'node-pty';
import { setTimeout as delay } from 'node:timers/promises';
import { SETUP_KEYS, VOICE_KEYS } from './terminal.mjs';

// Un seul ConPTY par processus. La 1.1.0 de node-pty conserve parfois un
// worker de lecture après une sortie normale. Sa durée de vie est bornée ici.
if (!process.send || !process.connected) process.exit(1);
const keys = new Set([...Object.values(SETUP_KEYS), ...Object.values(VOICE_KEYS)]);
let term,
  closing = false;
async function stop() {
  if (closing) return;
  closing = true;
  if (!term) process.exit(1);
  for (const wait of [230, 1450]) {
    try {
      term.write('\x03');
    } catch {}
    await delay(wait);
  }
  try {
    term.kill();
  } catch {}
  await delay(3500);
  process.exit(1);
}
function report(data) {
  if (!process.connected) return void stop();
  try {
    process.send(data, (e) => {
      if (e) void stop();
    });
  } catch {
    void stop();
  }
}
process.on('disconnect', () => void stop());
process.on('message', (m) => {
  if (m?.type === 'close') return void stop();
  if (closing) return;
  if (m?.type === 'start' && !term) {
    try {
      term = pty.spawn(m.file, m.args, {
        cwd: process.cwd(),
        env: { ...process.env, TERM: 'xterm-256color' },
        cols: 94,
        rows: 30,
        name: 'xterm-256color',
        useConpty: process.platform === 'win32',
      });
      term.onExit((evt) => {
        // La fin du processus libère également les workers natifs restants.
        if (!process.connected) process.exit(0);
        process.send({ type: 'exit', code: evt.exitCode }, () => process.exit(0));
      });
      term.onData((s) => {
        if (!closing) report({ type: 'data', s });
      });
      report({ type: 'ready' });
    } catch {
      process.exit(1);
    }
  } else if (m?.type === 'key' && term && keys.has(m.value)) {
    try {
      term.write(m.value);
    } catch {
      void stop();
    }
  } else void stop();
});
