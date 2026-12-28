/**
 * Outils communs du banc d'essai T3 : environnement étanche, démarrage et arrêt d'un vrai T3 dans un dossier jetable.
 * Rien n'est lu dans l'installation en service. Les CLI d'IA de la personne sont hors d'atteinte (PATH et profil factices).
 */
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const win = process.platform === 'win32';
export const HOTE = '127.0.0.1';
export const attendre = (ms) => new Promise((r) => setTimeout(r, ms));

/** PATH minimal et profil jetable : T3 ne trouve ni claude, ni codex, ni agy, ni leurs connexions. */
export function envEtanche(dossier, home, profil = path.join(dossier, 'profil')) {
  for (const d of ['AppData/Roaming', 'AppData/Local', 'tmp']) fs.mkdirSync(path.join(profil, d), { recursive: true });
  const racine = process.env.SystemRoot || 'C:\\Windows';
  const git = win && ['C:\\Program Files\\Git\\cmd'].filter((d) => fs.existsSync(d));
  return {
    ...(win ? {
      SystemRoot: racine, SystemDrive: process.env.SystemDrive || 'C:', ComSpec: path.join(racine, 'System32', 'cmd.exe'), PATHEXT: '.COM;.EXE;.BAT;.CMD',
      ProgramFiles: process.env.ProgramFiles, ProgramData: process.env.ProgramData, windir: racine,
      APPDATA: path.join(profil, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(profil, 'AppData', 'Local'),
      Path: [path.join(racine, 'System32'), racine, path.join(racine, 'System32', 'WindowsPowerShell', 'v1.0'), path.dirname(process.execPath), ...git].join(';'),
    } : { PATH: ['/usr/bin', '/bin', path.dirname(process.execPath)].join(':') }),
    USERPROFILE: profil, HOME: profil, TEMP: path.join(profil, 'tmp'), TMP: path.join(profil, 'tmp'),
    T3CODE_HOME: home, T3CODE_TELEMETRY_ENABLED: 'false', DO_NOT_TRACK: '1', NO_COLOR: '1',
  };
}

export function commande(exe, args, { env, input = '', delai = 30000, cwd } = {}) {
  return new Promise((resolve) => {
    const p = execFile(exe, args, { env, cwd, windowsHide: true, timeout: delai, maxBuffer: 32 * 1024 * 1024 }, (err, out, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, out: String(out), err: String(stderr) });
    });
    p.stdin.on('error', () => {});
    p.stdin.end(input);
  });
}

export async function demarrerT3({ exe, home, port, env, journal, delai = 240000 }) {
  const fd = fs.openSync(journal, 'a');
  const debut = Date.now();
  const p = spawn(exe, ['serve', '--host', HOTE, '--port', String(port), '--no-browser'], { cwd: home, env, windowsHide: true, stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  let fini = null;
  p.on('exit', (code) => { fini = code ?? -1; });
  while (Date.now() - debut < delai) {
    if (fini !== null) return { pret: false, code: fini, ms: Date.now() - debut, arreter: async () => {} };
    try {
      const r = await fetch(`http://${HOTE}:${port}/`, { signal: AbortSignal.timeout(2000), headers: { accept: 'text/html' } });
      await r.arrayBuffer();
      if (r.status === 200) break;
    } catch { /* il démarre */ }
    await attendre(250);
  }
  return {
    pret: fini === null, code: fini, ms: Date.now() - debut, pid: p.pid,
    arreter: async () => {
      if (fini !== null) return;
      // Fermer uniquement l'arbre de processus lancé ici, par son PID.
      if (win) await commande(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(p.pid), '/T', '/F'], { env: process.env });
      else p.kill('SIGKILL');
      for (let i = 0; i < 60 && fini === null; i++) await attendre(100);
    },
  };
}

/** Réglages d'un T3 jetable : l'agent factice prend la place des fournisseurs que NEXUS et Dot connaissent. */
export function ecrireReglages(home, { mode = 'approval-required', instances = ['claudeAgent', 'antigravity', 'codex'], modeles } = {}) {
  const user = path.join(home, 'userdata');
  fs.mkdirSync(user, { recursive: true });
  const noms = { claudeAgent: ['claude-sonnet-5-5', 'claude-opus-5-5'], antigravity: ['gemini-4-neon'], codex: ['gpt-6.3-astra'], ...modeles };
  const providerInstances = Object.fromEntries(instances.map((id) => [id, {
    driver: 'acpRegistry', enabled: true, displayName: `Factice ${id}`,
    config: { source: 'local', commandPath: process.execPath, commandArgs: [path.join(import.meta.dirname, 'agent-factice.mjs')], customModels: noms[id] || [] },
  }]));
  fs.writeFileSync(path.join(user, 'settings.json'), JSON.stringify({ defaultRuntimeMode: mode, providerInstances }, null, 2));
}
