import { Dot } from '../../src/assistant.mjs';
import { serve } from '../../src/http.mjs';

if (!process.connected) throw Error('Lancement par le cockpit uniquement.');
const [mode, parentOrigin, variant] = process.argv.slice(2);
if (!['simulation', 'pc'].includes(variant)) throw Error('Mode inconnu.');
const demo = variant === 'simulation';
let app, dot, closing;
function quit() {
  return (closing ??= (async () => {
    try {
      await app?.close();
    } catch {
      process.exitCode = 1;
    }
    dot?.close();
    if (process.connected) process.disconnect();
  })());
}
process.once('disconnect', () => void quit());
try {
  if (mode === 'hub') {
    if (demo) {
      const { createServer } = await import('node:http');
      const { navigation } = await import('./hub.mjs');
      const events = await navigation(process.env.LOCALAPPDATA, parentOrigin);
      const server = createServer((_, res) => {
        res.setHeader('content-type', 'text/html');
        res.end('<textarea aria-label="Simulation Hub"></textarea>');
      });
      await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
      app = {
        url: 'http://127.0.0.1:' + server.address().port + '/?dot=' + events.key + '#' + 'a'.repeat(32),
        close: () => {
          events.close();
          server.close();
        },
      };
    } else {
      const { startHub } = await import('./hub.mjs');
      app = await startHub(() => void quit(), undefined, parentOrigin);
    }
    const timer = setTimeout(() => void quit(), 150000).unref();
    process.on('message', (msg) => {
      if (msg?.type === 'pulse' || msg === 'pulse') {
        timer.refresh();
        if (!demo) app.focus?.(msg.id || '');
      }
    });
  } else if (mode === 'dot') {
    dot = new Dot({ demo });
    app = await serve(dot, { parentOrigin, port: demo ? 0 : 4266, observe: !demo, stop: () => void quit() });
  } else throw Error();
  if (process.connected) process.send({ url: app.url });
  else await app.close();
} catch {
  await quit();
  process.exitCode = 1;
}
