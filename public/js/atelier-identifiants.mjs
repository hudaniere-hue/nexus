// Les identifiants de message et de tour sont des métadonnées opaques.
// T3 (0.1.16 et 0.1.18) emploie encodeURIComponent sur chaque segment de ses identifiants composites.
// Ne jamais accepter ces identifiants à la place du nom d’un projet, d’un fil ou d’un chemin.
const simple = /^[a-z0-9][a-z0-9_.:-]{0,119}$/i;
export function tourT3(id, fil) {
  if (typeof id !== 'string' || typeof fil !== 'string' || !simple.test(fil)) return false;
  if (!id.startsWith('run:thread:')) return simple.test(id);
  const debut = 'run:thread:' + encodeURIComponent(fil) + ':ordinal:';
  return id.startsWith(debut) && /^\d{1,16}$/.test(id.slice(debut.length));
}
export function messageT3(id) {
  return typeof id === 'string' && id.length <= 512 &&
    (simple.test(id) || /^(?:message|turn-item):(?:[a-z0-9._:~-]|%[0-9a-f]{2})+$/i.test(id));
}
export function pieceT3(id) {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9_.:-]{0,299}$/i.test(id);
}
