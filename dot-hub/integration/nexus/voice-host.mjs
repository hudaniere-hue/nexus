import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { once } from 'node:events';
import { readOwn, replaceOwn } from './notebook.mjs';
import { readOptions } from './profil.mjs';
import { validBindings, defaults } from './bindings.mjs';
import { checkBridge, registerKey, validationExe } from './validate-key.mjs';

export function savedBindings(root) {
  const value = JSON.parse(readOwn(join(root, 'voice-keys.json'), 256) || 'null');
  if (value !== null && !validBindings(value)) throw Error('Raccourcis non valides');
  return value ?? defaults;
}
// Une seule connexion de commande locale. Ne jamais recevoir d'action vocale du navigateur.
export function voiceHost(root, exe, launch = spawn) {
  let active;
  function connect(res) {
    if (active) {
      res.end('retry: 600\n\n');
      return;
    }
    const keep = setInterval(() => {
      if (!res.destroyed) res.write(': Dot\n\n');
    }, 15000);
    const owner = { res, child: null, changing: false, closed: false };
    active = owner;
    const send = (event, value) => {
      if (!res.destroyed && !owner.closed) res.write('event: ' + event + '\ndata: ' + value + '\n\n');
    };
    const notice = (s) => send('voice', Date.now() + ' ' + s);
    const bridge = (owner.bridge = checkBridge(root, send));
    async function stop() {
      const p = owner.child;
      if (!p) return;
      owner.child = null;
      const done = once(p, 'close').catch(() => {});
      p.stdin.end();
      const timer = setTimeout(() => p.kill(), 1250);
      await done;
      clearTimeout(timer);
    }
    owner.close = async () => {
      if (owner.closed) return;
      owner.closed = true;
      bridge.enable(false);
      clearInterval(keep);
      await stop();
      if (active === owner) active = null;
    };
    res.once('close', owner.close);
    async function start(list) {
      if (owner.closed) throw Error();
      const p = (owner.child = launch(exe, list.slice(0, 3), {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
      }));
      p.stdin.on('error', () => {});
      return new Promise((ok, no) => {
        const timer = setTimeout(() => no(Error()), 3000);
        p.on('error', () => {
          clearTimeout(timer);
          no(Error());
        });
        p.once('close', (code) => {
          clearTimeout(timer);
          if (owner.child !== p) return;
          owner.child = null;
          if (code !== 1) notice('offline');
          no(Error());
        });
        const lines = createInterface({ input: p.stdout });
        lines.on('line', (s) => {
          if (owner.child !== p || owner.closed) return;
          if (/^keys-1?2?3?$/.test(s)) {
            clearTimeout(timer);
            ok(s);
          } else if (!owner.changing && ['start', 'mute', 'end'].includes(s)) notice(s);
        });
      });
    }
    owner.apply = async (next) => {
      if (owner.changing || owner.closed) return { busy: true };
      owner.changing = true;
      let before, old;
      const publish = (list, result) => {
        bridge.enable(!owner.closed && list.length === 4);
        const options = readOptions(root);
        send(
          'bindings',
          JSON.stringify({
            list,
            mac: process.platform === 'darwin',
            reply: options.t3?.reply === true && options.keys === true,
          }),
        );
        notice(result);
      };
      try {
        before = readOwn(join(root, 'voice-keys.json'), 256);
        old = savedBindings(root);
        if (next?.length === 4 && old[3] !== next[3] && !old.slice(0, 3).includes(next[3])) {
          const probe = await registerKey(validationExe(root), next[3], launch);
          if (!probe) return { conflict: 'keys-123' };
          probe.stop();
        }
        bridge.enable(false);
        await stop();
        const result = await start(next ?? old);
        if (next) {
          if (result !== 'keys-123') {
            await stop();
            publish(old, await start(old));
            return { conflict: result };
          }
          if (owner.closed) throw Error();
          replaceOwn(join(root, 'voice-keys.json'), before, JSON.stringify(next) + '\n');
        }
        publish(next ?? old, result);
        return { ok: true };
      } catch {
        await stop();
        if (next && old && !owner.closed) {
          try {
            publish(old, await start(old));
          } catch {
            await stop();
            notice('offline');
          }
        } else notice('offline');
        return { error: true };
      } finally {
        owner.changing = false;
      }
    };
    void owner.apply();
  }
  async function change(req, res, origin) {
    const reply = (status, data) => {
      res.writeHead(status, {
        'Access-Control-Allow-Origin': origin,
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(data));
    };
    if (
      req.headers['content-type'] !== 'text/plain' ||
      req.headers['transfer-encoding'] ||
      !/^\d{1,2}$/.test(req.headers['content-length'] || '')
    )
      return reply(400, {});
    try {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 96) throw Error();
      }
      const list = JSON.parse(raw);
      if (list?.q && !Array.isArray(list)) {
        return reply(active?.bridge.reply(list) ? 200 : 409, {});
      }
      if (!validBindings(list)) return reply(400, {});
      if (!active) return reply(409, {});
      const result = await active.apply(list);
      reply(result.ok ? 200 : 409, result);
    } catch {
      reply(400, {});
    }
  }
  return { connect, change, close: () => active?.close() };
}
