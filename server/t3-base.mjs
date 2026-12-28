/**
 * Quelle version de T3 correspond à la base de la personne ?
 *
 * T3 transforme sa base au premier démarrage d'une version plus récente, sans sauvegarde. L'ancienne version sait encore
 * l'ouvrir, avec un simple avertissement, mais travaille alors sur un format qu'elle ne connaît pas (la recherche dans un
 * fil casse). Le programme à lancer se déduit donc de la base, jamais du plus grand numéro installé.
 * Lecture seule : aucune conversation n'est consultée, seulement le numéro de la dernière transformation.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { T3_SUPPORTEES, T3_VERSION } from './t3-version.mjs';

const TTL_MS = 2000;
let cache = null;
let epingle = null;

export const fichierBase = (home) => path.join(home, 'userdata', 'statev2.sqlite');

/** { presente, tete, illisible } ; tete vaut null si la base existe sans numéro lisible. */
export function lireTete(home) {
  const fichier = fichierBase(home);
  if (!home || !fs.existsSync(fichier)) return { presente: false, tete: 0 };
  let db;
  try {
    // SQLite n'est demandé que si une base T3 existe.
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
    db = new DatabaseSync(fichier, { readOnly: true, timeout: 500 });
    const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='effect_sql_migrations'").get();
    if (!table) return { presente: true, tete: null };
    const n = db.prepare('SELECT MAX(migration_id) AS n FROM effect_sql_migrations').get()?.n;
    return { presente: true, tete: Number.isInteger(n) ? n : null };
  } catch {
    return { presente: true, tete: null, illisible: true };
  } finally {
    try { db?.close(); } catch { /* déjà fermée */ }
  }
}

/**
 * Version de T3 à utiliser pour ce dossier : { version, tete, etat }.
 *  'neuve'      aucune base : la version installée par NEXUS
 *  'demarrage'  première ouverture en cours : la version lancée par NEXUS
 *  'connue'     la base correspond exactement à une version prise en charge
 *  'ancienne'   base d'avant les versions prises en charge : la plus ancienne la transforme, comme auparavant
 *  'inconnue'   format sans historique : la version installée par NEXUS, comme avant
 *  'illisible'  base occupée ou abîmée : ne rien lancer, relire plus tard
 *  'inachevee'  transformation interrompue entre deux versions : reprendre la sauvegarde
 *  'recente'    base écrite par un T3 plus récent que NEXUS : ne rien lancer
 */
export function versionPourBase(home) {
  if (epingle && epingle.home === home && epingle.fin > Date.now()) return { version: epingle.version, tete: null, etat: 'demarrage' };
  if (cache && cache.home === home && Date.now() - cache.at < TTL_MS) return cache.valeur;
  const { presente, tete, illisible } = lireTete(home);
  const connue = tete !== null && T3_SUPPORTEES.find((v) => v.migration === tete);
  const max = Math.max(...T3_SUPPORTEES.map((v) => v.migration));
  const plusAncienne = T3_SUPPORTEES.reduce((a, b) => (b.migration < a.migration ? b : a));
  const valeur = !presente ? { version: T3_VERSION, tete, etat: 'neuve' }
    : connue ? { version: connue.version, tete, etat: 'connue' }
      : illisible ? { version: '', tete, etat: 'illisible' }
      : tete === null ? { version: T3_VERSION, tete, etat: 'inconnue' }
        : tete > max ? { version: '', tete, etat: 'recente' }
          : tete > plusAncienne.migration ? { version: '', tete, etat: 'inachevee' }
            : { version: plusAncienne.version, tete, etat: 'ancienne' };
  // Une base occupée un instant ne doit pas faire changer de programme : garder la dernière réponse sûre.
  if (valeur.etat === 'illisible' && cache?.home === home && cache.valeur.etat === 'connue') return cache.valeur;
  cache = { home, at: Date.now(), valeur };
  return valeur;
}

export function oublierBase() { cache = null; }

/** Première ouverture : la base naît avec des numéros intermédiaires. Garder la version lancée jusqu'à ce que T3 soit prêt. */
export function epinglerVersion(home = '', version = '') {
  epingle = home && version ? { home, version, fin: Date.now() + 30 * 60000 } : null;
  cache = null;
}

export const MESSAGES_BASE = {
  recente: 'La base de l’Atelier vient d’un T3 plus récent que celui de cette version de NEXUS. Rien n’est lancé. Mets NEXUS à jour, ou reviens à la sauvegarde avec installation/basculer-t3.mjs --retour.',
  inachevee: 'Le passage de T3 à la nouvelle version n’est pas terminé. Rien n’est lancé. NEXUS fermé, reviens à la sauvegarde avec installation/basculer-t3.mjs --retour, puis recommence.',
  illisible: 'La base de l’Atelier ne peut pas être lue pour l’instant. Rien n’est lancé tant que sa version n’est pas connue.',
};
