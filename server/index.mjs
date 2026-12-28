import { createNotes, localNotes } from './notes.mjs';
import { withNotesContext } from './contexte-notes.mjs';
import crypto from 'node:crypto';
import { chooseMacFolder } from './bureau.mjs';
import { clampTimeout, resolveTimeout } from './limits.mjs';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  HOST,
  PUBLIC_DIR,
  detectEnvironment,
  getConfiguredPort,
  getDataPaths,
  ROOT_DIR,
} from './config.mjs';
// Version affichée par /api/health : celle du package.json (change avec une mise à jour).
const NEXUS_VERSION = (() => { try { return JSON.parse(fsSync.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')).version || ''; } catch { return ''; } })();
import { configurerMiseAJour, demarrerVerificationAuto, etatMiseAJour, finirMiseAJourAuDemarrage, lancerMiseAJour, marquerVu, verifierMiseAJour } from './mise-a-jour.mjs';
import {
  SANDBOX_HTML_CSP,
  addApercuNote,
  apercusEvents,
  createApercu,
  createApercuFromProjectFile,
  deleteApercu,
  deleteApercuNote,
  getApercu,
  listApercus,
  listProjectDir,
  listProjectDocuments,
  readApercuBuffer,
  readProjectDoc,
  readProjectSavedDoc,
  openSavedLivrable,
  renderHtmlForIframe,
  saveApercuToProject,
  updateApercu,
  updateApercuNote,
} from './apercus.mjs';
import { scanProject } from './projects.mjs';
import {
  cancelRun,
  getRunStreamState,
  startDuelRun,
  startMissionRun,
  startRelayRun,
  testSshNode,
} from './runner.mjs';
import {
  assertSafeId,
  resolveStaticPath,
  sanitizeSlug,
  validateSshAlias,
} from './security.mjs';
import { listInstalledSkills } from './skills.mjs';
import {
  createSnapshot,
  executeRestore,
  listSnapshots,
  previewRestore,
} from './snapshots.mjs';
import { discoverTailscalePeers } from './tailscale.mjs';
import { cleanupOldAttachments, deleteAttachments, referencedAttachmentIds, saveAttachments } from './attachments.mjs';
import { getAgyQuota } from './quota.mjs';
import { setFavorite, setHidden, setWarm, startUpscaleBatch } from './images.mjs';
import { getClaudeQuota } from './claude-quota.mjs';
import { getCodexQuota } from './codex-quota.mjs';
import { cancelImageJob, copyImageToProject, deleteImage, gpuStatus, imageFilePath, imageJobRunning, imagesState, deleteLora, importImage, MAX_IMPORT_BYTES, openImagesFolder, startTraining, shareImage, startImageJob, startRetouche, validateImageSettings } from './images.mjs';
import { knownLocalModels, localModels, ollamaLaunchInfo, rewriteImagePrompt, startOllama, stopOllama } from './local-ai.mjs';
import { fondCarteRunning, localTextRunning, markLocalText } from './gpu-lock.mjs';
import { fondDetail, fondFullLog, listFonds, recoverFonds, setFondGpuGuard, stopFond } from './fonds.mjs';
import { gpuBlockersForText } from './images.mjs';
import { checkTailscaleRequest, loadRemoteAccess } from './remote-access.mjs';
import { dotHost } from './dot/http.mjs';
import { veilleurHote } from './veilleur-http.mjs';
import { refuserEcriture } from './edition.mjs';
import { rechercher } from './recherche.mjs';
import { configureT3 } from './t3-config.mjs';
import { relancerT3, startT3Guard, t3GardienEtat } from './t3-gardien.mjs';
import { createPermissionRequest, decidePermission, listPendingPermissions, setPermissionEndpoint, waitPermissionDecision } from './permissions.mjs';
import { buildHome, buildQueueView, checkRequest } from './home.mjs';
import { applyQueueSettings, cancelWaiting, cleanQueueSettings, isWaiting, moveFirst, queueState, resumeLane } from './queue.mjs';
import { clientFromHeader, runWithClient } from './client.mjs';
import { copyLotPacketImages, listLots, lotConsigne, lotDetail, openLotFolder, recheckLot, registerLot, saveLotReport, scanLots, updateLot, verifyLot } from './lots.mjs';
import { durationStats } from './stats.mjs';
import { migrateThreadsToFiles } from './thread-store.mjs';
import { actionResult, launchAction, listActions, stopAction } from './project-actions.mjs';
import { prepareLot } from './lot-prep.mjs';
import { projectPistes } from './project-board.mjs';
import { geminiThinking } from './gemini-thinking.mjs';
import { addParticipant, archiveThread, keepAnswer, searchThreads, continuePartialTurn, createThread, deleteThread, getThread, ignoreThread, listThreads, markThreadLogged, markThreadSeen, recoverThreads, runTurn, startDriveWatcher, startLogDraft, stopThread, submitDriveAnswer } from './threads.mjs';
import {
  appendProjectJournal,
  assertPrivacy,
  buildProjectContext,
  buildProjectToolsBlock,
  listProjectAnswers,
  listStateVersions,
  openProjectAnswers,
  readProjectAnswer,
  readProjectState,
  runPrivacyCheck,
  validatePrivacyCheck,
  validateProjectContext,
  validateProjectTemplates,
  writeProjectState,
} from './project-context.mjs';
import { lightRun, runHistory, runsBeyondRecent } from './historique.mjs';
import { driveStatus } from './gdrive.mjs';
import { EFFORT_ORDER, findModel } from '../public/js/models.mjs';
import {
  cleanupStaleTmp,
  deleteRunById,
  ensureStoreInitialized,
  listArchiveMonths,
  migrateSettings,
  readArchive,
  recoverRuns,
  getIdeas,
  getMissions,
  getNodes,
  getProjects,
  getStoredProjects,
  withProjectDefaults,
  getRuns,
  getRunById,
  getSettings,
  saveIdeas,
  saveMissions,
  saveNodes,
  saveProjects,
  saveSettings,
} from './store.mjs';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res, statusCode, message) {
  sendJson(res, statusCode, { error: message });
}

/** Corps brut (envoi d'un fichier), borné. */
async function readBodyRaw(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        const err = new Error(`Fichier trop lourd : ${maxBytes / 1048576} Mo au plus.`);
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readBodyJson(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Corps de requête trop volumineux.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('JSON invalide dans le corps de la requête.'));
      }
    });
    req.on('error', reject);
  });
}

function formatRunMarkdown(run) {
  const lines = [
    `# ${run.title}`,
    '',
    `- **Type** : ${run.kind}`,
    `- **Statut** : ${run.status}${run.dryRun ? ' (simulation dry-run)' : ''}`,
    `- **Date** : ${run.createdAt}`,
    `- **Durée totale** : ${run.durationMs || 0} ms`,
    '',
    '## Prompt envoyé',
    '',
    '```text',
    run.prompt || '',
    '```',
    '',
  ];
  if (run.context) {
    lines.push('## Contexte transmis', '', '```text', run.context, '```', '');
  }
  if (run.attachments?.files?.length) {
    lines.push('## Fichiers joints', '', ...run.attachments.files.map((f) => `- ${f.name} (${f.size} octets)`), '');
  }
  for (const entry of run.entries || []) {
    lines.push(`## ${entry.label || entry.agent}`);
    lines.push('');
    lines.push(`- **Commande** : \`${entry.displayCommand}\``);
    lines.push(`- **Statut** : ${entry.status} (code ${entry.exitCode ?? '—'}, ${entry.durationMs || 0} ms)`);
    lines.push('');
    if (entry.stdout) {
      lines.push(entry.stdout);
      lines.push('');
    }
    if (entry.stderr) {
      lines.push('### Erreurs / Journal stderr');
      lines.push('```text');
      lines.push(entry.stderr);
      lines.push('```');
      lines.push('');
    }
  }
  return lines.join('\n');
}

/** Taille maximale d'une demande de lancement (fichiers joints en Base64 compris). */
const RUN_BODY_MAX_BYTES = 32 * 1024 * 1024;
const PERM_ROUTE_RE = /^\/api\/permissions\/(perm-[0-9a-f]{12})(?:\/(wait))?$/;

/**
 * Fichiers joints d'une demande : enregistrés dans data/attachments (lancement réel), ou seulement
 * listés pour une simulation (rien n'est écrit).
 */
async function prepareAttachments(body) {
  const list = Array.isArray(body.attachments) ? body.attachments : [];
  if (list.length === 0) return null;
  if (body.dryRun) {
    return {
      id: null,
      dir: '(dossier des fichiers joints)',
      files: list.map((f) => ({ name: String(f?.name || 'fichier'), size: Math.floor(String(f?.b64 || '').length * 0.75) })),
    };
  }
  return saveAttachments(list);
}

/** Modèle par défaut réglé dans les préférences pour cet agent ('' = réglage de l'outil). */
function defaultModelFor(settings, agent) {
  if (agent === 'local') return '';
  return (agent === 'claude' ? settings.defaultClaudeModel : settings.defaultAgyModel) || '';
}

function makeEntityId(prefix, seedText) {
  return `${prefix}-${sanitizeSlug(seedText).slice(0, 28)}-${crypto.randomBytes(2).toString('hex')}`;
}

async function resolveNodeOrThrow(nodeId) {
  const nodes = await getNodes();
  const found = nodes.find((n) => n.id === (nodeId || 'local'));
  if (!found) {
    throw new Error(`Nœud introuvable : ${nodeId}`);
  }
  return found;
}

const badRequest = (message) => Object.assign(new Error(message), { statusCode: 400 });

/**
 * Emplacement d'un projet : un dossier de CE PC (vérifié sur le disque) ou d'un PC de la flotte
 * (chemin absolu seulement ; son existence est vérifiée au lancement par le script distant).
 */
async function validateProjectLocation(nodeIdRaw, rawPath) {
  const nodeId = String(nodeIdRaw || 'local');
  const node = await resolveNodeOrThrow(nodeId);
  const text = String(rawPath || '').trim();
  if (!text) throw badRequest('Chemin du dossier requis.');
  if (node.type !== 'ssh') {
    const resolved = path.resolve(text);
    let st;
    try {
      st = await fs.stat(resolved);
    } catch {
      throw badRequest(`Dossier introuvable sur ce PC : ${resolved}`);
    }
    if (!st.isDirectory()) throw badRequest('Le chemin fourni n’est pas un dossier.');
    return { nodeId: 'local', path: resolved };
  }
  const absolute = node.remoteOs === 'linux' ? /^\/[^\0]*$/ : /^[A-Za-z]:\\[^\0]*$/;
  if (text.length > 400 || /[\u0000-\u001f]/.test(text) || !absolute.test(text) || /(^|[\\/])\.\.([\\/]|$)/.test(text)) {
    throw badRequest(`Chemin invalide pour « ${node.name} » : donne un chemin complet (ex. ${node.remoteOs === 'linux' ? '/home/moi/projet' : 'C:\\Users\\moi\\Desktop\\Projet'}).`);
  }
  return { nodeId: node.id, path: text };
}

/** Scan et snapshots lisent le disque de CE PC : refusés pour un projet d'un autre PC. */
function assertLocalProject(proj) {
  if (proj.nodeId && proj.nodeId !== 'local') {
    throw badRequest('Ce projet est sur un autre PC : le scan et les snapshots ne marchent que pour les dossiers de ce PC.');
  }
}

/** Dernier signe de vie du gardien (il touche ce fichier toutes les 30 s), ou null s'il n'y en a pas. */
async function guardianSeenAt() {
  try {
    const st = await fs.stat(path.join(getDataPaths().dataDir, 'logs', 'gardien.vivant'));
    return st.mtime.toISOString();
  } catch {
    return null;
  }
}

async function handleApi(req, res, urlObj, dot, notes, dotPanel, veille, essai) {
  const method = req.method || 'GET';
  const pathname = urlObj.pathname;
  if (pathname.startsWith('/api/notes/') || /^\/api\/projects\/[\w-]+\/obsidian$/.test(pathname)) {
    return notes.handle(req, res, urlObj);
  }
  if (pathname.startsWith('/api/dot/')) return dot.handle(req, res, urlObj);
  if (pathname.startsWith('/api/veilleur/')) return veille.handle(req, res, urlObj);

  // 1. Santé & état global
  // Santé : réponse légère (le gardien l'appelle toutes les 30 s). Aucun programme lancé, aucun fichier
  // de données lu : seulement la date du dernier signe de vie du gardien (data/logs/gardien.vivant).
  if (method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      app: 'NEXUS',
      ...(localNotes(req) ? { notes: 1 } : {}),
      version: NEXUS_VERSION,
      pid: process.pid,
      uptime: Math.round(process.uptime()),
      guardianSeenAt: await guardianSeenAt(),
      t3: t3GardienEtat().etat, // de mémoire : aucun appel à T3 ici
    });
  }

  // Mise à jour depuis le dépôt Git (mise-a-jour.mjs) : vérifier, mettre à jour puis redémarrer, revenir en arrière.
  if (pathname === '/api/mise-a-jour' || pathname.startsWith('/api/mise-a-jour/')) {
    if (method === 'GET' && pathname === '/api/mise-a-jour') return sendJson(res, 200, await etatMiseAJour());
    if (method === 'POST' && pathname === '/api/mise-a-jour/verifier') {
      await verifierMiseAJour({ reseau: true });
      return sendJson(res, 200, await etatMiseAJour());
    }
    if (method === 'POST' && pathname === '/api/mise-a-jour/vu') return sendJson(res, 200, await marquerVu());
    if (method === 'POST' && pathname === '/api/mise-a-jour/lancer') {
      // Changer le code de NEXUS et le redémarrer : seulement depuis ce PC, jamais par Tailscale.
      if (/\.ts\.net(:\d+)?$/i.test(String(req.headers.host || ''))) return sendError(res, 403, 'La mise à jour se lance depuis le PC où tourne NEXUS, pas par Tailscale.');
      const body = await readBodyJson(req);
      const occupe = async () => {
        const raisons = [];
        if (dotPanel?.hubOpen) raisons.push('Ferme le Hub de Dot avant la mise à jour pour préserver ton appel et tes brouillons.');
        if (dot.busy) raisons.push('Dot est en train de travailler.');
        const q = queueState();
        const tourne = Object.values(q.lanes).reduce((n, l) => n + l.running.length, 0);
        const attend = Object.values(q.lanes).reduce((n, l) => n + l.waiting.length, 0);
        if (tourne) raisons.push(`${tourne} IA ${tourne > 1 ? 'répondent' : 'répond'} en ce moment.`);
        if (attend) raisons.push(`${attend} demande${attend > 1 ? 's attendent' : ' attend'} son tour.`);
        if (imageJobRunning()) raisons.push('Une création ou retouche d’images est en cours.');
        if (localTextRunning()) raisons.push('L’IA locale est en train de répondre.');
        return raisons;
      };
      const r = await lancerMiseAJour({ occupe, retour: body?.retour === true });
      return sendJson(res, 202, { ok: true, ...r, redemarrage: true });
    }
    return sendError(res, 404, 'Route inconnue.');
  }

  // Aperçus IA -> Humain (panneau Aperçu de l'Atelier T3 + flux temps réel SSE)
  if (pathname === '/api/apercus' || pathname.startsWith('/api/apercus/')) {
    const distant = /\.ts\.net(:\d+)?$/i.test(String(req.headers.host || ''));
    const forbiddenDirs = async () => {
      const s = await getSettings().catch(() => ({}));
      return s?.images?.outDir ? [s.images.outDir] : [];
    };

    if (method === 'GET' && pathname === '/api/apercus/flux') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.write(`event: pret\ndata: ${JSON.stringify({ ok: true })}\n\n`);
      const onChange = (payload) => {
        if (payload?.type === 'memoire-notes' && !localNotes(req)) return;
        if (!res.writableEnded) res.write(`event: apercu\ndata: ${JSON.stringify(payload)}\n\n`);
      };
      const heartbeat = setInterval(() => {
        if (!res.writableEnded) res.write(': keepalive\n\n');
      }, 25000);
      apercusEvents.on('change', onChange);
      req.on('close', () => {
        clearInterval(heartbeat);
        apercusEvents.off('change', onChange);
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/apercus') {
      const projectId = urlObj.searchParams.get('projet') || '';
      const onlyPinned = urlObj.searchParams.get('epingle') === '1';
      const search = urlObj.searchParams.get('q') || '';
      const limit = Number(urlObj.searchParams.get('limit') || 100);
      const q = urlObj.searchParams;
      return sendJson(res, 200, await listApercus({
        projectId, onlyPinned, search, limit,
        threadId: q.get('fil') || '', environmentId: q.get('environnement') || '',
        kind: q.get('origine') || '', documentId: q.get('document') || '', filter: q.get('filtre') || '',
        offset: q.get('offset'), compact: q.get('compact') === '1', latest: q.get('recent') === '1',
      }));
    }

    if (method === 'POST' && pathname === '/api/apercus') {
      const body = await readBodyJson(req, 22 * 1024 * 1024);
      if (essai && (body.fichier || body.lotId)) return sendError(res, 403, 'Dans la démo, importe le fichier depuis le bouton de la page.');
      if (distant && body.fichier) return sendError(res, 403, 'Lecture d’un chemin local refusée par Tailscale.');
      let lotTitre = body.titre;
      let lotProjectId = body.projectId || '';
      if (body.lotId) {
        const info = await lotDetail(String(body.lotId).trim());
        if (!lotTitre) lotTitre = `Lot ${info.lot.id} : ${info.lot.title}`;
        if (!lotProjectId && info.lot.projectId) lotProjectId = info.lot.projectId;
      }
      const created = await createApercu({
        titre: lotTitre,
        format: body.format,
        contenu: body.contenu,
        contenuB64: body.contenuB64,
        fichier: body.fichier,
        lotId: body.lotId || '',
        projectId: lotProjectId,
        auteur: body.auteur || (req.headers['x-nexus-client'] ? 'Claude Code' : 'IA'),
        resume: body.resume || '',
        epingle: Boolean(body.epingle),
        sourcePath: body.sourcePath || '',
        parentId: body.parentId || '',
        reporterNotes: body.reporterNotes !== false,
        origin: body.origin,
        forbiddenDirs: await forbiddenDirs(),
      });
      return sendJson(res, 201, created);
    }

    const apercuRendu = pathname.match(/^\/api\/apercus\/([^/]+)\/rendu$/);
    if (method === 'GET' && apercuRendu) {
      const { meta, buffer } = await readApercuBuffer(apercuRendu[1]);
      const download = urlObj.searchParams.get('telecharger') === '1';
      if (download) {
        const fname = `${(meta.creeLe || '').slice(0, 10) || 'apercu'}_${sanitizeSlug(meta.titre)}${meta.ext || '.txt'}`;
        res.writeHead(200, {
          'Content-Type': meta.mime || 'application/octet-stream',
          'Content-Disposition': `attachment; filename="${fname}"`,
          'Cache-Control': 'no-store',
        });
        res.end(buffer);
        return;
      }
      if (meta.format === 'html') {
        const html = renderHtmlForIframe(buffer.toString('utf8'), { theme: urlObj.searchParams.get('theme') || 'sombre' });
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': SANDBOX_HTML_CSP,
        });
        res.end(html);
        return;
      }
      res.writeHead(200, {
        'Content-Type': meta.mime || 'application/octet-stream',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:;",
      });
      res.end(buffer);
      return;
    }

    const apercuSave = pathname.match(/^\/api\/apercus\/([^/]+)\/enregistrer$/);
    if (method === 'POST' && apercuSave) {
      const body = await readBodyJson(req);
      const pid = assertSafeId(String(body.projectId || ''));
      const proj = (await getProjects()).find((p) => p.id === pid);
      if (!proj) return sendError(res, 404, 'Projet introuvable.');
      return sendJson(res, 200, await saveApercuToProject(apercuSave[1], proj));
    }

    const apercuNoteDel = pathname.match(/^\/api\/apercus\/([^/]+)\/notes\/([^/]+)$/);
    if (method === 'PATCH' && apercuNoteDel) {
      return sendJson(res, 200, await updateApercuNote(apercuNoteDel[1], apercuNoteDel[2], await readBodyJson(req)));
    }
    if (method === 'DELETE' && apercuNoteDel) {
      return sendJson(res, 200, await deleteApercuNote(apercuNoteDel[1], apercuNoteDel[2], urlObj.searchParams.get('version')));
    }

    const apercuNotes = pathname.match(/^\/api\/apercus\/([^/]+)\/notes$/);
    if (method === 'POST' && apercuNotes) {
      const body = await readBodyJson(req);
      return sendJson(res, 201, await addApercuNote(apercuNotes[1], {
        texte: body.texte,
        extrait: body.extrait || '',
        zone: body.zone,
        auteur: body.auteur || 'Toi',
      }));
    }

    const apercuOne = pathname.match(/^\/api\/apercus\/([^/]+)$/);
    if (apercuOne) {
      if (method === 'GET') {
        const markRead = urlObj.searchParams.get('lu') === '1';
        return sendJson(res, 200, await getApercu(apercuOne[1], { includeContent: true, markRead }));
      }
      if (method === 'PUT' || method === 'PATCH') {
        const body = await readBodyJson(req);
        if (body && typeof body === 'object') delete body.lieAuCoffre;
        if (body?.projectId && body.version && !(await getProjects()).some(p => p.id === body.projectId)) {
          return sendError(res, 409, 'Ce projet n’est plus disponible.');
        }
        return sendJson(res, 200, await updateApercu(apercuOne[1], body));
      }
      if (method === 'DELETE') {
        return sendJson(res, 200, await deleteApercu(apercuOne[1], urlObj.searchParams.get('version')));
      }
    }
    return sendError(res, 404, 'Route Aperçu inconnue.');
  }

  // Les trois lecteurs fonctionnent sans lancer de génération.
  if (method === 'GET' && pathname === '/api/quota') {
    const force = urlObj.searchParams.get('force') === '1';
    const [agy, codex, claude] = await Promise.all([getAgyQuota({ force }), getCodexQuota({ force }), getClaudeQuota()]);
    return sendJson(res, 200, { agy, codex, claude });
  }

  // Archives (lecture seule) : ce qui a quitté runs.json et threads.json, rangé par mois.
  if (method === 'GET' && pathname === '/api/archives') {
    const type = urlObj.searchParams.get('type') === 'threads' ? 'threads' : 'runs';
    const month = urlObj.searchParams.get('mois') || '';
    if (!month) return sendJson(res, 200, { type, months: await listArchiveMonths(type) });
    if (!/^\d{4}-\d{2}$/.test(month)) return sendError(res, 400, 'Mois invalide (attendu : AAAA-MM).');
    return sendJson(res, 200, { type, month, items: await readArchive(type, month) });
  }

  if (pathname.startsWith('/api/t3/')) {
    const t3 = await import('./t3.mjs');
    const projet = async (id) => {
      const safeId = assertSafeId(String(id || ''));
      const p = (await getProjects()).find((x) => x.id === safeId);
      if (!p) throw Object.assign(new Error('Projet introuvable.'), { statusCode: 404 });
      return p;
    };
    // T3 contient un terminal : l'Atelier ne s'ouvre et ne se commande que sur ce PC, jamais par Tailscale.
    const distant = /\.ts\.net(:\d+)?$/i.test(String(req.headers.host || ''));
    if (method === 'GET' && pathname === '/api/t3/etat') return sendJson(res, 200, { ...await t3.etat(), distant });
    if (distant && !(method === 'GET' && pathname === '/api/t3/fils')) return sendError(res, 403, 'L’Atelier T3 ne marche que sur le PC où tourne NEXUS (ou par le Bureau à distance), pas par Tailscale.');
    if (method === 'GET' && pathname === '/api/t3/affiche') {
      return sendJson(res, 200, await t3.projetAffiche({ fil: urlObj.searchParams.get('fil') || '', projetT3: urlObj.searchParams.get('projetT3') || '' }, await getProjects()));
    }
    if (method === 'POST' && pathname === '/api/t3/relancer') {
      const b = await readBodyJson(req);
      // Relancer ferme T3 : les IA qui y travaillent seraient coupées. La page demande alors un second clic.
      if (t3GardienEtat().etat === 'pret' && b.force !== true) {
        const inventory = await t3.tousLesFils(await getProjects(), { force: true }).catch(() => null);
        const reason = !inventory?.disponible || inventory.incomplet || inventory.partiel || inventory.perime
          ? 'L’inventaire T3 est incomplet. Des fils peuvent encore travailler.'
          : inventory.enCours || inventory.enAttente
            ? [inventory.enCours ? inventory.enCours + ' en cours' : '', inventory.enAttente ? inventory.enAttente + ' en attente' : ''].filter(Boolean).join(' et ') + ' dans T3.'
            : '';
        if (reason) return sendJson(res, 409, { error: reason + ' Une relance risque d’interrompre leur travail.', code: 't3-occupe' });
      }
      const garde = await relancerT3({ force: b.force === true });
      t3.invalidateT3Cache();
      return sendJson(res, 200, garde);
    }
    if (method === 'POST' && pathname === '/api/t3/connexion') return sendJson(res, 200, await t3.connexion());
    if (method === 'GET' && pathname === '/api/t3/fils') {
      const pid = urlObj.searchParams.get('projet');
      if (pid) return sendJson(res, 200, await t3.fils(await projet(pid)));
      return sendJson(res, 200, await t3.tousLesFils(await getProjects(), { force: urlObj.searchParams.get('force') === '1' }));
    }
    if (method === 'GET' && pathname === '/api/t3/reponse') {
      const q = urlObj.searchParams;
      const projetNexus = await projet(q.get('projet'));
      const r = await t3.lireReponseT3(projetNexus, q.get('fil'), {
        runId: q.get('tour') || '', environmentId: q.get('environnement') || '',
      });
      return sendJson(res, 200, { ...r, projetT3: r.projectId, projectId: projetNexus.id });
    }
    if (method === 'GET' && pathname === '/api/t3/fil') return sendJson(res, 200, await t3.lire(urlObj.searchParams.get('id')));
    if (method === 'POST' && pathname === '/api/t3/projet') {
      const b = await readBodyJson(req);
      return sendJson(res, 200, await t3.ouvrirProjet(await projet(b.projet)));
    }
    if (method === 'POST' && pathname === '/api/t3/discuter') {
      const b = await readBodyJson(req);
      const cible = await projet(b.projet);
      return sendJson(res, 200, await t3.discuter(cible, {
        verifierProjet: async () => {
          const courant = (await getProjects()).find(p => p.id === cible.id);
          return !!courant && courant.editPolicy !== 'none' && (courant.nodeId || 'local') === 'local'
            && courant.path === cible.path && JSON.stringify(courant.privacyCheck) === JSON.stringify(cible.privacyCheck);
        },
        texte: String(b.texte || ''),
        provider: b.provider,
        modele: b.modele,
        effort: b.effort,
        avecContexte: b.avecContexte !== false,
      }));
    }
  }

  if (method === 'GET' && pathname === '/api/state') {
    const [env, missions, nodes, projects, ideas, settings, skills, runs] = await Promise.all([
      essai?.env || detectEnvironment({ force: urlObj.searchParams.get('force') === '1' }),
      getMissions(),
      getNodes(),
      getProjects(),
      getIdeas(),
      getSettings(),
      essai ? [] : listInstalledSkills(),
      getRuns(),
    ]);
    // Une seule IA suffit : celle qui n'est pas installée n'est pas proposée sur ce PC.
    const installed = ['agy', 'claude'].filter((a) => env.tools?.[a]?.available);
    const only = installed.length === 1 ? installed[0] : '';
    return sendJson(res, 200, {
      env,
      missions,
      nodes: only ? nodes.map((n) => (n.id === 'local' ? { ...n, agents: (n.agents || []).filter((a) => a === only || !['agy', 'claude'].includes(a)) } : n)) : nodes,
      projects,
      ideas,
      modelesLocaux: knownLocalModels(),
      settings: only ? { ...settings, defaultAgent: only } : settings,
      skills,
      // Version 1.7.0 (fiche D2b) : liste légère, sans les questions ni les réponses ; le détail d'une
      // demande se lit par GET /api/runs/:id. GET /api/runs reste complet pour les outils.
      runs: runs.slice(0, 40).map(lightRun),
      runsMore: await runsBeyondRecent(runs),
    });
  }

  // 2. Missions CRUD
  if (method === 'POST' && pathname === '/api/missions') {
    const body = await readBodyJson(req);
    if (!body.title || !body.promptTemplate) {
      return sendError(res, 400, 'Titre et modèle de prompt requis.');
    }
    const missions = await getMissions();
    const created = {
      id: makeEntityId('m', body.title),
      title: String(body.title).trim(),
      category: String(body.category || 'Personnalisée').trim(),
      icon: String(body.icon || 'zap'),
      accent: String(body.accent || 'cyan'),
      recommendedAgent: body.recommendedAgent === 'claude' ? 'claude' : 'agy',
      recommendedMode: body.recommendedMode || 'plan',
      recommendedEffort: body.recommendedEffort || 'medium',
      ...(Number(body.recommendedTimeoutSec) > 0 ? { recommendedTimeoutSec: clampTimeout(body.recommendedTimeoutSec, 180) } : {}),
      description: String(body.description || 'Mission personnalisée').trim(),
      variables: Array.isArray(body.variables) ? body.variables : [],
      promptTemplate: String(body.promptTemplate),
    };
    missions.unshift(created);
    await saveMissions(missions);
    return sendJson(res, 201, created);
  }

  const missionMatch = pathname.match(/^\/api\/missions\/([^/]+)$/);
  if (missionMatch) {
    const id = assertSafeId(missionMatch[1]);
    const missions = await getMissions();
    const idx = missions.findIndex((m) => m.id === id);
    if (idx < 0) return sendError(res, 404, 'Mission introuvable.');

    if (method === 'PUT') {
      const body = await readBodyJson(req);
      const m = { ...missions[idx] };
      const text = (v, max) => String(v ?? '').trim().slice(0, max);
      if (body.title !== undefined) {
        if (!text(body.title, 160)) return sendError(res, 400, 'Titre requis.');
        m.title = text(body.title, 160);
      }
      if (body.promptTemplate !== undefined) {
        if (typeof body.promptTemplate !== 'string' || !body.promptTemplate.trim()) return sendError(res, 400, 'Modèle de prompt requis.');
        if (body.promptTemplate.length > 60000) return sendError(res, 400, 'Modèle de prompt trop long (60 000 caractères au plus).');
        m.promptTemplate = body.promptTemplate;
      }
      for (const [key, max] of [['category', 80], ['icon', 40], ['accent', 40], ['description', 600]]) {
        if (body[key] !== undefined) m[key] = text(body[key], max);
      }
      if (body.recommendedAgent !== undefined) {
        if (!['agy', 'claude'].includes(body.recommendedAgent)) return sendError(res, 400, 'IA invalide : agy ou claude.');
        m.recommendedAgent = body.recommendedAgent;
      }
      if (body.recommendedMode !== undefined) {
        if (!['plan', 'accept-edits', 'auto'].includes(body.recommendedMode)) return sendError(res, 400, 'Mode invalide : plan, accept-edits ou auto.');
        m.recommendedMode = body.recommendedMode;
      }
      if (body.recommendedEffort !== undefined) {
        if (!EFFORT_ORDER.includes(body.recommendedEffort)) return sendError(res, 400, `Effort invalide : ${EFFORT_ORDER.join(', ')}.`);
        m.recommendedEffort = body.recommendedEffort;
      }
      if (body.recommendedTimeoutSec !== undefined) {
        if (Number(body.recommendedTimeoutSec) > 0) m.recommendedTimeoutSec = clampTimeout(body.recommendedTimeoutSec, 180);
        else delete m.recommendedTimeoutSec;
      }
      if (body.recommendedDirectAnswer !== undefined) m.recommendedDirectAnswer = body.recommendedDirectAnswer !== false;
      if (body.defaultProjectId !== undefined) {
        const pid = text(body.defaultProjectId, 80);
        if (pid && !(await getProjects()).some((x) => x.id === pid)) return sendError(res, 400, 'Projet introuvable.');
        if (pid) m.defaultProjectId = pid; else delete m.defaultProjectId;
      }
      if (body.recommendedNodeId !== undefined) {
        const nid = text(body.recommendedNodeId, 80);
        if (nid && !(await getNodes()).some((x) => x.id === nid)) return sendError(res, 400, 'Machine introuvable.');
        if (nid) m.recommendedNodeId = nid; else delete m.recommendedNodeId;
      }
      if (body.variables !== undefined) {
        if (!Array.isArray(body.variables) || body.variables.length > 30 || body.variables.some((v) => !v || typeof v !== 'object' || Array.isArray(v) || !text(v.key, 60))) {
          return sendError(res, 400, 'Variables invalides : une liste de 30 éléments au plus, chacun avec une clé.');
        }
        m.variables = body.variables.map((v) => ({ key: text(v.key, 60), label: text(v.label, 120), placeholder: text(v.placeholder, 300), defaultValue: String(v.defaultValue ?? '').slice(0, 4000) }));
      }
      missions[idx] = m;
      await saveMissions(missions);
      return sendJson(res, 200, missions[idx]);
    }
    if (method === 'DELETE') {
      missions.splice(idx, 1);
      await saveMissions(missions);
      return sendJson(res, 200, { deleted: true });
    }
  }

  // 3. Flotte, Tailscale & Nœuds SSH
  if (method === 'GET' && pathname === '/api/tailscale/peers') {
    const nodes = await getNodes();
    const tailscale = await discoverTailscalePeers(nodes);
    return sendJson(res, 200, tailscale);
  }

  if (method === 'POST' && pathname === '/api/nodes') {
    const body = await readBodyJson(req);
    if (!body.name) return sendError(res, 400, 'Nom du nœud requis.');
    const sshAlias = validateSshAlias(body.sshAlias);
    const nodes = await getNodes();
    const created = {
      id: makeEntityId('node', body.name),
      name: String(body.name).trim(),
      type: 'ssh',
      sshAlias,
      remoteOs: body.remoteOs === 'linux' ? 'linux' : 'windows',
      defaultCwd: String(body.defaultCwd || '').trim(),
      agents: Array.isArray(body.agents) && body.agents.length > 0 ? body.agents : ['agy', 'claude'],
      notes: String(body.notes || '').trim(),
      lastCheck: null,
    };
    nodes.push(created);
    await saveNodes(nodes);
    return sendJson(res, 201, created);
  }

  const nodeTestMatch = pathname.match(/^\/api\/nodes\/([^/]+)\/test$/);
  if (method === 'POST' && nodeTestMatch) {
    const id = assertSafeId(nodeTestMatch[1]);
    const nodes = await getNodes();
    const idx = nodes.findIndex((n) => n.id === id);
    if (idx < 0) return sendError(res, 404, 'Nœud introuvable.');
    const result = await testSshNode(nodes[idx], essai?.env);
    if (nodes[idx].type !== 'ssh') return sendJson(res, 200, { node: { ...nodes[idx], lastCheck: result }, test: result });
    nodes[idx].lastCheck = result;
    await saveNodes(nodes);
    return sendJson(res, 200, { node: nodes[idx], test: result });
  }

  const nodeMatch = pathname.match(/^\/api\/nodes\/([^/]+)$/);
  if (nodeMatch) {
    const id = assertSafeId(nodeMatch[1]);
    const nodes = await getNodes();
    const idx = nodes.findIndex((n) => n.id === id);
    if (idx < 0) return sendError(res, 404, 'Nœud introuvable.');

    if (method === 'PUT') {
      const body = await readBodyJson(req);
      const n = { ...nodes[idx] };
      if (body.name !== undefined) {
        if (!String(body.name).trim()) return sendError(res, 400, 'Nom du nœud requis.');
        n.name = String(body.name).trim().slice(0, 120);
      }
      if (n.type === 'ssh' && body.sshAlias !== undefined) n.sshAlias = validateSshAlias(body.sshAlias);
      if (body.remoteOs !== undefined) {
        if (!['windows', 'linux'].includes(body.remoteOs)) return sendError(res, 400, 'Système invalide : windows ou linux.');
        n.remoteOs = body.remoteOs;
      }
      if (body.defaultCwd !== undefined) n.defaultCwd = String(body.defaultCwd).trim().slice(0, 400);
      if (body.notes !== undefined) n.notes = String(body.notes).trim().slice(0, 2000);
      if (body.agents !== undefined) {
        if (!Array.isArray(body.agents) || !body.agents.length || body.agents.some((a) => !['agy', 'claude'].includes(a))) {
          return sendError(res, 400, 'IA de la machine invalides : une liste non vide parmi agy et claude.');
        }
        n.agents = [...new Set(body.agents)];
      }
      nodes[idx] = n;
      await saveNodes(nodes);
      return sendJson(res, 200, nodes[idx]);
    }
    if (method === 'DELETE') {
      if (id === 'local') return sendError(res, 400, 'Le nœud local ne peut pas être supprimé.');
      nodes.splice(idx, 1);
      await saveNodes(nodes);
      return sendJson(res, 200, { deleted: true });
    }
  }

  // 4. Projets, Scanner & Snapshots
  if (method === 'POST' && pathname === '/api/mac/choisir-dossier') {
    // Réserver la fenêtre au navigateur de ce Mac, même si Tailscale est configuré.
    const host = String(req.headers.host || '');
    const local = /^(127\.0\.0\.1|localhost):\d+$/.test(host) && req.headers.origin === 'http://' + host;
    return sendJson(res, 200, await chooseMacFolder({ local }));
  }
  if (method === 'POST' && pathname === '/api/projects') {
    const body = await readBodyJson(req);
    if (!body.name || !body.path) return sendError(res, 400, 'Nom et chemin du dossier requis.');
    const location = await validateProjectLocation(body.nodeId, body.path);

    return notes.withProjectChange(async () => {
      const projects = await getStoredProjects();
      const created = {
        id: makeEntityId('proj', body.name),
        name: String(body.name).trim(),
        path: location.path,
        nodeId: location.nodeId,
        description: String(body.description || '').trim(),
        tag: String(body.tag || 'Projet').trim(),
        editPolicy: body.editPolicy === 'none' ? 'none' : 'full',
      };
      projects.push(created);
      await saveProjects(projects);
      return sendJson(res, 201, created);
    });
  }

  const projScanMatch = pathname.match(/^\/api\/projects\/([^/]+)\/scan$/);
  if (method === 'GET' && projScanMatch) {
    const id = assertSafeId(projScanMatch[1]);
    const projects = await getProjects();
    const proj = projects.find((p) => p.id === id);
    if (!proj) return sendError(res, 404, 'Projet introuvable.');
    assertLocalProject(proj);
    const scan = await scanProject(proj);
    return sendJson(res, 200, scan);
  }

  const projSnapsMatch = pathname.match(/^\/api\/projects\/([^/]+)\/snapshots$/);
  if (projSnapsMatch) {
    const id = assertSafeId(projSnapsMatch[1]);
    const projects = await getProjects();
    const proj = projects.find((p) => p.id === id);
    if (!proj) return sendError(res, 404, 'Projet introuvable.');
    assertLocalProject(proj);
    if (method === 'GET') {
      const snaps = await listSnapshots(id);
      return sendJson(res, 200, snaps);
    }
    if (method === 'POST') {
      const body = await readBodyJson(req);
      const snap = await createSnapshot(proj, body.label || 'Sauvegarde manuelle');
      return sendJson(res, 201, snap);
    }
  }

  const projSnapPreviewMatch = pathname.match(/^\/api\/projects\/([^/]+)\/snapshots\/([^/]+)\/preview$/);
  if (method === 'GET' && projSnapPreviewMatch) {
    const id = assertSafeId(projSnapPreviewMatch[1]);
    const snapId = assertSafeId(projSnapPreviewMatch[2]);
    const projects = await getProjects();
    const proj = projects.find((p) => p.id === id);
    if (!proj) return sendError(res, 404, 'Projet introuvable.');
    assertLocalProject(proj);
    const preview = await previewRestore(proj, snapId);
    return sendJson(res, 200, preview);
  }

  const projSnapRestoreMatch = pathname.match(/^\/api\/projects\/([^/]+)\/snapshots\/([^/]+)\/restore$/);
  if (method === 'POST' && projSnapRestoreMatch) {
    const id = assertSafeId(projSnapRestoreMatch[1]);
    const snapId = assertSafeId(projSnapRestoreMatch[2]);
    const projects = await getProjects();
    const proj = projects.find((p) => p.id === id);
    if (!proj) return sendError(res, 404, 'Projet introuvable.');
    assertLocalProject(proj);
    const result = await executeRestore(proj, snapId);
    return sendJson(res, 200, result);
  }

  // Contexte, état et journal d'un projet (audit, fiches A1 et A2)
  // Réponses gardées d'un projet (vague 5, A5) : rangées dans les données de NEXUS.
  // Version 1.10.0 (fiche B2) : tableau des pistes d'un projet de ce PC, lu dans son leads.json sans rien y changer.
  const projPistesMatch = pathname.match(/^\/api\/projects\/([^/]+)\/pistes$/);
  if (method === 'GET' && projPistesMatch) {
    const project = (await getProjects()).find((x) => x.id === assertSafeId(projPistesMatch[1]));
    if (!project) return sendError(res, 404, 'Projet introuvable.');
    const node = project.nodeId ? (await getNodes()).find((n) => n.id === project.nodeId) : null;
    if (node?.type === 'ssh') return sendJson(res, 200, { available: false, reason: 'Projet d’un autre PC : pas de tableau.' });
    return sendJson(res, 200, await projectPistes(project));
  }

  const projAnsMatch = pathname.match(/^\/api\/projects\/([^/]+)\/reponses(?:\/([^/]+))?$/);
  if (projAnsMatch) {
    const id = assertSafeId(projAnsMatch[1]);
    if (!(await getProjects()).some((x) => x.id === id)) return sendError(res, 404, 'Projet introuvable.');
    let name = '';
    try { name = projAnsMatch[2] ? decodeURIComponent(projAnsMatch[2]) : ''; } catch { return sendError(res, 400, 'Nom de réponse invalide.'); }
    if (method === 'GET' && !name) return sendJson(res, 200, await listProjectAnswers(id));
    if (method === 'POST' && name === 'ouvrir') {
      return sendJson(res, 200, await openProjectAnswers(id, { local: !/\.ts\.net(:\d+)?$/i.test(String(req.headers.host || '')) }));
    }
    if (method === 'GET' && name) return sendJson(res, 200, await readProjectAnswer(id, name));
  }

  // Actions du projet (version 1.8.0, fiche B1) : commandes écrites à l'avance dans data/projets/<id>/actions.json.
  // Aucune route n'écrit ce fichier ; rien du corps de la requête n'atteint la commande.
  const projActMatch = pathname.match(/^\/api\/projects\/([^/]+)\/actions(?:\/([^/]+)\/(lancer|resultat|arreter))?$/);
  if (projActMatch) {
    const id = assertSafeId(projActMatch[1]);
    const proj = (await getProjects()).find((x) => x.id === id);
    if (!proj) return sendError(res, 404, 'Projet introuvable.');
    const [, , actionId, what] = projActMatch;
    if (method === 'GET' && !actionId) return sendJson(res, 200, await listActions(proj));
    if (method === 'POST' && what === 'lancer') {
      const body = await readBodyJson(req);
      const remote = /\.ts\.net(:\d+)?$/i.test(String(req.headers.host || ''));
      return sendJson(res, 202, await launchAction(proj, assertSafeId(actionId), { confirme: body.confirme === true, remote }));
    }
    if (method === 'GET' && what === 'resultat') return sendJson(res, 200, await actionResult(proj, assertSafeId(actionId)));
    if (method === 'POST' && what === 'arreter') {
      await readBodyJson(req);
      return sendJson(res, 200, stopAction(proj, assertSafeId(actionId)));
    }
  }

  const projCtxMatch = pathname.match(/^\/api\/projects\/([^/]+)\/(context|state|etats|journal|controle|documents|fichiers|fichier)$/);
  if (projCtxMatch) {
    const id = assertSafeId(projCtxMatch[1]);
    const proj = (await getProjects()).find((x) => x.id === id);
    if (!proj) return sendError(res, 404, 'Projet introuvable.');
    const what = projCtxMatch[2];
    if (method === 'GET' && what === 'context') {
      // Ce que l'IA recevra, à la lettre (l'objectif est remplacé par la première ligne de la demande).
      const ctx = await buildProjectContext(proj, { objective: '(la première ligne de ta demande)' });
      return sendJson(res, 200, {
        context: proj.context || null,
        files: ctx.files,
        alwaysBytes: ctx.alwaysBytes,
        warnings: ctx.warnings,
        preview: ctx.header,
        etatVide: ctx.etatVide,
        etatUpdatedAt: ctx.etatUpdatedAt,
        journalTotal: ctx.journalTotal,
        answersCount: ctx.answersCount,
        limits: ctx.limits,
        tools: buildProjectToolsBlock(id, { port: getConfiguredPort() }),
      });
    }
    if (method === 'GET' && what === 'state') {
      const rawLimit = urlObj.searchParams.get('limit');
      const journalQuery = urlObj.searchParams.get('q') || '';
      let journalLimit = 20;
      if (rawLimit === 'all') journalLimit = 'all';
      else if (rawLimit !== null && rawLimit !== '') {
        const parsed = Number(rawLimit);
        if (Number.isFinite(parsed) && parsed >= 0) journalLimit = Math.min(500, Math.floor(parsed));
      }
      return sendJson(res, 200, await readProjectState(id, { journalLimit, journalQuery }));
    }
    if (method === 'PUT' && what === 'state') {
      const body = await readBodyJson(req);
      await assertPrivacy(proj, body.etat, { force: body.force === true });
      return sendJson(res, 200, await writeProjectState(id, body.etat, { base: body.base === undefined ? undefined : String(body.base) }));
    }
    if (method === 'GET' && what === 'etats') return sendJson(res, 200, { versions: await listStateVersions(id) });
    if (method === 'POST' && what === 'journal') {
      const body = await readBodyJson(req);
      await assertPrivacy(proj, body.text, { force: body.force === true });
      const threadId = body.threadId ? assertSafeId(String(body.threadId)) : '';
      const thread = threadId ? await getThread(threadId) : null;
      const state = await appendProjectJournal(id, { text: body.text, author: body.author, threadId, threadTitle: thread?.title || '' });
      if (threadId) await markThreadLogged(threadId);
      return sendJson(res, 201, state);
    }
    // Contrôle de confidentialité déclaré par le projet (ex. personnes vivantes) : prévient, ne bloque pas.
    if (method === 'POST' && what === 'controle') {
      const body = await readBodyJson(req);
      return sendJson(res, 200, { controle: await runPrivacyCheck(proj, String(body.text || '').slice(0, 20000)) });
    }
    // Explorateur maison des documents du projet (lecture seule, fichiers sensibles et images privées exclus).
    if (method === 'GET' && what === 'documents') {
      return sendJson(res, 200, await listProjectDocuments(proj));
    }
    if (method === 'GET' && what === 'fichiers') {
      assertLocalProject(proj);
      const s = await getSettings().catch(() => ({}));
      const forbiddenDirs = s?.images?.outDir ? [s.images.outDir] : [];
      const relDir = urlObj.searchParams.get('dossier') || '';
      return sendJson(res, 200, await listProjectDir(proj, relDir, { forbiddenDirs }));
    }
    if (method === 'GET' && what === 'fichier') {
      assertLocalProject(proj);
      const s = await getSettings().catch(() => ({}));
      const forbiddenDirs = s?.images?.outDir ? [s.images.outDir] : [];
      const relPath = urlObj.searchParams.get('chemin') || '';
      const doc = await readProjectDoc(proj, relPath, { forbiddenDirs });
      if (urlObj.searchParams.get('telecharger') === '1') {
        res.writeHead(200, {
          'Content-Type': doc.mime || 'application/octet-stream',
          'Content-Disposition': `attachment; filename="${sanitizeSlug(path.basename(doc.nom, doc.ext))}${doc.ext}"`,
          'Cache-Control': 'no-store',
        });
        res.end(doc.buffer);
        return;
      }
      if (urlObj.searchParams.get('brut') === '1') {
        if (doc.format === 'html') {
          const html = renderHtmlForIframe(doc.contenu || '', { theme: urlObj.searchParams.get('theme') || 'sombre' });
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'Content-Security-Policy': SANDBOX_HTML_CSP,
          });
          res.end(html);
          return;
        }
        res.writeHead(200, {
          'Content-Type': doc.mime || 'application/octet-stream',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:;",
        });
        res.end(doc.buffer);
        return;
      }
      return sendJson(res, 200, {
        nom: doc.nom,
        chemin: doc.chemin,
        ext: doc.ext,
        format: doc.format,
        mime: doc.mime,
        binary: doc.binary,
        taille: doc.taille,
        modifieLe: doc.modifieLe,
        contenu: doc.contenu,
      });
    }
  }

  const savedLivrable = pathname.match(/^\/api\/projects\/([^/]+)\/documents\/([^/]+)\/livrable$/);
  if (method === 'POST' && savedLivrable) {
    const id = assertSafeId(savedLivrable[1]);
    const project = (await getProjects()).find(p => p.id === id);
    if (!project) return sendError(res, 404, 'Projet introuvable.');
    return sendJson(res, 200, await openSavedLivrable(project, decodeURIComponent(savedLivrable[2])));
  }

  const projSavedDocMatch = pathname.match(/^\/api\/projects\/([^/]+)\/documents\/([^/]+)$/);
  if (method === 'GET' && projSavedDocMatch) {
    const id = assertSafeId(projSavedDocMatch[1]);
    const proj = (await getProjects()).find((p) => p.id === id);
    if (!proj) return sendError(res, 404, 'Projet introuvable.');
    const doc = await readProjectSavedDoc(proj, decodeURIComponent(projSavedDocMatch[2]));
    if (urlObj.searchParams.get('telecharger') === '1') {
      res.writeHead(200, {
        'Content-Type': doc.mime || 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${sanitizeSlug(path.basename(doc.nom, doc.ext))}${doc.ext}"`,
        'Cache-Control': 'no-store',
      });
      res.end(doc.buffer);
      return;
    }
    if (urlObj.searchParams.get('brut') === '1') {
      if (doc.format === 'html') {
        const html = renderHtmlForIframe(doc.contenu || '', { theme: urlObj.searchParams.get('theme') || 'sombre' });
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': SANDBOX_HTML_CSP,
        });
        res.end(html);
        return;
      }
      res.writeHead(200, {
        'Content-Type': doc.mime || 'application/octet-stream',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:;",
      });
      res.end(doc.buffer);
      return;
    }
    return sendJson(res, 200, {
      nom: doc.nom,
      ext: doc.ext,
      format: doc.format,
      mime: doc.mime,
      binary: doc.binary,
      taille: doc.taille,
      modifieLe: doc.modifieLe,
      contenu: doc.contenu,
    });
  }

  const projFileApercuMatch = pathname.match(/^\/api\/projects\/([^/]+)\/fichier\/apercu$/);
  if (method === 'POST' && projFileApercuMatch) {
    const id = assertSafeId(projFileApercuMatch[1]);
    const proj = (await getProjects()).find((p) => p.id === id);
    if (!proj) return sendError(res, 404, 'Projet introuvable.');
    assertLocalProject(proj);
    const body = await readBodyJson(req);
    const s = await getSettings().catch(() => ({}));
    const forbiddenDirs = s?.images?.outDir ? [s.images.outDir] : [];
    const created = await createApercuFromProjectFile(proj, body.chemin, {
      parentId: body.parentId || '',
      reporterNotes: body.reporterNotes !== false,
      titre: body.titre || '',
      auteur: 'Toi',
      forbiddenDirs,
    });
    return sendJson(res, 201, created);
  }

  const projMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
  if (method === 'PUT' && projMatch) {
    // Modification : nom, description, étiquette, machine + chemin (revérifiés ensemble).
    const id = assertSafeId(projMatch[1]);
    const body = await readBodyJson(req);
    return notes.withProjectChange(async (detach) => {
      const projects = await getStoredProjects();
      const idx = projects.findIndex((p) => p.id === id);
      if (idx < 0) return sendError(res, 404, 'Projet introuvable.');
      const current = projects[idx];
      const next = { ...current };
      if (body.name !== undefined) {
        if (!String(body.name).trim()) return sendError(res, 400, 'Nom requis.');
        next.name = String(body.name).trim();
      }
      if (body.description !== undefined) next.description = String(body.description).trim();
      if (body.tag !== undefined) next.tag = String(body.tag).trim() || 'Projet';
      if (body.editPolicy !== undefined) next.editPolicy = body.editPolicy === 'none' ? 'none' : 'full';
      if (body.nodeId !== undefined || body.path !== undefined) {
        const location = await validateProjectLocation(body.nodeId ?? current.nodeId, body.path ?? current.path);
        next.nodeId = location.nodeId;
        next.path = location.path;
      }
      if (body.context !== undefined) {
        const clean = validateProjectContext(body.context, next);
        if (clean) next.context = clean;
        else if (id === 'nexus-ia') next.context = null;
        else delete next.context;
      }
      if (body.privacyCheck !== undefined) {
        const clean = validatePrivacyCheck(body.privacyCheck, next);
        if (clean) next.privacyCheck = clean;
        else delete next.privacyCheck;
      }
      // Demandes prêtes du projet (vague 5, B3).
      if (body.templates !== undefined) {
        const clean = validateProjectTemplates(body.templates);
        if (clean) next.templates = clean;
        else delete next.templates;
      }
      if (current.path !== next.path || (current.nodeId || 'local') !== (next.nodeId || 'local') ||
          (!current.privacyCheck && next.privacyCheck)) await detach(id);
      projects[idx] = next;
      await saveProjects(projects);
      return sendJson(res, 200, withProjectDefaults(next));
    });
  }
  if (method === 'DELETE' && projMatch) {
    const id = assertSafeId(projMatch[1]);
    return notes.withProjectChange(async (detach) => {
      const projects = await getStoredProjects();
      const next = projects.filter((p) => p.id !== id);
      if (next.length === projects.length) return sendError(res, 404, 'Projet introuvable.');
      await detach(id);
      await saveProjects(next);
      return sendJson(res, 200, { deleted: true });
    });
  }

  // 5. Coffre à Idées & Réglages
  if (method === 'POST' && pathname === '/api/ideas') {
    const body = await readBodyJson(req);
    if (!body.title || !body.pitch) return sendError(res, 400, 'Titre et pitch requis.');
    const ideas = await getIdeas();
    const created = {
      id: makeEntityId('idea', body.title),
      title: String(body.title).trim(),
      badge: String(body.badge || 'Idée en réserve').trim(),
      pitch: String(body.pitch).trim(),
      stack: String(body.stack || '').trim(),
      brief: String(body.brief || body.pitch).trim(),
      createdAt: new Date().toISOString(),
    };
    ideas.unshift(created);
    await saveIdeas(ideas);
    return sendJson(res, 201, created);
  }

  const ideaMatch = pathname.match(/^\/api\/ideas\/([^/]+)$/);
  if (method === 'DELETE' && ideaMatch) {
    const id = assertSafeId(ideaMatch[1]);
    const ideas = await getIdeas();
    const next = ideas.filter((i) => i.id !== id);
    if (next.length === ideas.length) return sendError(res, 404, 'Idée introuvable.');
    await saveIdeas(next);
    return sendJson(res, 200, { deleted: true });
  }

  if (method === 'PUT' && pathname === '/api/settings') {
    const body = await readBodyJson(req);
    if (body.defaultClaudeModel !== undefined && !findModel('claude', body.defaultClaudeModel)) {
      return sendError(res, 400, 'Modèle Claude invalide.');
    }
    if (body.defaultAgyModel !== undefined && !findModel('agy', body.defaultAgyModel)) {
      return sendError(res, 400, 'Modèle Gemini invalide.');
    }
    if (body.defaultEffort !== undefined && !EFFORT_ORDER.includes(body.defaultEffort)) {
      return sendError(res, 400, 'Effort invalide.');
    }
    // Générateur d'images local : chemins vérifiés (python.exe + script .py).
    if (body.images !== undefined) {
      const clean = validateImageSettings(body.images);
      if (clean) body.images = clean;
      else delete body.images;
    }
    // Réglages de T3 : ils désignent un programme à lancer, donc jamais par l'API (voir t3-config.mjs).
    delete body.t3;
    // File d'attente : nombre de demandes à la fois (bornées ; « long » ne dépasse pas le total).
    if (body.queue !== undefined) body.queue = cleanQueueSettings(body.queue);
    const updated = await saveSettings(body);
    if (body.queue !== undefined) applyQueueSettings(updated.queue);
    return sendJson(res, 200, updated);
  }

  // 5 bis. Images créées sur ce PC par le générateur local (audit, fiche B4a)
  if (pathname === '/api/images') {
    if (method === 'GET') return sendJson(res, 200, await imagesState({ limit: urlObj.searchParams.get('limit'), offset: urlObj.searchParams.get('offset'), filtre: urlObj.searchParams.get('filtre') || '', q: urlObj.searchParams.get('q') || '' }));
    if (method === 'POST') return sendJson(res, 202, { job: await startImageJob(await readBodyJson(req)) });
  }
  if (method === 'GET' && pathname === '/api/images/carte') {
    return sendJson(res, 200, await gpuStatus({ force: urlObj.searchParams.get('force') === '1' }));
  }
  if (method === 'POST' && pathname === '/api/images/annuler') {
    await readBodyJson(req);
    return sendJson(res, 200, cancelImageJob());
  }
  if (method === 'POST' && pathname === '/api/images/dossier') {
    await readBodyJson(req);
    // Explorateur de ce PC seulement : jamais pour une visite par Tailscale (téléphone, portable).
    return sendJson(res, 200, await openImagesFolder({ local: !/\.ts\.net(:\d+)?$/i.test(String(req.headers.host || '')) }));
  }
  // IA locale (Ollama, ce PC) pour réécrire une description : rien ne sort de la machine, rien dans l'historique.
  if (method === 'GET' && pathname === '/api/images/ia-locale') {
    return sendJson(res, 200, { ...(await localModels()), ...(await ollamaLaunchInfo()) });
  }
  // « Lancer Ollama » / « Arrêter Ollama » (version 1.8.0, fiche E1) : ce PC seulement ; NEXUS n'arrête que celui qu'il a lancé.
  if (method === 'POST' && (pathname === '/api/images/ia-locale/lancer' || pathname === '/api/images/ia-locale/arreter')) {
    await readBodyJson(req);
    const remote = /\.ts\.net(:\d+)?$/i.test(String(req.headers.host || ''));
    if (pathname.endsWith('/lancer')) return sendJson(res, 200, { ...(await startOllama({ remote })), ...(await ollamaLaunchInfo()) });
    return sendJson(res, 200, stopOllama({ remote }));
  }
  // Version 1.14.0 : import d'une image (le fichier tel quel dans le corps de la requête).
  if (method === 'POST' && pathname === '/api/images/importer') {
    const buffer = await readBodyRaw(req, MAX_IMPORT_BYTES);
    return sendJson(res, 201, await importImage(buffer, { note: String(urlObj.searchParams.get('note') || '') }));
  }
  // Version 1.14.0 : entraîner une LoRA, supprimer une LoRA faite par NEXUS.
  // Version 1.15.0 : agrandir plusieurs images (les préférées) en un seul travail.
  if (method === 'POST' && pathname === '/api/images/garder-pret') return sendJson(res, 200, { pret: await setWarm(await readBodyJson(req)) });
  if (method === 'POST' && pathname === '/api/images/agrandir-lot') return sendJson(res, 202, { job: await startUpscaleBatch(await readBodyJson(req)) });
  if (method === 'POST' && pathname === '/api/images/entrainer') return sendJson(res, 202, { job: await startTraining(await readBodyJson(req)) });
  const loraMatch = pathname.match(/^\/api\/images\/loras\/([^/]+)$/);
  if (loraMatch && method === 'DELETE') return sendJson(res, 200, await deleteLora(decodeURIComponent(loraMatch[1])));
  if (method === 'POST' && pathname === '/api/images/reformuler') {
    const body = await readBodyJson(req);
    // 1.17.1 (audit Gemini B4) : la réécriture charge l'IA locale (~8 Go sur la carte) : elle compte comme une réponse
    // de l'IA locale (une image ne peut pas partir pendant ce temps), et attend qu'aucun travail de fond n'occupe la carte.
    const busy = imageJobRunning() || localTextRunning() || Boolean(fondCarteRunning());
    if (!busy) markLocalText(+1);
    try {
      return sendJson(res, 200, await rewriteImagePrompt({ text: body.text, busy }));
    } finally {
      // keep_alive 0 : Ollama rend la carte un peu après sa réponse.
      if (!busy) setTimeout(() => markLocalText(-1), 1500);
    }
  }
  const imageMatch = pathname.match(/^\/api\/images\/([^/]+)(?:\/(fichier|copier|partager|retoucher|favori|masquer))?$/);
  if (imageMatch) {
    const id = assertSafeId(imageMatch[1]);
    if (method === 'GET' && imageMatch[2] === 'fichier') {
      const data = await fs.readFile(await imageFilePath(id));
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': data.length, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
      return res.end(data);
    }
    if (method === 'POST' && imageMatch[2] === 'copier') {
      const body = await readBodyJson(req);
      const project = (await getProjects()).find((x) => x.id === assertSafeId(String(body.projectId || '')));
      return sendJson(res, 200, await copyImageToProject(id, project));
    }
    if (method === 'DELETE' && !imageMatch[2]) return sendJson(res, 200, await deleteImage(id));
    // Version 1.10.2 : partager l'image avec les IA (dossier partagé) ou la rendre privée.
    // Version 1.12.0 : agrandir, agrandir et affiner, modifier (nouvelle image ; l'originale reste intacte).
    if (method === 'POST' && imageMatch[2] === 'retoucher') return sendJson(res, 202, { job: await startRetouche(id, await readBodyJson(req)) });
    if (method === 'POST' && imageMatch[2] === 'favori') return sendJson(res, 200, await setFavorite(id, (await readBodyJson(req)).favori === true));
    // Version 1.18.0 : masquer l'aperçu d'une image (pour présenter NEXUS sans la montrer).
    if (method === 'POST' && imageMatch[2] === 'masquer') return sendJson(res, 200, await setHidden(id, (await readBodyJson(req)).masquee === true));
    if (method === 'POST' && imageMatch[2] === 'partager') {
      const body = await readBodyJson(req);
      return sendJson(res, 200, await shareImage(id, body.partage === true));
    }
  }

  // 6. Runs, Exports & Streaming SSE
  if (method === 'GET' && pathname === '/api/history') {
    const params = urlObj.searchParams;
    const q = params.get('q') || '';
    if (q.length > 200) return sendError(res, 400, 'Recherche trop longue (200 caractères maximum).');
    const page = await runHistory({
      q, projectId: params.get('projectId') ? assertSafeId(params.get('projectId')) : '',
      after: params.get('after') ? assertSafeId(params.get('after')) : '',
      limit: params.get('limit'), projects: q ? await getProjects() : [],
      stopped: () => res.destroyed,
    });
    if (res.destroyed) return;
    return sendJson(res, 200, page);
  }

  if (method === 'GET' && pathname === '/api/runs') {
    const runs = await getRuns();
    return sendJson(res, 200, runs);
  }

  const runExportMatch = pathname.match(/^\/api\/runs\/([^/]+)\/export$/);
  if (method === 'POST' && runExportMatch) {
    const id = assertSafeId(runExportMatch[1]);
    const run = await getRunById(id);
    if (!run) return sendError(res, 404, 'Exécution introuvable.');
    const { exportsDir } = getDataPaths();
    await fs.mkdir(exportsDir, { recursive: true });
    const datePrefix = new Date().toISOString().slice(0, 10);
    const fileName = `${datePrefix}_${sanitizeSlug(run.title)}_${run.id.slice(-4)}.md`;
    const filePath = path.join(exportsDir, fileName);
    await fs.writeFile(filePath, formatRunMarkdown(run), 'utf8');
    return sendJson(res, 201, { fileName, filePath });
  }

  const runItemMatch = pathname.match(/^\/api\/runs\/([^/]+)$/);
  if (runItemMatch) {
    const id = assertSafeId(runItemMatch[1]);
    if (method === 'GET') {
      const run = await getRunById(id);
      if (!run) return sendError(res, 404, 'Exécution introuvable.');
      return sendJson(res, 200, run);
    }
    if (method === 'DELETE') {
      const runToDelete = (await getRuns()).find((r) => r.id === id);
      const removed = await deleteRunById(id);
      // Les fichiers joints d'un fil servent à tout le fil : supprimés avec le fil, pas avec une de ses demandes.
      // Index des conversations illisible : on ne supprime rien (referencedAttachmentIds lève une erreur).
      const cited = removed && runToDelete?.attachments?.id ? await referencedAttachmentIds().catch(() => null) : null;
      if (cited && !cited.has(runToDelete.attachments.id)) {
        await deleteAttachments(runToDelete.attachments.id);
      }
      if (!removed) return sendError(res, 404, 'Exécution introuvable.');
      return sendJson(res, 200, { deleted: true });
    }
  }

  // Autorisations à la demande (piste 1) : demandes de Claude, décisions prises dans la page.
  if (method === 'GET' && pathname === '/api/permissions') {
    return sendJson(res, 200, listPendingPermissions());
  }
  if (method === 'POST' && pathname === '/api/permissions/request') {
    const body = await readBodyJson(req);
    return sendJson(res, 201, createPermissionRequest(body.token, body.tool_name, body.input));
  }
  const permMatch = pathname.match(PERM_ROUTE_RE);
  if (method === 'POST' && permMatch) {
    const body = await readBodyJson(req);
    if (permMatch[2] === 'wait') return sendJson(res, 200, await waitPermissionDecision(permMatch[1], String(body.token || '')));
    return sendJson(res, 200, decidePermission(permMatch[1], body.allow === true, body.note));
  }

  // Accueil « Reprendre » (vague 3 de l'audit) : ce qui t'attend, ce qui tourne, où en sont les projets.
  if (method === 'GET' && pathname === '/api/home') {
    return sendJson(res, 200, await buildHome());
  }
  // Durées habituelles d'une réponse par IA et par effort, tirées de l'historique.
  if (method === 'GET' && pathname === '/api/stats/durees') {
    return sendJson(res, 200, await durationStats({ force: urlObj.searchParams.get('force') === '1' }));
  }
  // Contrôles avant envoi d'une nouvelle demande : rien n'est lancé, aucun quota consommé.
  if (method === 'POST' && pathname === '/api/demande/controle') {
    return sendJson(res, 200, await checkRequest(await readBodyJson(req, RUN_BODY_MAX_BYTES)));
  }

  // Fils (vague 5) : discussions suivies entre l'utilisateur et une ou deux IA.
  // Ctrl+K : fils T3, échanges IA, livrables et demandes ensemble. À distance, sans les fils T3 (l'Atelier n'y ouvre pas).
  if (method === 'GET' && pathname === '/api/recherche') {
    const projects = await getProjects();
    const distant = /\.ts\.net(:\d+)?$/i.test(String(req.headers.host || ''));
    const filsT3 = distant || essai ? null : async () => (await import('./t3.mjs')).tousLesFils(projects, { perimes: true });
    return sendJson(res, 200, await rechercher(urlObj.searchParams.get('q') || '', { projects, filsT3 }));
  }
  if (method === 'GET' && pathname === '/api/threads') {
    return sendJson(res, 200, await listThreads());
  }
  if (method === 'POST' && pathname === '/api/threads') {
    const body = await readBodyJson(req, RUN_BODY_MAX_BYTES);
    return sendJson(res, 202, await createThread(body));
  }
  if (method === 'GET' && pathname === '/api/gdrive') {
    return sendJson(res, 200, await driveStatus());
  }
  // Recherche dans les titres et le texte des conversations (vague 5, A5).
  if (method === 'GET' && pathname === '/api/threads/recherche') {
    return sendJson(res, 200, await searchThreads(urlObj.searchParams.get('q') || ''));
  }
  const threadActionMatch = pathname.match(/^\/api\/threads\/([^/]+)\/(turn|stop|drive-answer|consigner|participants|ignorer|archiver|garder)$/);
  if (method === 'POST' && threadActionMatch) {
    const id = assertSafeId(threadActionMatch[1]);
    const body = await readBodyJson(req);
    // « Ignorer » sur l'accueil : ne plus rappeler ce fil tant que rien n'y bouge (il reste dans « Conversations »).
    if (threadActionMatch[2] === 'ignorer') return sendJson(res, 200, await ignoreThread(id, body.ignorer !== false));
    // « Archiver » : hors de la liste ordinaire et de l'accueil ; rien n'est effacé.
    if (threadActionMatch[2] === 'archiver') return sendJson(res, 200, await archiveThread(id, body.archiver !== false));
    // « Garder dans le projet » : la réponse est rangée dans les données de NEXUS du projet.
    if (threadActionMatch[2] === 'garder') return sendJson(res, 201, await keepAnswer(id, body.messageId));
    // « Consigner » : une IA du fil propose un résumé ; rien n'est écrit dans le journal sans ta validation.
    if (threadActionMatch[2] === 'consigner') return sendJson(res, 202, await startLogDraft(id, { effort: body.effort, dryRun: body.dryRun === true }));
    // Deuxième IA ajoutée à une conversation qui n'en a qu'une (« Demander l'avis », « Faire relire »).
    if (threadActionMatch[2] === 'participants') {
      return sendJson(res, 202, await addParticipant(id, { participant: body.participant, kind: body.kind, text: body.text, launch: body.launch }));
    }
    if (threadActionMatch[2] === 'stop') return sendJson(res, 200, await stopThread(id));
    if (threadActionMatch[2] === 'drive-answer') return sendJson(res, 200, await submitDriveAnswer(id, body.text));
    // « Continuer la réponse » : l'IA dont la réponse a été coupée reprend où elle s'est arrêtée.
    if (body.continuePartial === true) return sendJson(res, 202, await continuePartialTurn(id, { timeoutSec: body.timeoutSec }));
    const result = await runTurn(id, {
      target: body.target,
      text: body.text,
      mode: body.mode,
      confirmEdit: body.confirmEdit === true,
      askPermissions: body.askPermissions === true,
      autoTurns: body.autoTurns,
      timeoutSec: body.timeoutSec,
      asPilot: body.asPilot === true,
      effort: body.effort,
    });
    return sendJson(res, 202, result);
  }
  // Version 1.10.0 (fiche D7) : la réflexion de Gemini pour une réponse (journal d'Antigravity sur ce PC, lecture seule).
  const reflexionMatch = pathname.match(/^\/api\/threads\/([^/]+)\/reflexion$/);
  if (method === 'GET' && reflexionMatch) {
    const t = await getThread(assertSafeId(reflexionMatch[1]));
    if (!t) return sendError(res, 404, 'Conversation introuvable.');
    const m = t.messages.find((x) => x.id === String(urlObj.searchParams.get('msg') || ''));
    if (!m || (m.author !== 'a' && m.author !== 'b')) return sendError(res, 404, 'Réponse introuvable.');
    const p = t.participants[m.author];
    if (p?.agent !== 'agy') return sendJson(res, 200, { available: false, reason: 'Seulement pour les réponses de Gemini par Antigravity.', steps: [] });
    const node = (await getNodes()).find((n) => n.id === p.nodeId);
    if (node?.type === 'ssh') return sendJson(res, 200, { available: false, reason: `Gemini a répondu sur ${node.name || 'un autre PC'} : sa réflexion est restée là-bas.`, steps: [] });
    const end = Date.parse(m.at);
    const conversationId = m.conv || t.sessions?.[m.author]?.id || '';
    return sendJson(res, 200, await geminiThinking({ conversationId, from: end - (m.durationMs || 0) - 5000, to: end + 5000 }));
  }

  const threadMatch = pathname.match(/^\/api\/threads\/([^/]+)$/);
  if (threadMatch) {
    const id = assertSafeId(threadMatch[1]);
    // « ?vu=1 » : la page a ouvert le fil, ses réponses sont lues (l'accueil ne le signale plus).
    if (method === 'GET') return sendJson(res, 200, urlObj.searchParams.get('vu') === '1' ? await markThreadSeen(id) : await getThread(id));
    if (method === 'DELETE') return sendJson(res, 200, { deleted: await deleteThread(id) });
  }

  if (method === 'POST' && pathname === '/api/run/mission') {
    const body = await readBodyJson(req, RUN_BODY_MAX_BYTES);
    const settings = await getSettings();
    const attachments = await prepareAttachments(body);
    const node = await resolveNodeOrThrow(body.nodeId);
    // Contexte du projet (A1) : en-tête composé par NEXUS, sauf si la demande s'en passe.
    const project = body.projectId ? (await getProjects()).find((x) => x.id === assertSafeId(String(body.projectId))) : null;
    if (body.projectId && !project) return sendError(res, 400, 'Projet introuvable.');
    refuserEcriture(await getProjects(), { projectId: project?.id, lieux: [{ node, cwd: body.cwd }], mode: body.mode || settings.defaultMode, accords: body.askPermissions === true });
    const projectCtx = project && body.noProjectContext !== true
      ? await buildProjectContext(project, { objective: body.prompt, withFiles: (project.nodeId || 'local') === node.id })
      : null;
    const run = await startMissionRun({
      projectId: project?.id || '',
      projectHeader: projectCtx?.header || '',
      extraWarnings: projectCtx?.warnings || [],
      extraAddDirs: projectCtx && node.type !== 'ssh' ? projectCtx.addDirs : [],
      title: body.title,
      prompt: body.prompt,
      agent: body.agent || settings.defaultAgent,
      node,
      cwd: body.cwd || '',
      mode: body.mode || settings.defaultMode,
      effort: body.effort || settings.defaultEffort,
      model: body.model ?? defaultModelFor(settings, body.agent || settings.defaultAgent),
      timeoutSec: resolveTimeout(body.timeoutSec, body.effort || settings.defaultEffort, settings.timeoutSec),
      context: body.context || '',
      attachments,
      directAnswer: body.directAnswer !== false,
      dryRun: Boolean(body.dryRun),
      askPermissions: body.askPermissions === true,
      localTools: Array.isArray(body.localTools) ? body.localTools : [],
    });
    return sendJson(res, 202, run);
  }

  if (method === 'POST' && pathname === '/api/run/duel') {
    const body = await readBodyJson(req, RUN_BODY_MAX_BYTES);
    const settings = await getSettings();
    const attachments = await prepareAttachments(body);
    const nodeA = await resolveNodeOrThrow(body.nodeAId || 'local');
    const nodeB = await resolveNodeOrThrow(body.nodeBId || 'local');
    const project = body.projectId ? (await getProjects()).find(p => p.id === body.projectId) : null;
    if (body.projectId && !project) return sendError(res, 400, 'Projet introuvable.');
    if (project && body.cwd && body.cwd !== project.path) return sendError(res, 409, 'Le dossier du projet a changé. Actualise la page.');
    refuserEcriture(await getProjects(), { projectId: body.projectId, lieux: [{ node: nodeA, cwd: body.cwd }, { node: nodeB, cwd: body.cwd }], mode: body.mode || settings.defaultMode });
    const run = await startDuelRun({
      projectId: project?.id || '',
      title: body.title,
      prompt: body.prompt,
      fighterA: { agent: body.agentA || 'agy', node: nodeA, model: body.modelA ?? defaultModelFor(settings, body.agentA || 'agy'), effort: body.effortA },
      fighterB: { agent: body.agentB || 'claude', node: nodeB, model: body.modelB ?? defaultModelFor(settings, body.agentB || 'claude'), effort: body.effortB },
      cwd: project?.path || body.cwd || '',
      mode: body.mode || settings.defaultMode,
      effort: body.effort || settings.defaultEffort,
      timeoutSec: resolveTimeout(body.timeoutSec, [body.effortA || body.effort || settings.defaultEffort, body.effortB || body.effort || settings.defaultEffort], settings.timeoutSec),
      context: body.context || '',
      attachments,
      directAnswer: body.directAnswer !== false,
      dryRun: Boolean(body.dryRun),
    });
    return sendJson(res, 202, run);
  }

  if (method === 'POST' && pathname === '/api/run/relay') {
    const body = await readBodyJson(req, RUN_BODY_MAX_BYTES);
    const settings = await getSettings();
    const attachments = await prepareAttachments(body);
    const node1 = await resolveNodeOrThrow(body.node1Id || 'local');
    const node2 = await resolveNodeOrThrow(body.node2Id || 'local');
    const project = body.projectId ? (await getProjects()).find(p => p.id === body.projectId) : null;
    if (body.projectId && !project) return sendError(res, 400, 'Projet introuvable.');
    if (project && body.cwd && body.cwd !== project.path) return sendError(res, 409, 'Le dossier du projet a changé. Actualise la page.');
    refuserEcriture(await getProjects(), { projectId: body.projectId, lieux: [{ node: node1, cwd: body.cwd }, { node: node2, cwd: body.cwd }], mode: body.mode || settings.defaultMode });
    const run = await startRelayRun({
      projectId: project?.id || '',
      title: body.title,
      prompt: body.prompt,
      reviewInstruction: body.reviewInstruction,
      step1: { agent: body.agent1 || 'agy', node: node1, model: body.model1 ?? defaultModelFor(settings, body.agent1 || 'agy'), effort: body.effort1 },
      step2: { agent: body.agent2 || 'claude', node: node2, model: body.model2 ?? defaultModelFor(settings, body.agent2 || 'claude'), effort: body.effort2 },
      cwd: project?.path || body.cwd || '',
      mode: body.mode || settings.defaultMode,
      effort: body.effort || settings.defaultEffort,
      timeoutSec: resolveTimeout(body.timeoutSec, [body.effort1 || body.effort || settings.defaultEffort, body.effort2 || body.effort || settings.defaultEffort], settings.timeoutSec),
      context: body.context || '',
      attachments,
      directAnswer: body.directAnswer !== false,
      dryRun: Boolean(body.dryRun),
    });
    return sendJson(res, 202, run);
  }

  // Lots pour l'appli Gemini (audit, fiche C1) : un registre, rien n'est envoyé ni modifié dans Google Drive.
  if (pathname === '/api/lots') {
    if (method === 'GET') return sendJson(res, 200, await listLots());
    if (method === 'POST') return sendJson(res, 201, { lot: await registerLot(await readBodyJson(req)) });
  }
  // « Préparer un lot » (version 1.8.0, C2) : crée le dossier du lot (création seulement), ce PC seulement.
  if (method === 'POST' && pathname === '/api/lots/preparer') {
    const remote = /\.ts\.net(:\d+)?$/i.test(String(req.headers.host || ''));
    const body = await readBodyJson(req);
    const res2 = await prepareLot(body, { remote });
    return sendJson(res, res2.essai ? 200 : 201, res2);
  }
  if (method === 'POST' && pathname === '/api/lots/scan') {
    const scan = await scanLots();
    return sendJson(res, 200, { added: scan.added, ...(await listLots()) });
  }
  const lotMatch = pathname.match(/^\/api\/lots\/([A-Za-z0-9][A-Za-z0-9_-]{0,39})(?:\/(consigne|detail|ouvrir|copier-images|rapport|controler|verifier))?$/);
  if (lotMatch) {
    const [, lotId, what] = lotMatch;
    const isLocal = !/\.ts\.net(:\d+)?$/i.test(String(req.headers.host || ''));
    if (method === 'PUT' && !what) return sendJson(res, 200, { lot: await updateLot(lotId, await readBodyJson(req)) });
    if (method === 'GET' && what === 'consigne') return sendJson(res, 200, await lotConsigne(lotId));
    if (method === 'GET' && what === 'detail') return sendJson(res, 200, await lotDetail(lotId));
    // « Ouvrir le dossier » et « Copier les images » : seulement depuis ce PC (jamais par Tailscale).
    if (method === 'POST' && what === 'ouvrir') {
      const b = await readBodyJson(req).catch(() => ({}));
      return sendJson(res, 200, await openLotFolder(lotId, { local: isLocal, paquet: b?.paquet }));
    }
    if (method === 'POST' && what === 'copier-images') {
      const b = await readBodyJson(req).catch(() => ({}));
      return sendJson(res, 200, await copyLotPacketImages(lotId, { local: isLocal, paquet: b?.paquet }));
    }
    if (method === 'POST' && what === 'rapport') return sendJson(res, 201, await saveLotReport(lotId, await readBodyJson(req, 8 * 1024 * 1024)));
    // Contrôles à la réception relancés sur la dernière réponse, et « Faire vérifier par Claude » (vague 5, C3).
    if (method === 'POST' && what === 'controler') return sendJson(res, 200, await recheckLot(lotId));
    if (method === 'POST' && what === 'verifier') return sendJson(res, 202, await verifyLot(lotId, await readBodyJson(req)));
  }

  // File d'attente et pause sur quota (audit, fiche A6b)
  if (method === 'GET' && pathname === '/api/queue') return sendJson(res, 200, await buildQueueView());

  // Version 1.11.0 (fiche B5) : travaux de fond (actions « fond » des projets), lancés par la route des actions.
  if (method === 'GET' && pathname === '/api/fonds') {
    return sendJson(res, 200, await listFonds({ projectId: String(urlObj.searchParams.get('projet') || ''), limit: Math.max(0, Math.min(50, Number(urlObj.searchParams.get('limit') ?? 10) || 0)) }));
  }
  const fondMatch = pathname.match(/^\/api\/fonds\/([^/]+)(?:\/(journal|arreter))?$/);
  if (fondMatch) {
    const id = assertSafeId(fondMatch[1]);
    if (method === 'GET' && !fondMatch[2]) return sendJson(res, 200, await fondDetail(id, { lignes: urlObj.searchParams.get('lignes') }));
    if (method === 'GET' && fondMatch[2] === 'journal') return sendJson(res, 200, await fondFullLog(id));
    if (method === 'POST' && fondMatch[2] === 'arreter') {
      await readBodyJson(req);
      return sendJson(res, 200, await stopFond(id, { remote: /\.ts\.net(:\d+)?$/i.test(String(req.headers.host || '')) }));
    }
  }
  if (method === 'POST' && pathname === '/api/queue/reprendre') {
    resumeLane();
    return sendJson(res, 200, await buildQueueView());
  }
  const queueMatch = pathname.match(/^\/api\/queue\/([^/]+)(\/devant)?$/);
  if (queueMatch && (method === 'DELETE' || (method === 'POST' && queueMatch[2]))) {
    const id = assertSafeId(queueMatch[1]);
    if (!isWaiting(id)) return sendError(res, 404, 'Cette demande n’attend pas (ou plus) dans la file.');
    if (method === 'DELETE') cancelWaiting(id);
    else moveFirst(id);
    return sendJson(res, 200, await buildQueueView());
  }

  const runCancelMatch = pathname.match(/^\/api\/run\/([^/]+)\/cancel$/);
  if (method === 'POST' && runCancelMatch) {
    const id = assertSafeId(runCancelMatch[1]);
    const cancelled = cancelRun(id);
    return sendJson(res, 200, { cancelled });
  }

  const runStreamMatch = pathname.match(/^\/api\/run\/([^/]+)\/stream$/);
  if (method === 'GET' && runStreamMatch) {
    const id = assertSafeId(runStreamMatch[1]);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });

    const writeSse = (eventName, data) => {
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const state = getRunStreamState(id);
    if (!state) {
      const runs = await getRuns();
      const archived = runs.find((r) => r.id === id);
      if (archived) {
        writeSse('done', { run: archived });
      } else {
        writeSse('error', { message: 'Flux introuvable.' });
      }
      res.end();
      return;
    }

    for (const past of state.events) {
      writeSse(past.event, past.data);
    }

    if (state.finished) {
      res.end();
      return;
    }

    const onMsg = (packet) => {
      writeSse(packet.event, packet.data);
      if (packet.event === 'done') {
        cleanup();
        res.end();
      }
    };

    const heartbeat = setInterval(() => {
      res.write(': keepalive\n\n');
    }, 15000);

    const cleanup = () => {
      clearInterval(heartbeat);
      state.emitter.off('message', onMsg);
    };

    state.emitter.on('message', onMsg);
    req.on('close', cleanup);
    return;
  }

  return sendError(res, 404, `Route API inconnue : ${pathname}`);
}

async function handleStatic(res, urlObj) {
  const filePath = resolveStaticPath(PUBLIC_DIR, urlObj.pathname);
  if (!filePath) {
    return sendError(res, 403, 'Accès refusé.');
  }
  try {
    const st = await fs.stat(filePath);
    if (!st.isFile()) {
      return sendError(res, 404, 'Fichier introuvable.');
    }
    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    const content = await fs.readFile(filePath);
    const isVendor = urlObj.pathname.startsWith('/vendor/');
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': isVendor ? 'public, max-age=86400' : 'no-cache',
      ...(isVendor ? { 'Access-Control-Allow-Origin': '*' } : {}),
      // Une page NEXUS ne s'affiche que dans NEXUS : un autre site ne peut pas l'encadrer pour piéger un clic.
      ...(ext === '.html' ? { 'Content-Security-Policy': "frame-ancestors 'self'" } : {}),
    });
    res.end(content);
  } catch {
    return sendError(res, 404, 'Ressource introuvable.');
  }
}

/**
 * Verrou anti-sites tiers (CSRF et DNS rebinding) : seule la page NEXUS elle-même
 * peut parler au serveur. Renvoie null si la requête est acceptée, sinon { status, message }.
 * - En-tête Host obligatoire et égal à 127.0.0.1:<port> ou localhost:<port> (bloque le DNS rebinding).
 * Pour /api/ seulement (ouvrir la page elle-même, même depuis un lien, est sans effet) :
 * - En-tête Origin, s'il est présent, égal à http://127.0.0.1:<port> ou http://localhost:<port>.
 * - Sec-Fetch-Site, s'il est présent, limité à same-origin ou none (URL tapée à la main).
 * - Toute requête d'écriture sur /api/ doit être en application/json : un autre site ne peut
 *   pas envoyer ce type sans pré-vérification CORS, que NEXUS n'accorde jamais.
 */
export function checkRequestOrigin(req, server) {
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : getConfiguredPort();
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const allowedOrigins = new Set([...allowedHosts].map((h) => `http://${h}`));
  const host = String(req.headers.host || '').toLowerCase();
  // Accès par Tailscale (voir remote-access.mjs) : seulement le nom HTTPS de ce PC et le compte propriétaire.
  const remote = server.nexusRemote || null;
  if (!allowedHosts.has(host)) {
    const hostName = host.replace(/:\d+$/, '');
    if (remote && hostName === remote.host) {
      const refusal = checkTailscaleRequest(req, remote);
      if (refusal) return refusal;
      // Origine admise : exactement l'adresse HTTPS de la page (port compris s'il y en a un).
      allowedOrigins.add(`https://${host}`);
      if (host === `${hostName}:443`) allowedOrigins.add(`https://${hostName}`);
    } else {
      return { status: 403, message: 'Accès refusé : NEXUS ne répond qu’à http://127.0.0.1 (en-tête Host inattendu).' };
    }
  }
  // Chemin normalisé exactement comme le routeur (« /x/../api/… » devient « /api/… »).
  let pathname;
  try {
    pathname = new URL(req.url || '/', 'http://nexus.invalid').pathname;
  } catch {
    return { status: 400, message: 'Requête invalide.' };
  }
  // Ouvrir la page (fichiers statiques) est sans effet : seule l'API est réservée à la page NEXUS.
  if (pathname.startsWith('/api/') || pathname === '/api') {
    const origin = req.headers.origin;
    if (origin !== undefined && !allowedOrigins.has(String(origin).toLowerCase())) {
      return { status: 403, message: 'Accès refusé : requête venant d’un autre site.' };
    }
    const fetchSite = req.headers['sec-fetch-site'];
    if (fetchSite !== undefined && fetchSite !== 'same-origin' && fetchSite !== 'none') {
      return { status: 403, message: 'Accès refusé : requête venant d’un autre site.' };
    }
  }
  // Toute écriture exige du JSON, quel que soit le chemin (un autre site ne peut pas en envoyer sans autorisation).
  const method = (req.method || 'GET').toUpperCase();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    // Version 1.14.0 : seule exception, l'import d'une image (fichier brut). Ces types ne sont pas « simples » pour un
    // navigateur : un autre site ne peut pas les envoyer sans autorisation préalable, la protection reste entière.
    const imageUpload = pathname === '/api/images/importer' && /^(image\/(png|jpeg|webp|bmp|gif)|application\/octet-stream)\b/.test(contentType);
    if (!contentType.startsWith('application/json') && !imageUpload) {
      return { status: 415, message: 'Requête refusée : Content-Type application/json obligatoire.' };
    }
  }
  return null;
}

/**
 * Crée une instance du serveur HTTP NEXUS prête à écouter.
 */
export async function createNexusServer({ dotOptions, essai = null } = {}) {
  await ensureStoreInitialized();
  // Mise à jour par le dépôt Git : une mise à jour qui vient de redémarrer ce serveur est notée réussie.
  configurerMiseAJour({ root: ROOT_DIR, canalMac: process.platform === 'darwin', dataDir: getDataPaths().dataDir, port: getConfiguredPort() });
  await finirMiseAJourAuDemarrage().catch((err) => console.error('[NEXUS] Mise à jour :', err?.message || err));
  // Conversations : un fichier chacune depuis la version 1.7.0. Conversion de threads.json au premier démarrage ;
  // en cas d'échec, l'erreur n'est PAS rattrapée : NEXUS refuse de démarrer (threads.json reste intact).
  await migrateThreadsToFiles();
  await migrateSettings().catch(() => false);
  const startSettings = await getSettings().catch(() => ({}));
  applyQueueSettings(startSettings.queue);
  configureT3(startSettings.t3);
  await cleanupStaleTmp().catch(() => 0);
  await cleanupOldAttachments().catch(() => 0);
  await recoverThreads().catch((err) => console.error('[NEXUS] Fils au démarrage :', err?.message || err));
  await recoverRuns().catch((err) => console.error('[NEXUS] Demandes au démarrage :', err?.message || err));
  // Travaux de fond (1.11.0) : ceux dont le programme n'existe plus deviennent « interrompus ».
  setFondGpuGuard(async () => {
    const reasons = [];
    if (imageJobRunning()) reasons.push('Une création d’images est en cours dans NEXUS.');
    if (localTextRunning()) reasons.push('L’IA locale est en train de répondre.');
    return [...reasons, ...await gpuBlockersForText().catch(() => [])];
  });
  await recoverFonds().catch((err) => console.error('[NEXUS] Travaux de fond au démarrage :', err?.message || err));
  if (!process.env.NEXUS_NO_DRIVE_WATCH) startDriveWatcher();
  const remoteAccess = essai ? null : await loadRemoteAccess();
  // Activation locale explicite. Le profil de Dot est indépendant de la copie Git.
  let dotPanel;
  const dotData = path.join(getDataPaths().dataDir, '.local', 'dot-hub');
  try {
    const settings = JSON.parse(await fs.readFile(path.join(dotData, 'hub', 'dot-options.json'), 'utf8'));
    if (settings.enabled === true && settings.projects === 'all-state-journal' && !process.env.NEXUS_NO_DOT) {
      const { cockpit } = await import('../dot-hub/integration/nexus/host.mjs');
      dotPanel = cockpit({ simulation: false, nexusRoot: ROOT_DIR, profileRoot: dotData });
    }
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn('Hub Dot non disponible. Vérifie la configuration locale.');
  }
  const dot = dotHost({ readBodyJson, sendJson }, dotOptions);
  const veille = veilleurHote({
    readBodyJson, sendJson, sendError, prive: dot.prive,
    courrier: async () => dotPanel?.courrier() ?? null,
    actif: () => !!dotPanel,
    reponses: () => !!dotPanel?.replies,
  });
  let lastRemoteTry = Date.now();
  const notes = createNotes({ getPort: () => server.address()?.port || getConfiguredPort(), sendJson, readBodyJson });
  const server = http.createServer(async (req, res) => {
    try {
      if (!essai && !server.nexusRemote && /\.ts\.net(:\d+)?$/i.test(String(req.headers.host || '')) && Date.now() - lastRemoteTry > 30000) {
        lastRemoteTry = Date.now();
        server.nexusRemote = await loadRemoteAccess();
        if (server.nexusRemote) console.log(`[NEXUS] Accès Tailscale activé : https://${server.nexusRemote.host}/`);
      }
      const refusal = checkRequestOrigin(req, server);
      if (refusal) {
        return sendError(res, refusal.status, refusal.message);
      }
      const urlObj = new URL(req.url || '/', `http://${HOST}`);
      if (essai && urlObj.pathname.startsWith('/api/')) {
        const reponse = essai.filtrer(req.method, urlObj.pathname);
        if (reponse) return sendJson(res, reponse.status, reponse.body);
      }
      if (urlObj.pathname.startsWith('/api/dot-pc/')) {
        if (!dotPanel || req.socket.localPort !== 4242) {
          if (req.method === 'POST' && req.url === '/api/dot-pc/status') return sendJson(res, 200, { enabled: false });
          return sendError(res, 403, 'Hub local désactivé.');
        }
        return await dotPanel.handle(req, res, sendJson);
      }
      if (urlObj.pathname.startsWith('/api/')) {
        // Qui appelle (page, ou outil de Claude Code) : noté dans l'historique des demandes lancées.
        await runWithClient(clientFromHeader(req.headers['x-nexus-client']), () =>
          withNotesContext(localNotes(req) ? notes.guidance : null, () => handleApi(req, res, urlObj, dot, notes, dotPanel, veille, essai)));
      } else {
        await handleStatic(res, urlObj);
      }
    } catch (err) {
      if (!res.headersSent) {
        const status = Number.isInteger(err?.statusCode) ? err.statusCode : err?.message?.includes('introuvable')
          ? 404
          : err?.message?.includes('invalide') || err?.message?.includes('refusé') || err?.message?.includes('requis')
            ? 400
            : 500;
        // Un refus peut porter un code que la page sait traiter (ex. carte graphique prise : « lancer quand même »).
        if (typeof err?.code === 'string' && /^[a-z][a-z0-9-]{2,30}$/.test(err.code) && Number.isInteger(err?.statusCode)) {
          sendJson(res, status, { error: err.message, code: err.code, ...(Array.isArray(err.reasons) ? { reasons: err.reasons } : {}) });
        } else {
          sendError(res, status, err?.message || 'Erreur interne du serveur.');
        }
      }
    }
  });
  server.once('close',()=>dotPanel?.close());
  server.nexusRemote = remoteAccess;
  server.veilleur = veille.veilleur;
  // Suivi des agents et rappels : seulement si la personne a activé Dot, jamais dans les essais.
  server.veilleurActif = !!dotPanel && !process.env.NEXUS_NO_VEILLEUR;
  server.once('close', () => veille.veilleur.fermer().catch(() => {}));
  server.once('close', () => { server.notesClosed = notes.close(); });
  server.once('listening', () => dot.start());
  server.once('close', () => dot.close().catch(() => {}));
  // Adresse où le pont d'autorisation de Claude joint ce serveur (port réel, aussi en test).
  server.on('listening', () => {
    const addr = server.address();
    if (addr && typeof addr === 'object') setPermissionEndpoint(`http://${HOST}:${addr.port}`);
  });
  return server;
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

export async function startNexus() {
  process.on('unhandledRejection', (err) => {
    console.error('[NEXUS] Erreur non gérée (le serveur continue) :', err?.stack || err);
  });
  const port = getConfiguredPort();
  const server = await createNexusServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, () => { server.off('error', reject); resolve(); });
  });
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  if (!fsSync.existsSync(PUBLIC_DIR)) {
    console.warn(`[NEXUS] Attention : dossier public absent (${PUBLIC_DIR})`);
  }
  console.log(`[NEXUS] Poste de pilotage prêt sur http://${HOST}:${actualPort}`);
  // T3 Code : relais, lancement et veille. Une panne de T3 ne doit jamais empêcher NEXUS de tourner.
  configurerMiseAJour({ root: ROOT_DIR, canalMac: process.platform === 'darwin', dataDir: getDataPaths().dataDir, port: actualPort });
  demarrerVerificationAuto();
  startT3Guard({ port: actualPort }).catch((err) => console.error('[NEXUS] T3 Code :', err?.message || err));
  if (server.veilleurActif) server.veilleur.demarrer();
  if (server.nexusRemote) {
    console.log(`[NEXUS] Accès depuis tes autres appareils (Tailscale) : https://${server.nexusRemote.host}/ (ton compte seulement)`);
  }
  return server;
}

if (isEntrypoint) await startNexus();
