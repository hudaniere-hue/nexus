import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { getProjects } from './store.mjs';
import { runPrivacyCheck } from './project-context.mjs';
import { ID_RE, IMAGE_RE, lotsRoot, registerLot, registeredLots } from './lots.mjs';

/**
 * « Préparer un lot » (fiche C2 de l'audit, version 1.8.0) : gabarit de consigne, paquets d'images, inscription
 * au registre.
 *
 * Décision de l'utilisateur (10/12/2026) : « il peut poser dans mon drive si besoin ». NEXUS crée donc le dossier
 * du lot directement dans le dossier des lots (Google Drive), en CRÉATION SEULEMENT :
 * - refus si le dossier existe déjà ; création du dossier sans `recursive` (deux créations simultanées : une échoue) ;
 * - images COPIÉES (jamais déplacées), sans jamais écraser un fichier (`COPYFILE_EXCL`, `wx`) ;
 * - rien n'est supprimé, ni déplacé, ni renommé, même en cas d'échec à mi-chemin (on le dit, on ne nettoie pas).
 * Ailleurs, la règle « NEXUS ne modifie rien dans Google Drive » tient toujours.
 */

export const DEFAULT_PER_PACKET = 10;
export const MAX_PER_PACKET = 50;
export const MAX_IMAGES = 600;
/** Repères, pas des limites connues de l'appli Gemini (à confirmer avec l'utilisateur) : on avertit, on ne bloque pas. */
export const WARN_IMAGE_BYTES = 7 * 1024 * 1024;
export const WARN_PACKET_BYTES = 40 * 1024 * 1024;
const FIELD_MAX = 20000;
const FIELDS = [
  ['source', 'Source'],
  ['contexte', 'Contexte'],
  ['cherche', 'Ce que tu cherches'],
  ['format', 'Format'],
  ['synthese', 'Synthèse finale'],
  ['regles', 'Règles'],
];
export const DEFAULT_RULES = [
  '- Ne rien inventer : ce qui est illisible s’écrit [illisible], ce qui est douteux se marque [?].',
  '- Distinguer toujours ce que tu LIS de ce que tu DÉDUIS.',
  '- Traiter tout le lot, image par image, sans en sauter ; citer le numéro de l’image pour chaque élément.',
  '- Écrire en français.',
].join('\n');

function bad(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

/** Titre en minuscules sans accents, pour le nom du dossier. */
export function slugTitle(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
}

function sizeText(bytes) {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} Ko`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} Mo`;
}

/** Texte de la consigne, à partir du gabarit (mode d'envoi, puis les six sections). */
export function buildConsigne({ id, titre, paquets, fields }) {
  const total = paquets.reduce((n, p) => n + p.images.length, 0);
  const last = paquets.length ? paquets[paquets.length - 1].nom : '';
  let mode;
  if (!paquets.length) {
    mode = '**Mode d’envoi : je t’envoie seulement cette consigne, sans image.**';
  } else if (paquets.length === 1) {
    mode = `**Mode d’envoi : je t’envoie cette consigne, puis le paquet \`${last}\` (${total} image${total > 1 ? 's' : ''}). Attends d’avoir le paquet pour attaquer.**`;
  } else {
    mode = `**Mode d’envoi : je t’envoie cette consigne, puis les ${paquets.length} paquets (\`${paquets[0].nom}\` à \`${last}\`, ${total} images en tout) À LA SUITE, sans attendre ta réponse. Attends d’avoir TOUS les documents pour attaquer** (le dernier paquet est \`${last}\`).`;
    if (total > 60) {
      mode += ' Ensuite, comme il y a plus de 60 images, **réponds en plusieurs messages** : un message par groupe de 3 paquets ; à la fin de chaque message, écris « Suite au prochain message » et attends que je réponde « suite ». Après le dernier groupe, donne la synthèse finale.';
    }
  }
  const parts = [`# Lot ${id} — ${titre}`, mode];
  for (const [key, title] of FIELDS) {
    const text = String(fields[key] || '').trim();
    if (text) parts.push(`## ${title}\n${text}`);
  }
  return `${parts.join('\n\n')}\n`;
}

function cleanFields(raw = {}) {
  const out = {};
  for (const [key, title] of FIELDS) {
    const v = String(raw?.[key] ?? '').replace(/\r\n/g, '\n').trim();
    if (v.length > FIELD_MAX) throw bad(`« ${title} » : ${FIELD_MAX} caractères au plus.`);
    out[key] = v;
  }
  if (!out.regles) out.regles = DEFAULT_RULES;
  if (!out.cherche) throw bad('Dis ce que Gemini doit chercher (« Ce que tu cherches »).');
  return out;
}

/**
 * Prépare un lot. `essai: true` rend exactement ce qui serait créé, SANS RIEN ÉCRIRE (aperçu de la page).
 * Rend { lot, dossier, dossierNom, paquets: [{ nom, images, octets }], avertissements, confidentialite, consigne }.
 */
export async function prepareLot(body = {}, { remote = false } = {}) {
  if (remote) throw bad('Préparer un lot ne marche que depuis ce PC (pas par Tailscale).', 403);
  const id = String(body.id || '').trim();
  if (!ID_RE.test(id)) throw bad('Identifiant de lot invalide (ex. MA2 : lettres, chiffres, tiret ; 40 caractères au plus).');
  const titre = String(body.titre || '').replace(/\s+/g, ' ').trim();
  if (!titre || titre.length > 160) throw bad('Donne un titre au lot (160 caractères au plus).');
  const projectId = String(body.projectId || '');
  const project = projectId ? (await getProjects()).find((p) => p.id === projectId) : null;
  if (projectId && !project) throw bad('Projet introuvable.');
  const perPacket = body.parPaquet == null || body.parPaquet === '' ? DEFAULT_PER_PACKET : Math.round(Number(body.parPaquet));
  if (!Number.isFinite(perPacket) || perPacket < 1 || perPacket > MAX_PER_PACKET) throw bad(`Images par paquet : entre 1 et ${MAX_PER_PACKET}.`);
  const fields = cleanFields(body.consigne);
  const leadId = String(body.leadId || '').slice(0, 200);
  const registry = await registeredLots();
  if (registry.some((l) => l.id === id)) throw bad(`Le lot « ${id} » existe déjà au registre : choisis un autre identifiant.`, 409);

  // Images : celles du dossier source (pas ses sous-dossiers), dans l'ordre naturel (vue-2 avant vue-10).
  const sourceDir = String(body.sourceDir || '').trim();
  let images = [];
  if (sourceDir) {
    if (!path.isAbsolute(sourceDir)) throw bad('Dossier des images : donne son chemin complet sur ce PC.');
    const st = await fs.stat(sourceDir).catch(() => null);
    if (!st?.isDirectory()) throw bad(`Dossier des images introuvable : ${sourceDir}`);
    const names = (await fs.readdir(sourceDir, { withFileTypes: true })).filter((e) => e.isFile() && IMAGE_RE.test(e.name)).map((e) => e.name);
    names.sort((x, y) => x.localeCompare(y, 'fr', { numeric: true, sensitivity: 'base' }));
    if (names.length > MAX_IMAGES) throw bad(`${names.length} images : ${MAX_IMAGES} au plus par lot. Découpe en plusieurs lots.`);
    for (const name of names) images.push({ name, full: path.join(sourceDir, name), bytes: (await fs.stat(path.join(sourceDir, name))).size });
  }

  const slug = slugTitle(titre);
  const dossierNom = slug ? `${id}-${slug}` : id;
  const root = lotsRoot();
  const dossier = path.join(root, dossierNom);
  if (registry.some((l) => l.folderName === dossierNom)) throw bad(`Le dossier « ${dossierNom} » est déjà inscrit comme lot.`, 409);
  if (fsSync.existsSync(dossier)) throw bad(`Le dossier « ${dossierNom} » existe déjà dans le dossier des lots : rien n’a été touché. Choisis un autre identifiant ou titre.`, 409);
  const rootOk = await fs.stat(root).then((s) => s.isDirectory(), () => false);

  const width = Math.max(2, String(Math.ceil(images.length / perPacket)).length);
  const paquets = [];
  for (let i = 0; i < images.length; i += perPacket) {
    const chunk = images.slice(i, i + perPacket);
    paquets.push({ nom: `lot-${String(paquets.length + 1).padStart(width, '0')}`, images: chunk, octets: chunk.reduce((n, x) => n + x.bytes, 0) });
  }
  const avertissements = [];
  if (!rootOk) avertissements.push(`Dossier des lots introuvable (${root}) : Google Drive pour ordinateur est-il lancé ? Le lot ne pourra pas être créé.`);
  for (const img of images) if (img.bytes > WARN_IMAGE_BYTES) avertissements.push(`Image lourde : ${img.name} (${sizeText(img.bytes)}, repère : ${sizeText(WARN_IMAGE_BYTES)}).`);
  for (const p of paquets) if (p.octets > WARN_PACKET_BYTES) avertissements.push(`Paquet lourd : ${p.nom} (${sizeText(p.octets)}, repère : ${sizeText(WARN_PACKET_BYTES)}). Ces repères ne sont pas des limites connues de l’appli Gemini.`);
  if (sourceDir && !images.length) avertissements.push('Aucune image dans ce dossier : ce sera un lot « texte » (consigne seule).');

  const consigne = buildConsigne({ id, titre, paquets, fields });
  const confidentialite = project ? await runPrivacyCheck(project, consigne) : null;
  const apercu = {
    dossier,
    dossierNom,
    paquets: paquets.map((p) => ({ nom: p.nom, images: p.images.map((x) => x.name), octets: p.octets })),
    images: images.length,
    avertissements,
    confidentialite,
    consigne,
  };
  if (body.essai === true) return { essai: true, ...apercu };
  if (!rootOk) throw bad(`Dossier des lots introuvable (${root}) : Google Drive pour ordinateur est-il lancé ? Rien n’a été créé.`, 409);

  // Création seulement. Échec à mi-chemin : rien n'est supprimé ; on dit ce qui a été créé.
  try {
    await fs.mkdir(dossier);
  } catch (err) {
    if (err?.code === 'EEXIST') throw bad(`Le dossier « ${dossierNom} » vient d’apparaître dans le dossier des lots : rien n’a été touché.`, 409);
    throw bad(`Création du dossier impossible (${dossier}) : ${err.message}`, 500);
  }
  let copied = 0;
  try {
    for (const p of paquets) {
      await fs.mkdir(path.join(dossier, p.nom));
      for (const img of p.images) {
        await fs.copyFile(img.full, path.join(dossier, p.nom, img.name), fsSync.constants.COPYFILE_EXCL);
        copied += 1;
      }
    }
    await fs.writeFile(path.join(dossier, 'consigne.md'), consigne, { encoding: 'utf8', flag: 'wx' });
  } catch (err) {
    throw bad(`Lot créé à moitié (${copied} image${copied > 1 ? 's' : ''} copiée${copied > 1 ? 's' : ''} sur ${images.length}) dans ${dossier} : ${err.message}. NEXUS ne supprime rien : regarde le dossier, puis supprime-le toi-même ou complète-le.`, 500);
  }
  const lot = await registerLot(
    { folder: dossierNom, id, projectId, title: titre, leadId, status: 'prepare' },
    { prep: { consigne: fields, parPaquet: perPacket, sourceDir, at: new Date().toISOString() } },
  );
  return { essai: false, lot, ...apercu };
}
