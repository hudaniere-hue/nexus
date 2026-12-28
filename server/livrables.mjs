// Une version est un instantané immuable du contenu. L'identifiant de la première version
// identifie le livrable, y compris pour un aperçu créé avant la 1.29.
const bad = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const kinds = ['manual', 'nexus', 'run', 'file', 't3'];

export function cleanOrigin(raw) {
  if (raw == null) return { kind: 'manual' };
  if (typeof raw !== 'object' || !kinds.includes(raw.kind)) throw bad('Origine du livrable inconnue.');
  const result = { kind: raw.kind };
  for (const key of ['threadId', 'runId', 'environmentId', 'messageId', 'attachmentId', 'slot', 'projetT3']) {
    const value = raw[key];
    if (value == null || value === '') continue;
    const max = raw.kind === 't3' && ['messageId','runId'].includes(key) ? 512 : key === 'attachmentId' ? 300 : 180;
    if (typeof value !== 'string' || value.length > max
      || value.trim() !== value || /[\u0000-\u001f\u007f]/.test(value)) {
      throw bad('Référence de source invalide.');
    }
    result[key] = value;
  }
  if (['t3','nexus'].includes(raw.kind) && !result.threadId) throw bad('Le fil de la source est requis.');
  if (raw.kind === 'run' && !result.runId) throw bad('L’exécution de la source est requise.');
  return result;
}

export const familyId = item => item.documentId || item.id;
export const nextDate = item => new Date(Math.max(Date.now(), (Date.parse(item.majLe || item.creeLe) || 0) + 1)).toISOString();

export function cleanZone(raw) {
  if (raw == null) return null;
  const { x, y, w, h } = raw;
  if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0
    || x + w > 1.000001 || y + h > 1.000001) throw bad('La zone dépasse le document.');
  return { x, y, w, h };
}

// Un titre ou un nom de fichier déposé à la main ne suffit jamais à fusionner deux travaux.
function sourceKey(item) {
  const o = item.origin;
  if (!o || o.kind === 'manual' || o.repriseDe) return '';
  const scope = [item.projectId || '', o.kind, o.environmentId || '', o.projetT3 || '', o.threadId || ''];
  if (o.kind === 'file') {
    return item.projectId && item.sourcePath ? JSON.stringify([...scope, item.sourcePath]) : '';
  }
  if (o.kind === 't3' && !o.runId && !o.messageId) {
    if (o.attachmentId) return JSON.stringify([...scope, 'piece', o.attachmentId]);
    return item.sourcePath ? JSON.stringify([...scope, 'fichier', item.sourcePath]) : '';
  }
  if (!(o.runId || o.messageId)) return '';
  // Le bouton natif de T3 fournit aussi le message. Le lecteur local identifie la même réponse par le tour.
  const message = o.kind === 't3' && o.runId ? '' : o.messageId || '';
  return JSON.stringify([...scope, o.runId || '', message, o.slot || '', o.attachmentId || '']);
}

// Appelé exclusivement dans la file d'écriture. Deux clics ou deux onglets ne doivent
// pas produire deux V2. Une branche concurrente différente exige un choix explicite.
export function prepareVersion(all, item, { parentId = '', reporterNotes = true, texte = '', newNoteId }) {
  const currentKey = sourceKey(item);
  let parent;
  if (parentId) {
    parent = all.find(x => x.id === parentId);
    if (!parent) throw bad('Version de départ introuvable.', 404);
    if (parent.projectId !== item.projectId) throw bad('Les deux versions doivent appartenir au même projet.', 409);
    if (parent.lotId || item.lotId || item.format === 'lot' || parent.format === 'lot') throw bad('Un lot ne peut pas être révisé.');
    const latest = all.find(x => familyId(x) === familyId(parent));
    if (latest.id !== parent.id) {
      if (latest.parentId === parent.id && latest.fingerprint === item.fingerprint && latest.format === item.format
          && (!currentKey || currentKey === sourceKey(latest))) return latest;
      throw bad('Une nouvelle version existe déjà. Ouvre-la avant d’ajouter la suivante.', 409);
    }
    // Une révision manuelle garde le chemin vers sa source exacte (message, tour, côté du duel).
    // Elle ne peut pas se faire passer pour une nouvelle publication de cette même source.
    if (item.origin.kind === 'manual' && parent.origin && parent.origin.kind !== 'manual') {
      item.origin = { ...parent.origin, repriseDe: parent.id };
      if (parent.origin.kind === 'file') item.sourcePath = parent.sourcePath;
    }
  } else if (currentKey) {
    const prior = all.find(x => sourceKey(x) === currentKey);
    if (prior?.fingerprint === item.fingerprint && prior.format === item.format) return prior;
    if (prior && all.find(x => familyId(x) === familyId(prior)).id === prior.id) parent = prior;
  }
  if (!parent) return null;
  // Le rapprochement par source suit les mêmes règles que le choix explicite d’une version.
  if (parent.lotId || item.lotId || parent.format === 'lot' || item.format === 'lot') throw bad('Un lot ne peut pas être révisé.');
  if (parent.fingerprint === item.fingerprint && parent.format === item.format) return parent;
  item.documentId = familyId(parent);
  item.parentId = parent.id;
  item.revision = (parent.revision || 1) + 1;
  if (reporterNotes !== false) {
    item.notes = (parent.notes || []).filter(n => n.statut !== 'traitee').map(n => {
      const pos = n.extrait ? texte.indexOf(n.extrait) : -1;
      const lost = Boolean(n.zone || (n.extrait && (pos < 0 || texte.indexOf(n.extrait, pos + 1) >= 0)));
      return {
        ...n, id: newNoteId(), statut: 'ouverte', aReplacer: lost,
        provenance: { id: n.id, apercuId: parent.id, revision: parent.revision || 1 },
      };
    });
  }
  return null;
}

// Réserver le quota de rotation aux documents sans travail humain ni historique.
export function rotation(all, limit) {
  const protectedFamilies = new Set();
  for (const item of all) {
    if (item.lieAuCoffre || item.epingle || item.gardes?.length || item.notes?.length || item.valide || item.revision > 1) {
      protectedFamilies.add(familyId(item));
    }
  }
  const kept = [], removed = [];
  let count = 0;
  for (const item of all) {
    if (protectedFamilies.has(familyId(item)) || count++ < limit) kept.push(item);
    else removed.push(item);
  }
  return { kept, removed };
}
