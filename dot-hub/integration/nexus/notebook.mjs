import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  realpathSync,
  lstatSync,
  renameSync,
  unlinkSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { check, hash, norm, redact, uid, words, score } from '../../src/core.mjs';

export const themes = {
  profil: 'Repères personnels',
  habitudes: 'Habitudes et routines',
  gouts: 'Goûts et préférences',
  organisation: 'Organisation',
  objectifs: 'Objectifs personnels',
  outils: 'Outils et environnement',
};
export const styles = {
  langue: ['français', 'anglais', 'langue du message'],
  adresse: ['tutoiement', 'vouvoiement'],
  ton: ['naturel et direct', 'décontracté', 'professionnel', 'chaleureux', 'neutre'],
  longueur: ['court, développe sur demande', 'très bref', 'équilibré', 'détaillé'],
  forme: ['réponse directe puis détails utiles', 'paragraphes', 'listes courtes', 'étape par étape'],
  oral: ['phrases courtes, laisse la parole', 'conversation fluide', 'explications détaillées'],
};
const styleName = 'Préférences de dialogue';
const home = 'Accueil de Dot';
const link = '[[Dot personnel/' + home + '|Retour au sommaire]]';
const defaults = Object.fromEntries(Object.entries(styles).map(([k, v]) => [k, v[0]]));
const renderStyle = (s) =>
  [
    '# ' + styleName,
    '',
    link,
    '',
    'Réglages de dialogue de Dot. Une seule valeur par ligne.',
    '',
    ...Object.keys(styles).map((k) => '- ' + k + ' — ' + s[k]),
    '',
  ].join('\n');
const renderTheme = (k, rows) =>
  [
    '# ' + themes[k],
    '',
    link,
    '',
    '## Récents',
    '',
    ...rows.slice(0, 12).map(line),
    '',
    '## Archives consultables à la demande',
    '',
    ...rows.slice(12).map(line),
    '',
  ].join('\n');
function line(r) {
  return '- **' + r.cle + '** · ' + r.date + ' · ' + r.texte;
}
const index = [
  '# ' + home,
  '',
  '[[Dot personnel/' +
    styleName +
    '|Préférences de dialogue]] · toujours présentes dans le profil local de Dot.',
  '',
  '[[Dot personnel/Guide de Dot|Guide de Dot]] · Raccourcis, fils T3, confidentialité et veille.',
  '',
  '## Retrouver un souvenir',
  '',
  ...Object.values(themes).map((title) => '- [[Dot personnel/' + title + ']]'),
  '',
  'Les douze derniers repères restent en tête de chaque fiche. Les suivants sont rangés sous Archives. La recherche inclut les archives.',
  '',
  'Demande à Dot de retenir, corriger ou oublier un repère. Il ne consulte que les fiches de ce dossier. Les projets ont leur propre journal.',
  '',
].join('\n');

export function exactDir(root) {
  const path = resolve(root);
  mkdirSync(path, { recursive: true });
  check(
    !lstatSync(path).isSymbolicLink() && realpathSync.native(path).toLowerCase() === path.toLowerCase(),
    'Dossier de Dot redirigé.',
  );
  return path;
}
export function readOwn(file, limit = 180000) {
  if (!existsSync(file)) return null;
  const stat = lstatSync(file);
  check(stat.isFile() && stat.nlink === 1 && stat.size <= limit, 'Fichier inattendu ou trop grand.');
  return readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
}
export function replaceOwn(file, old, value) {
  check(Buffer.byteLength(value, 'utf8') <= 180000, 'Fichier trop grand.');
  check(readOwn(file) === old, 'Fiche modifiée entre-temps. Relis-la.');
  if (old === value) return;
  if (old === null) return writeFileSync(file, value, { flag: 'wx', mode: 0o600 });
  const tmp = file + '.' + uid() + '.tmp';
  writeFileSync(tmp, value, { flag: 'wx', mode: 0o600 });
  try {
    check(readOwn(file) === old, 'Modification concurrente.');
    renameSync(tmp, file);
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
}
function parseStyle(before) {
  const current = Object.fromEntries(
    [...(before || '').matchAll(/^- (\w+) — (.+)$/gm)].map((m) => [m[1], m[2]]),
  );
  check(before === renderStyle(current), 'Fiche de dialogue modifiée à la main. Vérifie son format.');
  for (const [k, values] of Object.entries(styles)) check(values.includes(current[k]), 'Style non reconnu.');
  return current;
}
// Lecture seule pour SessionStart, sans initialiser le carnet ni ouvrir d’autres fiches.
export function readStyle(path) {
  const root = resolve(path);
  check(realpathSync.native(root).toLowerCase() === root.toLowerCase(), 'Dossier de Dot redirigé.');
  return parseStyle(readOwn(join(root, styleName + '.md'), 4096));
}
export function styleInstruction(s) {
  const address = s.adresse === 'tutoiement' ? 'tutoie la personne (tu, te, ton)' : 'vouvoie la personne';
  return [
    'Dot, dès le premier mot de chaque appel, salutations comprises, ' + address + '.',
    'Applique ces préférences à l’oral et à l’écrit avant tout outil, sans les réciter.',
    ...Object.keys(styles).map((k) => '- ' + k + ' — ' + s[k]),
  ].join('\n');
}
export function notebook(path, onStyle = () => {}) {
  const root = exactDir(path);
  const file = (title) => join(root, title + '.md');
  const init = (title, value) => {
    if (!existsSync(file(title))) replaceOwn(file(title), null, value);
  };
  init(home, index);
  init(styleName, renderStyle(defaults));
  for (const k of Object.keys(themes)) init(themes[k], renderTheme(k, []));
  function style(changes = {}) {
    const name = file(styleName),
      before = readOwn(name);
    const current = parseStyle(before);
    if (!Object.keys(changes).length) return current;
    const result = { ...current, ...changes };
    for (const [k, v] of Object.entries(result))
      check(Object.hasOwn(styles, k) && styles[k].includes(v), 'Style non reconnu.');
    const after = renderStyle(result);
    replaceOwn(name, before, after);
    try {
      onStyle(result);
    } catch (error) {
      replaceOwn(name, after, before);
      throw error;
    }
    return result;
  }
  function load(theme) {
    check(Object.hasOwn(themes, theme), 'Thème inconnu.');
    const name = file(themes[theme]),
      before = readOwn(name);
    const rows = [
      ...before.matchAll(/^- \*\*([a-z0-9-]{1,48})\*\* · (\d{4}-\d{2}-\d{2}) · (.{1,350})$/gm),
    ].map(([, cle, date, texte]) => ({ cle, date, texte, theme, version: hash([theme, cle, date, texte]) }));
    check(
      before === renderTheme(theme, rows),
      'Fiche modifiée à la main. Vérifie son format avant de continuer.',
    );
    return { name, before, rows };
  }
  function find({ theme, recherche = '' } = {}) {
    const keys = words(recherche);
    const query = norm(recherche);
    return (theme ? [theme] : Object.keys(themes))
      .flatMap((t) => load(t).rows)
      .map((row) => {
        const text = norm(row.cle + ' ' + row.texte);
        const exact = query && norm(row.cle) === query;
        const phrase = query && (' ' + text + ' ').includes(' ' + query + ' ');
        return { ...row, score: exact ? 100 : score(keys, text) + (phrase ? 5 : 0) };
      })
      .filter((row) => !query || row.score > 0)
      .sort((a, b) => b.score - a.score || b.date.localeCompare(a.date))
      .slice(0, 5);
  }
  function change({ theme, cle, texte, version }, forget = false) {
    check(/^[a-z0-9][a-z0-9-]{0,47}$/.test(cle), 'Identifiant incorrect.');
    const lock = join(root, '.dot-write.lock');
    writeFileSync(lock, '', { flag: 'wx' });
    try {
      const { name, before, rows } = load(theme);
      const prior = rows.find((r) => r.cle === cle);
      if (forget) check(prior && version, 'Souvenir absent.');
      if (!forget) {
        check(
          typeof texte === 'string' &&
            texte.length <= 350 &&
            texte.trim().length > 1 &&
            !/[\x00-\x1f<>\[\]{}\x60]|(?:https?|file|data|obsidian):|[a-z0-9+/]{90}/i.test(texte) &&
            redact(texte) === texte,
          'Utilise un fait court sans lien, adresse, chemin ni secret.',
        );
        texte = texte.trim();
        const dup = rows.find((r) => norm(r.texte) === norm(texte));
        if (dup) return { statut: 'déjà présent', cle: dup.cle, version: dup.version };
        check(prior || rows.length < 96, 'Fiche pleine. Regroupe les souvenirs existants avec la personne.');
      }
      check(prior?.version === version, 'Relis la version actuelle avant de modifier ce souvenir.');
      const next = rows.filter((r) => r.cle !== cle);
      if (!forget) next.unshift({ cle, texte, date: new Date().toISOString().slice(0, 10) });
      replaceOwn(name, before, renderTheme(theme, next));
      return {
        statut: forget ? 'oublié' : 'enregistré',
        theme,
        cle,
        version: forget ? undefined : load(theme).rows[0].version,
        disponibles: 96 - next.length,
        ...(next.length >= 88
          ? { conseil: 'Regroupe les faits liés avant de créer une autre clé. Aucun oubli automatique.' }
          : {}),
      };
    } finally {
      unlinkSync(lock);
    }
  }
  return { find, change, style };
}
