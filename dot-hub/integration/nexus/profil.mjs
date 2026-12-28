// Lecture du profil local. Un seul code pour le poste et pour la version publique.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readOwn } from './notebook.mjs';

/**
 * La version publique écrit toujours « enabled », puis chaque droit séparément. Le profil du poste, plus ancien, ne
 * l'a jamais : son accord d'origine couvrait les raccourcis et les réponses T3. Tout droit écrit reste prioritaire.
 */
export function readOptions(root) {
  const o = JSON.parse(readOwn(join(root, 'dot-options.json'), 2048) || 'null');
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { enabled: false };
  if (Object.hasOwn(o, 'enabled')) return o;
  const poste = o.projects === 'all-state-journal' && typeof o.vault === 'string';
  return {
    ...o,
    enabled: poste,
    poste,
    keys: o.keys ?? poste,
    t3: o.t3 && { ...o.t3, reply: o.t3.reply ?? (poste && o.t3.enabled === true) },
  };
}
/** Programme des touches : compilé dans le profil par la configuration publique, ou posé à côté du code sur le poste. */
export function keysProgram(root, legacy) {
  const own = join(root, process.platform === 'win32' ? 'DotVoiceKeys.exe' : 'DotVoiceKeys');
  const beside = fileURLToPath(new URL('./' + legacy, import.meta.url));
  return !existsSync(own) && existsSync(beside) ? beside : own;
}
