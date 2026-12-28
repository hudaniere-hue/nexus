const SERVER_DOWN_MESSAGE = 'Le serveur NEXUS ne répond pas (arrêté, ou PC éteint ou en veille). '
  + 'S’il tourne en arrière-plan, il redémarre tout seul en moins d’une minute : réessaie ensuite. '
  + 'Sinon, relance Lancer-NEXUS.bat sur le PC où tourne NEXUS.';

async function requestJson(url, options = {}) {
  let res;
  try {
    res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    });
  } catch {
    // Pas de réponse du tout (serveur arrêté, réseau coupé)
    throw new Error(SERVER_DOWN_MESSAGE);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // 502/503/504 sans message de NEXUS = Tailscale (ou un relais) n'a pas trouvé le serveur derrière.
    if ([502, 503, 504].includes(res.status) && !data.error) {
      throw new Error(SERVER_DOWN_MESSAGE);
    }
    // Un refus peut porter un code que la page sait traiter (ex. « gpu-busy » : proposer de lancer quand même).
    throw Object.assign(new Error(data.error || `Erreur HTTP ${res.status}`), { code: data.code || '', reasons: data.reasons || null, status: res.status });
  }
  return data;
}

export const api = {
  workshop: (route,body,signal) => requestJson('/api/notes/'+route, body
    ? {method:'POST',body:JSON.stringify(body)} : {signal}),
  obsidianNotes: (id, params = {}) => requestJson('/api/projects/' + encodeURIComponent(id) + '/obsidian?' + new URLSearchParams(params)),
  obsidianWrite: (id, payload) => requestJson('/api/projects/' + encodeURIComponent(id) + '/obsidian', { method: 'POST', body: JSON.stringify(payload) }),
  getState: (force = false) => requestJson(force ? '/api/state?force=1' : '/api/state'),
  getQuota: (force = false) => requestJson(force ? '/api/quota?force=1' : '/api/quota'),
  getHealth: () => requestJson('/api/health'),
  getTailscalePeers: () => requestJson('/api/tailscale/peers'),
  createMission: (payload) => requestJson('/api/missions', { method: 'POST', body: JSON.stringify(payload) }),
  deleteMission: (id) => requestJson(`/api/missions/${id}`, { method: 'DELETE' }),
  createNode: (payload) => requestJson('/api/nodes', { method: 'POST', body: JSON.stringify(payload) }),
  deleteNode: (id) => requestJson(`/api/nodes/${id}`, { method: 'DELETE' }),
  testNode: (id) => requestJson(`/api/nodes/${id}/test`, { method: 'POST' }),
  createProject: (payload) => requestJson('/api/projects', { method: 'POST', body: JSON.stringify(payload) }),
  deleteProject: (id) => requestJson(`/api/projects/${id}`, { method: 'DELETE' }),
  updateProject: (id, payload) => requestJson(`/api/projects/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  scanProject: (id) => requestJson(`/api/projects/${id}/scan`),
  getProjectContext: (id) => requestJson(`/api/projects/${encodeURIComponent(id)}/context`),
  getProjectState: (id, { limit, q } = {}) => {
    const p = new URLSearchParams();
    if (limit !== undefined && limit !== null && limit !== '') p.set('limit', String(limit));
    if (q) p.set('q', String(q));
    const qs = p.toString();
    return requestJson(`/api/projects/${encodeURIComponent(id)}/state${qs ? `?${qs}` : ''}`);
  },
  listProjectStateVersions: (id) => requestJson(`/api/projects/${encodeURIComponent(id)}/etats`),
  // extra : { base: version lue, force: confirmé malgré l'alerte de confidentialité }
  saveProjectState: (id, etat, extra = {}) => requestJson(`/api/projects/${encodeURIComponent(id)}/state`, { method: 'PUT', body: JSON.stringify({ etat, ...extra }) }),
  addProjectJournal: (id, payload) => requestJson(`/api/projects/${encodeURIComponent(id)}/journal`, { method: 'POST', body: JSON.stringify(payload) }),
  checkProjectText: (id, text) => requestJson(`/api/projects/${encodeURIComponent(id)}/controle`, { method: 'POST', body: JSON.stringify({ text }) }),
  threadLogDraft: (id, payload = {}) => requestJson(`/api/threads/${encodeURIComponent(id)}/consigner`, { method: 'POST', body: JSON.stringify(payload) }),
  runHistory: (params, signal) => requestJson('/api/history?' + new URLSearchParams(params), { signal }),
  getRun: (id) => requestJson(`/api/runs/${encodeURIComponent(id)}`),
  getImages: (limit = 60, filtre = '', q = '') => requestJson(`/api/images?limit=${encodeURIComponent(limit)}${filtre ? `&filtre=${encodeURIComponent(filtre)}` : ''}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
  getGpuStatus: (force = false) => requestJson(force ? '/api/images/carte?force=1' : '/api/images/carte'),
  createImages: (payload) => requestJson('/api/images', { method: 'POST', body: JSON.stringify(payload) }),
  openImagesFolder: () => requestJson('/api/images/dossier', { method: 'POST', body: '{}' }),
  cancelImages: () => requestJson('/api/images/annuler', { method: 'POST', body: '{}' }),
  deleteImage: (id) => requestJson(`/api/images/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  shareImage: (id, partage) => requestJson(`/api/images/${encodeURIComponent(id)}/partager`, { method: 'POST', body: JSON.stringify({ partage }) }),
  // Version 1.14.0 : le fichier tel quel dans le corps de la requête.
  importImage: (file, note = '') => requestJson(`/api/images/importer${note ? `?note=${encodeURIComponent(note)}` : ''}`, { method: 'POST', body: file, headers: { 'Content-Type': file.type || 'application/octet-stream' } }),
  trainLora: (payload) => requestJson('/api/images/entrainer', { method: 'POST', body: JSON.stringify(payload) }),
  deleteLora: (fichier) => requestJson(`/api/images/loras/${encodeURIComponent(fichier)}`, { method: 'DELETE' }),
  retoucheImage: (id, payload) => requestJson(`/api/images/${encodeURIComponent(id)}/retoucher`, { method: 'POST', body: JSON.stringify(payload) }),
  hideImage: (id, masquee) => requestJson(`/api/images/${encodeURIComponent(id)}/masquer`, { method: 'POST', body: JSON.stringify({ masquee }) }),
  favoriteImage: (id, favori) => requestJson(`/api/images/${encodeURIComponent(id)}/favori`, { method: 'POST', body: JSON.stringify({ favori }) }),
  upscaleBatch: (payload) => requestJson('/api/images/agrandir-lot', { method: 'POST', body: JSON.stringify(payload) }),
  warmImages: (payload) => requestJson('/api/images/garder-pret', { method: 'POST', body: JSON.stringify(payload) }),
  copyImage: (id, projectId) => requestJson(`/api/images/${encodeURIComponent(id)}/copier`, { method: 'POST', body: JSON.stringify({ projectId }) }),
  listSnapshots: (id) => requestJson(`/api/projects/${id}/snapshots`),
  createSnapshot: (id, label) => requestJson(`/api/projects/${id}/snapshots`, { method: 'POST', body: JSON.stringify({ label }) }),
  previewSnapshot: (id, snapId) => requestJson(`/api/projects/${id}/snapshots/${snapId}/preview`),
  restoreSnapshot: (id, snapId) => requestJson(`/api/projects/${id}/snapshots/${snapId}/restore`, { method: 'POST' }),
  createIdea: (payload) => requestJson('/api/ideas', { method: 'POST', body: JSON.stringify(payload) }),
  deleteIdea: (id) => requestJson(`/api/ideas/${id}`, { method: 'DELETE' }),
  updateSettings: (payload) => requestJson('/api/settings', { method: 'PUT', body: JSON.stringify(payload) }),
  runMission: (payload) => requestJson('/api/run/mission', { method: 'POST', body: JSON.stringify(payload) }),
  runDuel: (payload) => requestJson('/api/run/duel', { method: 'POST', body: JSON.stringify(payload) }),
  runRelay: (payload) => requestJson('/api/run/relay', { method: 'POST', body: JSON.stringify(payload) }),
  cancelRun: (id) => requestJson(`/api/run/${id}/cancel`, { method: 'POST' }),
  exportRun: (id) => requestJson(`/api/runs/${id}/export`, { method: 'POST' }),
  deleteRun: (id) => requestJson(`/api/runs/${id}`, { method: 'DELETE' }),
  listThreads: () => requestJson('/api/threads'),
  // `seen` : le fil est ouvert dans la page, ses réponses sont lues (l'accueil ne le signale plus).
  getThread: (id, seen = false) => requestJson(`/api/threads/${encodeURIComponent(id)}${seen ? '?vu=1' : ''}`),
  addThreadParticipant: (id, payload) => requestJson(`/api/threads/${encodeURIComponent(id)}/participants`, { method: 'POST', body: JSON.stringify(payload) }),
  getHome: () => requestJson('/api/home'),
  // Lots pour l'appli Gemini (vague 4)
  getLots: () => requestJson('/api/lots'),
  scanLots: () => requestJson('/api/lots/scan', { method: 'POST', body: '{}' }),
  updateLot: (id, payload) => requestJson(`/api/lots/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(payload) }),
  getLotConsigne: (id) => requestJson(`/api/lots/${encodeURIComponent(id)}/consigne`),
  getLotDetail: (id) => requestJson(`/api/lots/${encodeURIComponent(id)}/detail`),
  openLot: (id, paquet = 0) => requestJson(`/api/lots/${encodeURIComponent(id)}/ouvrir`, { method: 'POST', body: JSON.stringify(paquet ? { paquet } : {}) }),
  copyLotImages: (id, paquet = 1) => requestJson(`/api/lots/${encodeURIComponent(id)}/copier-images`, { method: 'POST', body: JSON.stringify({ paquet }) }),
  saveLotReport: (id, payload) => requestJson(`/api/lots/${encodeURIComponent(id)}/rapport`, { method: 'POST', body: JSON.stringify(payload) }),
  // File d'attente des IA (vague 4)
  getQueue: () => requestJson('/api/queue'),
  resumeQueue: () => requestJson('/api/queue/reprendre', { method: 'POST', body: '{}' }),
  queueFirst: (runId) => requestJson(`/api/queue/${encodeURIComponent(runId)}/devant`, { method: 'POST', body: '{}' }),
  queueRemove: (runId) => requestJson(`/api/queue/${encodeURIComponent(runId)}`, { method: 'DELETE' }),
  getDurations: () => requestJson('/api/stats/durees'),
  checkDemande: (payload) => requestJson('/api/demande/controle', { method: 'POST', body: JSON.stringify(payload) }),
  createThread: (payload) => requestJson('/api/threads', { method: 'POST', body: JSON.stringify(payload) }),
  ignoreThread: (id, ignorer = true) => requestJson(`/api/threads/${encodeURIComponent(id)}/ignorer`, { method: 'POST', body: JSON.stringify({ ignorer }) }),
  threadTurn: (id, payload) => requestJson(`/api/threads/${encodeURIComponent(id)}/turn`, { method: 'POST', body: JSON.stringify(payload) }),
  stopThread: (id) => requestJson(`/api/threads/${encodeURIComponent(id)}/stop`, { method: 'POST', body: '{}' }),
  driveAnswer: (id, text) => requestJson(`/api/threads/${encodeURIComponent(id)}/drive-answer`, { method: 'POST', body: JSON.stringify({ text }) }),
  gdriveStatus: () => requestJson('/api/gdrive'),
  deleteThread: (id) => requestJson(`/api/threads/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  archiveThread: (id, archiver = true) => requestJson(`/api/threads/${encodeURIComponent(id)}/archiver`, { method: 'POST', body: JSON.stringify({ archiver }) }),
  keepAnswer: (id, messageId) => requestJson(`/api/threads/${encodeURIComponent(id)}/garder`, { method: 'POST', body: JSON.stringify({ messageId }) }),
  /** Fils, livrables et demandes ensemble, pour Ctrl+K. */
  rechercher: (q, signal) => requestJson(`/api/recherche?q=${encodeURIComponent(q)}`, { signal }),
  searchThreads: (q) => requestJson(`/api/threads/recherche?q=${encodeURIComponent(q)}`),
  listProjectAnswers: (id) => requestJson(`/api/projects/${encodeURIComponent(id)}/reponses`),
  readProjectAnswer: (id, name) => requestJson(`/api/projects/${encodeURIComponent(id)}/reponses/${encodeURIComponent(name)}`),
  openProjectAnswers: (id) => requestJson(`/api/projects/${encodeURIComponent(id)}/reponses/ouvrir`, { method: 'POST', body: '{}' }),
  recheckLot: (id) => requestJson(`/api/lots/${encodeURIComponent(id)}/controler`, { method: 'POST', body: '{}' }),
  verifyLot: (id, payload) => requestJson(`/api/lots/${encodeURIComponent(id)}/verifier`, { method: 'POST', body: JSON.stringify(payload || {}) }),
  // IA locale (Ollama, ce PC) pour réécrire une description d'image
  localModels: () => requestJson('/api/images/ia-locale'),
  rewriteLocal: (payload) => requestJson('/api/images/reformuler', { method: 'POST', body: JSON.stringify(payload) }),
  startOllama: () => requestJson('/api/images/ia-locale/lancer', { method: 'POST', body: '{}' }),
  stopOllama: () => requestJson('/api/images/ia-locale/arreter', { method: 'POST', body: '{}' }),
  // Version 1.10.0 : pistes d'un projet (B2) et réflexion de Gemini pour une réponse (D7).
  projectPistes: (id) => requestJson(`/api/projects/${encodeURIComponent(id)}/pistes`),
  threadReflexion: (id, msgId) => requestJson(`/api/threads/${encodeURIComponent(id)}/reflexion?msg=${encodeURIComponent(msgId)}`),
  // Actions du projet (version 1.8.0, B1) et « Préparer un lot » (C2).
  listProjectActions: (id) => requestJson(`/api/projects/${encodeURIComponent(id)}/actions`),
  launchProjectAction: (id, actionId, confirme = false) => requestJson(`/api/projects/${encodeURIComponent(id)}/actions/${encodeURIComponent(actionId)}/lancer`, { method: 'POST', body: JSON.stringify({ confirme }) }),
  projectActionResult: (id, actionId) => requestJson(`/api/projects/${encodeURIComponent(id)}/actions/${encodeURIComponent(actionId)}/resultat`),
  // Version 1.11.0 (fiche B5) : travaux de fond.
  listFonds: (projectId = '', limit = 10) => requestJson(`/api/fonds?limit=${encodeURIComponent(limit)}${projectId ? `&projet=${encodeURIComponent(projectId)}` : ''}`),
  fond: (id, lignes = 40) => requestJson(`/api/fonds/${encodeURIComponent(id)}?lignes=${encodeURIComponent(lignes)}`),
  fondJournal: (id) => requestJson(`/api/fonds/${encodeURIComponent(id)}/journal`),
  stopFond: (id) => requestJson(`/api/fonds/${encodeURIComponent(id)}/arreter`, { method: 'POST', body: '{}' }),
  stopProjectAction: (id, actionId) => requestJson(`/api/projects/${encodeURIComponent(id)}/actions/${encodeURIComponent(actionId)}/arreter`, { method: 'POST', body: '{}' }),
  prepareLot: (payload) => requestJson('/api/lots/preparer', { method: 'POST', body: JSON.stringify(payload) }),
  listPermissions: () => requestJson('/api/permissions'),
  decidePermission: (id, allow, note = '') => requestJson(`/api/permissions/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify({ allow, note }) }),
  // Atelier T3 Code intégré
  t3Etat: () => requestJson('/api/t3/etat'),
  t3Connexion: () => requestJson('/api/t3/connexion', { method: 'POST', body: '{}' }),
  t3Fils: (projectId = '') => requestJson(projectId ? `/api/t3/fils?projet=${encodeURIComponent(projectId)}` : '/api/t3/fils'),
  t3Affiche: ({ fil = '', projetT3 = '' }) => requestJson(`/api/t3/affiche?fil=${encodeURIComponent(fil)}&projetT3=${encodeURIComponent(projetT3)}`),
  t3Relancer: (force = false) => requestJson('/api/t3/relancer', { method: 'POST', body: JSON.stringify({ force }) }),
  t3Fil: (id) => requestJson(`/api/t3/fil?id=${encodeURIComponent(id)}`),
  t3OuvrirProjet: (projet) => requestJson('/api/t3/projet', { method: 'POST', body: JSON.stringify({ projet }) }),
  t3Discuter: (payload) => requestJson('/api/t3/discuter', { method: 'POST', body: JSON.stringify(payload) }),
  // Panneau Aperçu (IA -> Humain) & Explorateur maison des projets
  t3Reponse: ({ projectId, threadId, runId = '', environmentId = '' }) =>
    requestJson('/api/t3/reponse?' + new URLSearchParams({ projet: projectId, fil: threadId, tour: runId, environnement: environmentId })),
  listApercus: ({ projectId = '', onlyPinned = false, q = '', threadId, environmentId, kind, documentId,
    filter, limit, offset, latest = false, compact = false } = {}) => {
    const p = new URLSearchParams();
    if (projectId) p.set('projet', projectId);
    if (onlyPinned) p.set('epingle', '1');
    for (const [k,v] of Object.entries({fil:threadId, environnement:environmentId, origine:kind, document:documentId,
      filtre:filter, limit, offset})) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
    if (latest) p.set('recent', '1');
    if (compact) p.set('compact', '1');
    if (q) p.set('q', q);
    const qs = p.toString();
    return requestJson(`/api/apercus${qs ? `?${qs}` : ''}`);
  },
  getApercu: (id, markRead = false) => requestJson(`/api/apercus/${encodeURIComponent(id)}${markRead ? '?lu=1' : ''}`),
  createApercu: (payload) => requestJson('/api/apercus', { method: 'POST', body: JSON.stringify(payload) }),
  updateApercu: (id, patch) => requestJson(`/api/apercus/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteApercu: (id, version) => requestJson(`/api/apercus/${encodeURIComponent(id)}` + (version ? '?version=' + encodeURIComponent(version) : ''), { method: 'DELETE' }),
  addApercuNote: (id, payload) => requestJson(`/api/apercus/${encodeURIComponent(id)}/notes`, { method: 'POST', body: JSON.stringify(payload) }),
  updateApercuNote: (id, noteId, patch) => requestJson('/api/apercus/' + encodeURIComponent(id) + '/notes/' + encodeURIComponent(noteId), { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteApercuNote: (id, noteId, version) => requestJson(`/api/apercus/${encodeURIComponent(id)}/notes/${encodeURIComponent(noteId)}` + (version ? '?version=' + encodeURIComponent(version) : ''), { method: 'DELETE' }),
  saveApercuToProject: (id, projectId) => requestJson(`/api/apercus/${encodeURIComponent(id)}/enregistrer`, { method: 'POST', body: JSON.stringify({ projectId }) }),
  listProjectDocuments: (id) => requestJson(`/api/projects/${encodeURIComponent(id)}/documents`),
  openSavedLivrable: (id, name) => requestJson('/api/projects/' + encodeURIComponent(id) + '/documents/' + encodeURIComponent(name) + '/livrable', { method: 'POST' }),
  readProjectSavedDoc: (id, name) => requestJson(`/api/projects/${encodeURIComponent(id)}/documents/${encodeURIComponent(name)}`),
  listProjectFiles: (id, dir = '') => requestJson(`/api/projects/${encodeURIComponent(id)}/fichiers${dir ? `?dossier=${encodeURIComponent(dir)}` : ''}`),
  readProjectFile: (id, relPath) => requestJson(`/api/projects/${encodeURIComponent(id)}/fichier?chemin=${encodeURIComponent(relPath)}`),
  pushProjectFileToApercu: (id, chemin, titre = '', { parentId = '', reporterNotes = true } = {}) => requestJson(`/api/projects/${encodeURIComponent(id)}/fichier/apercu`, { method: 'POST', body: JSON.stringify({ chemin, titre, parentId, reporterNotes }) }),
};

/**
 * Souscrit au flux SSE d'une exécution (chunks en temps réel + fin).
 */
export function subscribeRunStream(runId, { onChunk, onPhase, onDone, onError }) {
  const es = new EventSource(`/api/run/${encodeURIComponent(runId)}/stream`);
  let doneReceived = false;
  es.addEventListener('chunk', (ev) => {
    try {
      onChunk?.(JSON.parse(ev.data));
    } catch {
      // ignorer paquet malformé
    }
  });
  es.addEventListener('phase', (ev) => {
    try {
      onPhase?.(JSON.parse(ev.data));
    } catch {
      // ignorer
    }
  });
  es.addEventListener('done', (ev) => {
    doneReceived = true;
    try {
      onDone?.(JSON.parse(ev.data));
    } finally {
      es.close();
    }
  });
  es.addEventListener('error', (ev) => {
    if (doneReceived) {
      es.close();
      return;
    }
    if (ev.data) {
      try {
        onError?.(JSON.parse(ev.data));
      } catch {
        // ignorer
      }
    }
    es.close();
  });
  return () => es.close();
}

/**
 * Livrables reçus en direct. Un navigateur n'ouvre que 6 connexions vers un même serveur, tous onglets compris : un seul
 * onglet tient donc le flux (verrou du navigateur) et transmet aux autres. S'il se ferme, un autre prend la suite.
 */
export function subscribeApercusStream(onEvent, onReady) {
  let closed = false, es = null, retryTimer = null, canal = null, attente = null, rendre = null;
  const partage = Boolean(globalThis.navigator?.locks && globalThis.BroadcastChannel);
  const recevoir = (m) => {
    if (closed) return;
    if (m?.type === 'pret') onReady?.();
    else if (m?.type === 'apercu') onEvent?.(m.data);
  };
  const diffuser = (m) => { recevoir(m); try { canal?.postMessage(m); } catch { /* canal fermé */ } };

  const ouvrir = () => {
    if (closed) return;
    es = new EventSource('/api/apercus/flux');
    es.addEventListener('pret', () => diffuser({ type: 'pret' }));
    es.addEventListener('apercu', (ev) => {
      try { diffuser({ type: 'apercu', data: JSON.parse(ev.data) }); } catch { /* paquet malformé */ }
    });
    es.addEventListener('error', () => {
      es?.close();
      if (!closed) retryTimer = setTimeout(ouvrir, 4000);
    });
  };
  const fermer = () => {
    clearTimeout(retryTimer);
    es?.close();
    es = null;
    attente?.abort();
    rendre?.();
    rendre = null;
    canal?.close();
    canal = null;
  };
  const brancher = () => {
    if (!partage) return ouvrir();
    canal = new BroadcastChannel('nexus-apercus');
    canal.onmessage = (e) => recevoir(e.data);
    attente = new AbortController();
    navigator.locks.request('nexus-apercus-flux', { signal: attente.signal }, () => new Promise((fin) => {
      if (closed || !canal) return fin();
      rendre = fin;
      ouvrir();
    })).catch(() => { /* page quittée avant son tour */ });
    // Un autre onglet tient déjà le flux : lire la liste sans attendre le prochain message.
    navigator.locks.query().then((q) => { if (q.held?.some((l) => l.name === 'nexus-apercus-flux') && !rendre) onReady?.(); }, () => {});
  };
  // Une page quittée peut rester en mémoire dans le navigateur : elle rend la connexion, et la reprend si on y revient.
  const partir = () => fermer();
  const revenir = (e) => { if (e.persisted && !closed) brancher(); };
  globalThis.addEventListener?.('pagehide', partir);
  globalThis.addEventListener?.('pageshow', revenir);
  brancher();

  return () => {
    closed = true;
    globalThis.removeEventListener?.('pagehide', partir);
    globalThis.removeEventListener?.('pageshow', revenir);
    fermer();
  };
}
