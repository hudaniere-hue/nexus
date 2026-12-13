import { execFile } from 'node:child_process';

/**
 * Arrête un programme ET ceux qu'il a lancés (vague 5 de l'audit, fiche D5).
 * Sous Windows, `child.kill()` ne tue que le programme lui-même : une IA arrêtée laissait tourner ses commandes.
 * `taskkill /T` arrête tout l'arbre. Ailleurs : signal ordinaire.
 */
export function killTree(child, { tree = true } = {}) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  if (tree && process.platform === 'win32' && child.pid) {
    execFile('taskkill', ['/F', '/T', '/PID', String(child.pid)], { windowsHide: true, timeout: 8000 }, () => {
      try { child.kill(); } catch { /* déjà fini */ }
    });
    return;
  }
  try { child.kill('SIGTERM'); } catch { /* déjà fini */ }
}
