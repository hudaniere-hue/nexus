import { createRequire } from 'node:module';
import path from 'node:path';
import { fail } from './codex.mjs';

export function extensions(dataDir) {
  const folder = path.resolve(dataDir, '.local', 'dot-extensions');
  const require = createRequire(path.join(folder, 'package.json'));
  const allowed = new Set(['web-push', 'ical.js', 'postal-mime']);
  function ready(name) {
    if (!allowed.has(name)) return false;
    try {
      return require.resolve(name).startsWith(path.join(folder, 'node_modules', name) + path.sep);
    } catch {
      return false;
    }
  }
  function load(name) {
    if (!ready(name)) throw fail('Extensions manquantes. Consulte le guide Dot sur ce PC.', 503);
    return require(name);
  }
  return { ready, load };
}
