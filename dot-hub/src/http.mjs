import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { check, fail, userError } from './core.mjs';
import { getChat } from './conversation.mjs';

const staticFiles = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.mjs', ['app.mjs', 'text/javascript']],
  ['/panels.mjs', ['panels.mjs', 'text/javascript']],
  ['/forms.mjs', ['forms.mjs', 'text/javascript']],
  ['/components.mjs', ['components.mjs', 'text/javascript']],
  ['/voice.mjs', ['voice.mjs', 'text/javascript']],
  ['/consent.mjs', ['consent.mjs', 'text/javascript']],
  ['/meter.mjs', ['meter.mjs', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
  ['/icon.svg', ['icon.svg', 'image/svg+xml']],
]);
const allowed = /^\/api\/([a-zA-Z]+)$/;
export async function bodyJSON(req, max = 80000) {
  check(
    /^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type'] || ''),
    'JSON requis.',
    415,
  );
  const bytes = [];
  let size = 0;
  check(!req.headers['content-encoding'], 'Compression non autorisée.', 415);
  for await (const b of req) {
    size += b.length;
    check(size <= max, 'Données trop volumineuses.', 413);
    bytes.push(b);
  }
  try {
    const obj = JSON.parse(Buffer.concat(bytes).toString('utf8'));
    if (!obj || Array.isArray(obj) || typeof obj !== 'object') throw Error();
    return obj;
  } catch {
    throw fail('Corps JSON incorrect.');
  }
}
export function checkHost(req, host) {
  check(
    req.socket.remoteAddress === '127.0.0.1' &&
      req.headers.host === host &&
      !Object.keys(req.headers).some((k) =>
        /^(?:x-forwarded-|tailscale-|forwarded$|x-real-ip$|cf-connecting-ip$)/i.test(k),
      ),
    'Accès réservé à ce PC.',
    403,
  );
}
export function checkSession(req, origin, key) {
  const presented = req.headers['x-dot-session'];
  check(
    typeof presented === 'string' &&
      /^[\da-f]{64}$/.test(presented) &&
      timingSafeEqual(Buffer.from(key), Buffer.from(presented)) &&
      req.headers.origin === origin &&
      req.headers['sec-fetch-site'] === 'same-origin',
    'Session invalide. Rouvre Dot depuis le lanceur.',
    403,
  );
}
export function headers(res, parentOrigin) {
  if (parentOrigin !== undefined) {
    const url = new URL(parentOrigin);
    check(
      url.origin === parentOrigin &&
        url.protocol === 'http:' &&
        ['127.0.0.1', 'localhost'].includes(url.hostname) &&
        !!url.port,
      'Origine NEXUS invalide.',
    );
  }
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data:",
      "font-src 'self'",
      "connect-src 'self'",
      "media-src 'self' blob: data:",
      "worker-src 'self'",
      "object-src 'none'",
      "form-action 'none'",
      "base-uri 'none'",
      'frame-ancestors ' + (parentOrigin || "'none'"),
    ].join('; '),
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!parentOrigin) res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(),geolocation=(),microphone=(self),display-capture=()');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
}
export async function serve(dot, { port = 0, observe = true, stop = () => {}, parentOrigin } = {}) {
  const key = randomBytes(32).toString('hex');
  let origin, host;
  const server = createServer(
    { requestTimeout: 30000, headersTimeout: 12000, maxHeaderSize: 16000 },
    async (req, res) => {
      headers(res, parentOrigin);
      const json = (status, obj) => {
        if (res.writableEnded || res.destroyed) return;
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(obj));
      };
      try {
        checkHost(req, host);
        if (req.method === 'GET' && staticFiles.has(req.url)) {
          const [file, type] = staticFiles.get(req.url);
          const content = await readFile(new URL('../ui/' + file, import.meta.url));
          res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' });
          res.end(content);
          return;
        }
        check(req.method === 'POST', 'Action indisponible.', 405);
        const op = req.url.match(allowed)?.[1];
        check(op, 'Chemin inconnu.', 404);
        if (op === 'redeem') {
          check(
            !req.headers.origin && !req.headers['sec-fetch-site'] && req.headers['x-dot-bridge'] === 'mcp-1',
            'Accès indisponible.',
            403,
          );
          const { code } = await bodyJSON(req, 200);
          return json(200, await dot.redeem(code));
        }
        checkSession(req, origin, key);
        const b = await bodyJSON(req, op === 'import' ? 4200000 : op === 'voice' ? 1400000 : 80000);
        if (op === 'state') return json(200, dot.state());
        if (op === 'chatRead') return json(200, getChat(dot.store.data, b.chat));
        if (op === 'shutdown') {
          check(b.confirm === true, 'Confirmation requise.');
          json(200, { closed: true });
          stop();
          return;
        }
        if (op === 'confirm') check(req.headers['x-dot-confirm'] === 'once', 'Accord local manquant.', 403);
        const controlled = ['send', 'voice', 'confirm', 'googleRead'].includes(op);
        let active;
        if (controlled)
          res.on('close', () => {
            if (!res.writableEnded && active && active === dot.active) dot.cancel();
          });
        const prior = dot.active;
        const work = dot.action(op, b);
        if (!prior) active = dot.active;
        json(200, await work);
      } catch (e) {
        json(e.status || (['AbortError', 'TimeoutError'].includes(e.name) ? 409 : 500), {
          error: userError(e),
        });
      }
    },
  );
  server.on('clientError', (_, socket) => socket.destroy());
  await new Promise((ok, no) => {
    server.once('error', no);
    server.listen(port, '127.0.0.1', ok);
  });
  host = '127.0.0.1:' + server.address().port;
  origin = 'http://' + host;
  const timer = observe ? setInterval(() => dot.tick(), 15000) : null;
  if (observe) dot.tick();
  return {
    origin,
    url: origin + '/#' + key,
    server,
    async close() {
      clearInterval(timer);
      dot.cancel();
      const done = new Promise((r) => server.close(r));
      server.closeAllConnections();
      await done;
    },
  };
}
