// Ce petit modèle fournit un dernier recours hors ligne, même pendant un jeu.
// Le processus se termine avec la réponse, donc pas de réservation de RAM entre deux messages.
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { ROOT_DIR, getDataPaths } from '../config.mjs';
import { killTree } from '../proc.mjs';
import { fail, subscriptionEnv } from './codex.mjs';

function paths(dataDir = getDataPaths().dataDir) {
  const root = path.join(dataDir, '.local', 'dot-cpu');
  return {
    root,
    exe: path.join(root, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'),
    model: path.join(root, 'qwen3-1.7b.gguf'),
    script: path.join(ROOT_DIR, 'outils', 'dot-processeur.py'),
  };
}

export function cpuStatus(dataDir) {
  const { exe, model, script } = paths(dataDir);
  const installed =
    existsSync(exe) && existsSync(script) && statSync(model, { throwIfNoEntry: false })?.size === 1834426016;
  const cpuBlock = !installed
    ? 'Modèle CPU non installé'
    : os.freemem() < 3.5 * 1024 ** 3
      ? 'Mémoire vive insuffisante'
      : '';
  return { cpuReady: !cpuBlock, cpuBlock };
}

export async function cpuChat({ dataDir, messages, signal, delta = () => {}, short = false }) {
  const { cpuBlock } = cpuStatus(dataDir);
  if (cpuBlock) throw fail(cpuBlock, 409);
  const { root, exe, script } = paths(dataDir);
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(exe, ['-I', '-X', 'utf8', '-u', script, root], {
      cwd: root,
      windowsHide: true,
      shell: false,
      env: subscriptionEnv(),
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    if (child.pid) {
      try {
        os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
      } catch {}
    }
    const reader = createInterface({ input: child.stdout });
    let text = '',
      error,
      tokens;
    const stop = () => killTree(child);
    signal.addEventListener('abort', stop, { once: true });
    const faults = {
      backend: 'Le moteur de secours doit être compilé uniquement pour le processeur.',
      missing: 'Modèle de secours absent.',
      long: 'La demande est trop longue pour le modèle de secours. Raccourcis-la.',
    };
    reader.on('line', (line) => {
      if (signal.aborted || error) return;
      try {
        const row = JSON.parse(line);
        if (row.error) {
          error = fail(faults[row.error] || 'Modèle CPU indisponible.', row.error === 'long' ? 400 : 503);
          return;
        }
        if (row.done) tokens = row.tokens;
        if (row.part) {
          text += row.part;
          delta(row.part);
        }
      } catch {
        error = fail('Réponse CPU illisible.', 503);
        stop();
      }
    });
    child.stdin.on('error', () => {});
    child.once('error', () => {
      error = fail('Environnement CPU introuvable.', 503);
    });
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop);
      if (signal.aborted) return reject(fail('Demande interrompue.', 409));
      if (error) return reject(error);
      if (code !== 0 || !text.trim() || !Number.isInteger(tokens))
        return reject(fail('Réponse CPU interrompue.', 503));
      resolve({ text: text.trim(), tokens });
    });
    child.stdin.end(JSON.stringify({ messages, short }) + '\n');
  });
}
