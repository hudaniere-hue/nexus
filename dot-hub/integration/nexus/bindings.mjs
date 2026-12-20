// Format commun au panneau, au programme natif et à la fiche de Dot.
// Modificateurs Windows et codes virtuels indépendants de la disposition du texte.
export const defaults = ['3.32', '3.77', '3.35'];
export const actions = ['Appeler', 'Couper ou rétablir le micro', 'Raccrocher', 'Valider l’envoi T3'];
export const modifiers = (mac = false) => {
  const c = mac ? 'Contrôle' : 'Ctrl',
    a = mac ? 'Option' : 'Alt';
  return { 1: a, 2: c, 3: c + ' + ' + a, 5: a + ' + Maj', 6: c + ' + Maj', 7: c + ' + ' + a + ' + Maj' };
};
export const keys = {
  5: 'Souris 4 · Précédent',
  6: 'Souris 5 · Suivant',
  13: 'Entrée',
  32: 'Espace',
  33: 'PgUp (clavier)',
  34: 'PgDn (clavier)',
  35: 'Fin',
  36: 'Début',
  37: '←',
  38: '↑',
  39: '→',
  40: '↓',
};
for (const [start, count] of [
  [48, 10],
  [65, 26],
  [112, 19],
])
  for (let k = start; k < start + count; k++)
    if (k !== 123) keys[k] = k >= 112 ? 'F' + (k - 111) : String.fromCharCode(k);
export function validBindings(list) {
  return (
    Array.isArray(list) &&
    (list.length === 3 || list.length === 4) &&
    new Set(list).size === list.length &&
    list.every((v, i) => {
      if (typeof v !== 'string' || !/^([123567])\.([1-9]\d{0,2})$/.test(v)) return false;
      const [mod, k] = v.split('.');
      return (
        Object.hasOwn(keys, k) && !(mod === '1' && k === '115') && (k !== '13' || (i === 3 && mod !== '1'))
      );
    })
  );
}
export function labels(list, mac = false) {
  const mods = modifiers(mac);
  return list.map((value) => {
    const [m, k] = value.split('.');
    return mods[m] + ' + ' + keys[k];
  });
}
export function describe(list, mac = false) {
  return labels(list, mac)
    .map((key, i) => actions[i] + ' · ' + key)
    .join(' / ');
}
