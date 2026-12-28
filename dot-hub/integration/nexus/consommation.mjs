// Jetons réels de Dot, relus dans les fils qu'Antigravity garde sur ce Mac. Aucun modèle, aucun quota, aucun envoi.
// Seuls des nombres, des dates et des noms de modèles sont gardés : jamais un texte, un titre ou une transcription.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// Dollars par million de jetons, offre standard. Un modèle absent d'ici est compté sans prix.
export const TARIFS = {
  releve: '2026-12-23',
  source: 'https://aistudio.google.com/docs/pricing',
  // À partir de cette date, Google facture aussi l'écriture du cache, qu'Antigravity n'indique pas.
  cachePayant: '2027-01-12',
  modeles: {
    helium: { nom: 'Gemini Helium', entree: 1.5, cache: 0.075, sortie: 7.5 },
    hydrogen: { nom: 'Gemini 4 Hydrogen', entree: 1.5, cache: 0.075, sortie: 7.5 },
    neon: { nom: 'Gemini Neon', entree: 3, cache: 0.15, sortie: 15 },
    carbon: { nom: 'Gemini Carbon', entree: 4, cache: 0.2, sortie: 20 },
  },
};
const tarif = (modele) => TARIFS.modeles[/^gemini-(?:4-)?(helium|hydrogen|neon|carbon)$/.exec(modele)?.[1]];
export const prix = ([, modele, entree, cache, sortie]) => {
  const t = tarif(modele);
  return t ? (entree * t.entree + cache * t.cache + sortie * t.sortie) / 1e6 : null;
};

// Protobuf sans schéma publié : premier niveau seulement, premier champ de chaque numéro.
function champs(b) {
  const o = {};
  let i = 0;
  const entier = () => {
    let r = 0;
    for (let m = 1; ; m *= 128) {
      if (i >= b.length || m > 2 ** 63) throw Error();
      const x = b[i++];
      r += (x & 127) * m;
      if (x < 128) return r;
    }
  };
  while (i < b.length) {
    const cle = entier(),
      type = cle % 8;
    let v;
    if (type === 0) v = entier();
    else if (type === 1) i += 8;
    else if (type === 5) i += 4;
    else if (type === 2) {
      const n = entier();
      v = b.subarray(i, i + n);
      i += n;
    } else throw Error();
    if (i > b.length) throw Error();
    o[Math.floor(cle / 8)] ??= v;
  }
  return o;
}
const premier = (v) => {
  if (typeof v === 'number') return v;
  let r = 0;
  for (let i = 0, m = 1; i < (v?.length || 0); i++, m *= 128) {
    r += (v[i] & 127) * m;
    if (v[i] < 128) return r;
  }
  return null;
};
const compte = (n = 0) => {
  if (!Number.isSafeInteger(n) || n < 0 || n > 1e8) throw Error();
  return n;
};
/** Un appel : [date, modèle, entrée hors cache, cache, sortie avec réflexion, réflexion]. */
function appel(data, etapes) {
  const g = champs(data);
  const detail = champs(g[1]);
  const u = champs(detail[4]);
  const quand = champs(champs(etapes.get(premier(g[2])))[1]);
  const date = quand[1] * 1000 + Math.floor((quand[2] || 0) / 1e6);
  const modele = Buffer.from(detail[19]).toString('latin1');
  const [entree, cache, sortie, reflexion, reponse] = [2, 5, 3, 9, 10].map((k) => compte(u[k]));
  // La sortie doit rester la somme de ses deux parts. Sinon, le format a changé.
  if (!(date > 1.7e12 && date < 4e12) || !/^[\w.-]{3,60}$/.test(modele) || reflexion + reponse !== sortie)
    throw Error();
  return [date, modele, entree, cache, sortie, reflexion];
}
export function lireFil(fichier) {
  const db = new DatabaseSync(fichier, { readOnly: true, timeout: 500 });
  try {
    const etapes = new Map(
      db
        .prepare('SELECT idx,metadata FROM steps')
        .all()
        .map((s) => [s.idx, s.metadata]),
    );
    const appels = [];
    let illisibles = 0;
    for (const { data } of db.prepare('SELECT data FROM gen_metadata ORDER BY idx').iterate())
      try {
        appels.push(appel(data, etapes));
      } catch {
        illisibles++;
      }
    return { appels, illisibles };
  } finally {
    db.close();
  }
}
/** Débuts et durées des appels vocaux. La transcription du même fichier est ignorée. */
function lireVoix(fichier) {
  return JSON.parse(readFileSync(fichier, 'utf8'))
    .chats.map((c) => [Date.parse(c.startedAt), Date.parse(c.stoppedAt)])
    .filter(([a, b]) => b > a)
    .map(([a, b]) => [a, Math.round((b - a) / 1000)]);
}
const empreinte = (...fichiers) =>
  fichiers
    .map((f) => statSync(f, { throwIfNoEntry: false }))
    .map((s) => (s ? s.size + '.' + Math.floor(s.mtimeMs) : ''))
    .join('|');
const unir = (anciens = [], nouveaux) => {
  const vus = new Map([...anciens, ...nouveaux].map((x) => [x[0] + '|' + x.slice(2).join('|'), x]));
  return [...vus.values()].sort((a, b) => a[0] - b[0]);
};
const jourDe = (ms) => {
  const d = new Date(ms);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};
const somme = () => ({ appels: 0, entree: 0, cache: 0, sortie: 0, reflexion: 0, prix: 0, sansPrix: 0 });
function ajouter(s, a) {
  const p = prix(a);
  s.appels++;
  s.entree += a[2];
  s.cache += a[3];
  s.sortie += a[4];
  s.reflexion += a[5];
  if (p === null) s.sansPrix++;
  else s.prix += p;
}

/** Relevés gardés dans un carnet : un fil supprimé dans Antigravity reste compté. */
export function consommation(profil, { now = () => Date.now() } = {}) {
  const source = join(profil, 'hub', 'user', '.gemini', 'antigravity-cli');
  const fichier = join(profil, 'consommation.json');
  let carnet;
  function charger() {
    if (carnet) return carnet;
    carnet = { v: 1, fils: {} };
    if (existsSync(fichier))
      try {
        const lu = JSON.parse(readFileSync(fichier, 'utf8'));
        if (lu.v !== 1 || !lu.fils || typeof lu.fils !== 'object') throw Error();
        carnet = lu;
      } catch {
        // Ne jamais écraser un carnet illisible : il contient peut-être des fils supprimés depuis.
        renameSync(fichier, fichier + '.' + now() + '.abime');
      }
    return carnet;
  }
  function relever() {
    const { fils } = charger();
    const dossier = join(source, 'conversations');
    let change = false,
      echecs = 0;
    const bases = existsSync(dossier) ? readdirSync(dossier).filter((f) => /^[\w-]{8,64}\.db$/.test(f)) : [];
    for (const nom of bases) {
      const id = nom.slice(0, -3);
      const base = join(dossier, nom),
        voix = join(source, 'voice_chats', id + '.json');
      const marque = empreinte(base, base + '-wal', voix);
      if (fils[id]?.marque === marque) continue;
      // Fil en cours d'écriture ou abîmé : l'ancien relevé reste, nouvel essai au prochain passage.
      try {
        const { appels, illisibles } = lireFil(base);
        let durees = [];
        if (existsSync(voix)) durees = lireVoix(voix);
        const par = new Map([...(fils[id]?.voix || []), ...durees]);
        fils[id] = { marque, appels: unir(fils[id]?.appels, appels), illisibles, voix: [...par] };
        change = true;
      } catch {
        echecs++;
      }
    }
    if (change) {
      mkdirSync(dirname(fichier), { recursive: true });
      writeFileSync(fichier + '.tmp', JSON.stringify(carnet));
      renameSync(fichier + '.tmp', fichier);
    }
    return { bases: bases.length, echecs };
  }
  function bilan() {
    const etat = relever();
    const jours = {},
      modeles = {},
      total = somme(),
      vocal = somme(),
      vus = new Set();
    let illisibles = 0;
    const jour = (ms) => (jours[jourDe(ms)] ??= { ...somme(), voix: { appels: 0, secondes: 0 } });
    const voix = { appels: 0, secondes: 0 };
    for (const f of Object.values(charger().fils)) {
      illisibles += f.illisibles || 0;
      for (const a of f.appels) {
        // Un fil dupliqué recopie ses anciens appels : les compter une fois.
        const cle = a.join('|');
        if (vus.has(cle)) continue;
        vus.add(cle);
        const m = (modeles[a[1]] ??= { nom: tarif(a[1])?.nom || a[1], ...somme() });
        for (const s of [total, jour(a[0]), m, ...(f.voix.length ? [vocal] : [])]) ajouter(s, a);
      }
      for (const [debut, secondes] of f.voix)
        for (const v of [voix, jour(debut).voix]) {
          v.appels++;
          v.secondes += secondes;
        }
    }
    return {
      aujourdhui: jourDe(now()),
      releve: new Date(now()).toISOString(),
      total,
      vocal,
      voix,
      jours: Object.entries(jours)
        .map(([jour, s]) => ({ jour, ...s }))
        .sort((a, b) => a.jour.localeCompare(b.jour)),
      modeles: Object.values(modeles).sort((a, b) => b.prix - a.prix),
      illisibles: illisibles + etat.echecs,
      tarifs: {
        releve: TARIFS.releve,
        source: TARIFS.source,
        cachePayant: jourDe(now()) >= TARIFS.cachePayant,
      },
    };
  }
  return { relever, bilan };
}
