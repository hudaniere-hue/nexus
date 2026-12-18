import { execFile } from 'node:child_process';

/**
 * Arrête un programme ET ceux qu'il a lancés (vague 5 de l'audit, fiche D5).
 * Sous Windows, `child.kill()` ne tue que le programme lui-même : une IA arrêtée laissait tourner ses commandes.
 * `taskkill /T` arrête tout l'arbre. Ailleurs : signal ordinaire.
 */
export function killTree(child, { tree = true } = {}) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  if (tree && process.platform === 'darwin' && child.pid > 1 && ownedGroups.has(child)) {
    try { process.kill(-child.pid, 'SIGTERM'); return; } catch { /* groupe déjà arrêté */ }
  }
  if (tree && process.platform === 'win32' && child.pid) {
    execFile('taskkill', ['/F', '/T', '/PID', String(child.pid)], { windowsHide: true, timeout: 8000 }, () => {
      try { child.kill(); } catch { /* déjà fini */ }
    });
    return;
  }
  try { child.kill('SIGTERM'); } catch { /* déjà fini */ }
}

// Jamais de signal au groupe du Terminal ou à un programme indépendant.
const ownedGroups = new WeakSet();
export function spawnJob(spawner, exe, args, options) {
  if (process.platform !== 'darwin') return spawner(exe, args, options);
  const child = spawner(exe, args, { ...options, detached: true });
  ownedGroups.add(child);
  return child;
}
