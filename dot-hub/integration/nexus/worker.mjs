if (!process.connected) throw Error('Lancement par le cockpit uniquement.');
const [mode, parentOrigin, variant] = process.argv.slice(2);
if (!['simulation', 'pc'].includes(variant)) throw Error('Mode inconnu.');
const demo = variant === 'simulation';
let app, closing;
function quit() {
  return (closing ??= (async () => {
    try {
      await app?.close();
    } catch {
      process.exitCode = 1;
    }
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
  } else if (mode === 'phone' && !demo) {
    // Demandes du téléphone relayées par NEXUS. Aucun port ouvert ici.
    const { phoneChat } = await import('./phone.mjs');
    const { userError } = await import('../../src/core.mjs');
    const { directReplies } = await import('./reponse.mjs');
    const chat = phoneChat();
    const direct = directReplies();
    const ops = ['state', 'send', 'stop', 'fresh', 'list', 'resume', 'release'];
    const directOps = ['read', 'prepare', 'reply'];
    app = { url: 'telephone', close: () => chat.close() };
    const idle = setInterval(() => {
      if (Date.now() - last > 900000 && !chat.busy && !direct.busy) void quit();
    }, 60000);
    idle.unref();
    let last = Date.now();
    process.on('message', async (msg) => {
      const target = ops.includes(msg?.op) ? chat : directOps.includes(msg?.op) ? direct : null;
      if (msg?.type !== 'phone' || !target) return;
      last = Date.now();
      let answer;
      try {
        answer = { data: await target[msg.op](msg.body || {}) };
      } catch (e) {
        answer = { error: userError(e), status: e?.status || 503 };
      }
      if (process.connected) process.send({ type: 'phone', n: msg.n, ...answer }, () => {});
    });
  } else throw Error();
  if (process.connected) process.send({ url: app.url });
  else await app.close();
} catch (e) {
  if (process.connected && e?.reason) await new Promise((ok) => process.send({ reason: e.reason }, () => ok()));
  await quit();
  process.exitCode = 1;
}
