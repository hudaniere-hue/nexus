import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { hash, uid } from '../../src/core.mjs';
import { readOwn, replaceOwn } from './notebook.mjs';
import { keysProgram } from './profil.mjs';
import { validBindings, labels } from './bindings.mjs';

export const validationExe = (root) => keysProgram(root, 'DotVoiceKeys4.exe');
const read = (root, name) => JSON.parse(readOwn(join(root, name + '.json'), 256) || 'null');
function write(root, name, record) {
  const file = join(root, name + '.json');
  replaceOwn(file, readOwn(file, 256), JSON.stringify(record));
}
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const fresh = (v) => v && Date.now() >= v.at && Date.now() - v.at < 4000;
const statuses = ['t3Sent', 't3Wrong', 't3Failed', 't3Early'];

// A challenge can only identify the open Hub conversation. Neither a file nor
// an HTTP request can produce a keypress or authorize a delivery on its own.
export function checkBridge(root, send) {
  let pending, last, timer;
  function tick() {
    try {
      const data = read(root, 't3-key-check');
      if (!fresh(data) || !uuid.test(data.q) || data.q === last) return;
      last = data.q;
      if (statuses.includes(data.status)) send('voice', Date.now() + ' ' + data.status);
      else if (!data.status) {
        pending = data;
        send('t3-check', data.q);
      }
    } catch {}
  }
  return {
    enable(on) {
      clearInterval(timer);
      pending = null;
      if (on) timer = setInterval(tick, 250);
    },
    reply({ q, id }) {
      if (!fresh(pending) || pending.q !== q || typeof id !== 'string' || !uuid.test(id)) return false;
      pending = null;
      write(root, 't3-key-view', { q, session: hash(id) });
      return true;
    },
  };
}

// A single-use native listener exists only while a draft is pending.
// The helper exits when its parent closes stdin, including after an MCP exit.
export function registerKey(exe, key, launch = spawn) {
  return new Promise((resolve) => {
    const p = launch(exe, ['--validate', key], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const lines = createInterface({ input: p.stdout });
    let closed = false;
    const stop = () => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      lines.close();
      p.stdin.end();
      const kill = setTimeout(() => p.kill(), 1250);
      kill.unref();
      p.once('close', () => clearTimeout(kill));
    };
    const fail = () => {
      stop();
      resolve(null);
    };
    const timer = setTimeout(fail, 2300);
    const listener = { stop };
    p.stdin.on('error', () => {});
    p.once('error', fail);
    p.once('close', fail);
    lines.on('line', (line) => {
      if (closed) return;
      if (line === 'keys-1') {
        clearTimeout(timer);
        resolve(listener);
      } else if (line === 'validate') listener.press?.();
      else fail();
    });
  });
}
export async function armKey(root, draft, accept, register = registerKey) {
  const list = read(root, 'voice-keys');
  if (!validBindings(list) || list.length !== 4) return;
  const key = list[3],
    label = labels(list, process.platform === 'darwin')[3];
  const listener = await register(validationExe(root), key);
  if (!listener) return;
  const timer = setTimeout(() => listener.stop(), Math.max(1, draft.until - Date.now()));
  timer.unref();
  const status = (s) => {
    try {
      write(root, 't3-key-check', { q: uid(), at: Date.now(), status: s });
    } catch {}
  };
  let used = false;
  const stop = () => {
    used = true;
    clearTimeout(timer);
    listener.stop();
  };
  const sameKey = () => JSON.stringify(read(root, 'voice-keys')) === JSON.stringify(list);
  const readyAt = Date.now() + 2000;
  listener.press = async () => {
    if (used || Date.now() >= draft.until) return;
    if (Date.now() < readyAt) {
      status('t3Early');
      return;
    }
    used = true;
    listener.stop();
    clearTimeout(timer);
    try {
      const q = uid(),
        at = Date.now();
      if (!sameKey()) return status('t3Wrong');
      write(root, 't3-key-check', { q, at });
      while (Date.now() - at < 3500) {
        await wait(100);
        const view = read(root, 't3-key-view');
        if (view?.q !== q) continue;
        if (
          view.session !== draft.session ||
          !sameKey() ||
          Date.now() >= draft.until ||
          Date.now() - at >= 4000
        )
          break;
        await accept();
        status('t3Sent');
        return;
      }
      status('t3Wrong');
    } catch {
      status('t3Failed');
    }
  };
  return { label, stop };
}
