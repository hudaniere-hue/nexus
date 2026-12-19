import os from 'node:os';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { ROOT_DIR } from '../config.mjs';
import { killTree } from '../proc.mjs';
import { fail, subscriptionEnv } from './codex.mjs';
import { line, validate } from './policy.mjs';

// Protocole PCM mono, 16 bits, 16 kHz. Aucune sauvegarde de l'audio, même temporaire.
export function voiceEngine(dataDir, fastDir = dataDir) {
  const root = path.join(dataDir, '.local', 'dot-voice');
  const fastRoot = path.resolve(fastDir, '.local', 'dot-voice', 'whisper-base');
  const exe = path.join(root, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const script = path.join(ROOT_DIR, 'outils', 'dot-voix.py');
  let worker, timer, idle;
  const jobs = [];
  function ready() {
    return [
      exe,
      script,
      path.join(root, 'whisper', 'model.bin'),
      ...['tom', 'siwis'].flatMap((v) => [path.join(root, v + '.onnx'), path.join(root, v + '.onnx.json')]),
    ].every((f) => existsSync(f));
  }
  function close() {
    clearTimeout(timer);
    clearTimeout(idle);
    const child = worker;
    worker = null;
    if (child) killTree(child);
    for (const job of jobs.splice(0))
      job.reject(fail('Moteur vocal arrêté. Vérifie les modèles français.', 503));
  }
  function pump() {
    clearTimeout(idle);
    if (!jobs.length) {
      idle = setTimeout(close, 180000);
      idle.unref();
      return;
    }
    if (!worker) {
      const child = (worker = spawn(exe, ['-I', '-B', '-X', 'utf8', '-u', script, root, fastRoot], {
        cwd: root,
        windowsHide: true,
        shell: false,
        env: subscriptionEnv(),
        stdio: ['pipe', 'pipe', 'ignore'],
      }));
      if (child.pid) {
        try {
          os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
        } catch {}
      }
      const down = () => {
        if (worker === child) close();
      };
      child.once('error', down);
      child.stdin.on('error', down);
      child.once('close', down);
      const reader = createInterface({ input: child.stdout });
      reader.on('line', (raw) => {
        if (worker !== child || !jobs.length) return;
        clearTimeout(timer);
        const job = jobs.shift();
        try {
          const value = JSON.parse(raw);
          if (value.error) throw new Error();
          job.resolve(value);
        } catch {
          job.reject(fail('Le moteur vocal n’a pas pu traiter ce segment.', 503));
        }
        pump();
      });
    }
    timer = setTimeout(close, 55000);
    timer.unref();
    worker.stdin.write(JSON.stringify(jobs[0].params) + '\n');
  }
  function request(raw) {
    if (!ready()) throw fail('Voix non installées sur ce PC. Consulte le guide Dot.', 503);
    if (jobs.length >= 6) throw fail('Le moteur vocal est occupé.', 429);
    const { op } = raw;
    validate(['warm', 'speak', 'listen'].includes(op), 'Fonction vocale invalide.');
    const params = { op, voice: raw.voice === 'tom' ? 'tom' : 'siwis' };
    if (op === 'warm') params.fast = raw.fast === true;
    if (op === 'speak') {
      params.text = line(raw.text, 500);
      params.rate = Math.min(1.5, Math.max(0.7, Number(raw.rate) || 1));
    }
    if (op === 'listen') {
      const pcm = raw.pcm;
      validate(
        typeof pcm === 'string' &&
          pcm.length <= 1365340 &&
          pcm.length >= 8 &&
          /^[a-zA-Z0-9+/]+={0,2}$/.test(pcm) &&
          Buffer.byteLength(pcm, 'base64') % 2 === 0,
        'Il faut un segment audio mono de 32 secondes au plus.',
      );
      params.pcm = pcm;
      if (raw.dictionary) params.dictionary = String(raw.dictionary).slice(0, 300);
      params.fast = raw.fast === true;
    }
    return new Promise((resolve, reject) => {
      jobs.push({ params, resolve, reject });
      if (jobs.length === 1) pump();
    });
  }
  return { ready, request, close };
}
