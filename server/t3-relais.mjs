/**
 * Relais local vers T3 Code, dans le processus de NEXUS (version 1.19.0).
 *
 * T3 refuse d'être affiché dans un cadre. Le relais lève cette interdiction pour la page NEXUS SEULEMENT, et ajoute à
 * la page de T3 un petit script (« pont ») qui dit à NEXUS quel fil ou quel projet est affiché : c'est ce qui permet à
 * la barre de l'Atelier de suivre T3. Il n'écoute que sur 127.0.0.1, et contrôle Host et Origin (pages et WebSocket).
 */
import http from 'node:http';
import net from 'node:net';
import { HOST } from './config.mjs';

export const PONT_PATH = '/__nexus/pont.js';

// Ce code vit dans le relais local de T3. Jamais de touche Entrée, de clic sur Envoyer ou de lecture du fil.
// Le port de réponse renvoie un accusé, jamais le contenu du brouillon ou une sélection.
function ajouterAuBrouillon(d,channel,projetDuBrouillon) {
  if(!channel)return;
  const reply=(ok,code)=>{channel.postMessage({ok,code});channel.close();};
  try{
    if(document.visibilityState==='hidden'||!/^\/draft\/[^/]+$/.test(location.pathname)||d.chemin!==location.pathname)return reply(false,'onglet');
    const id=decodeURIComponent(location.pathname.slice(7));
    const current=projetDuBrouillon(id);
    if(!current||current.projectId!==d.projetT3||!d.projetT3||current.promotedTo)return reply(false,'projet');
    // L'ancien tiroir de passage ne donne que le projet et la route. Le pont v1 exige aussi le fil et son environnement.
    if(d.version!==undefined&&(d.version!==1||current.threadId!==d.threadId||current.environmentId!==d.environmentId))return reply(false,'onglet');
    if(Object.keys(d).some(k=>!['type','version','texte','chemin','projetT3','threadId','environmentId'].includes(k)))return reply(false,'onglet');
    const memeCible=()=>{
      const b=projetDuBrouillon(id);
      return location.pathname===d.chemin&&b&&b.projectId===current.projectId&&b.threadId===current.threadId&&b.environmentId===current.environmentId;
    };
    if(typeof d.texte!=='string'||!d.texte.trim()||d.texte.length>48000||d.texte.includes('\0'))return reply(false,'taille');
    const editors=[...document.querySelectorAll('[data-testid="composer-editor"][contenteditable="true"][role="textbox"]')]
      .filter(el=>el.getClientRects().length&&el.getAttribute('aria-disabled')!=='true');
    if(editors.length!==1||[...document.querySelectorAll('[role=dialog],dialog[open]')].some(el=>el.getClientRects().length))return reply(false,'champ');
    const field=editors[0];
    const before=field.textContent;
    const normalize=s=>s.replace(/\s+/gu,'');
    const value=(before.trim()?'\n\n':'')+d.texte;
    const clip=new DataTransfer();
    // Le collage text/plain de T3 transforme le Markdown en titres et cases à cocher.
    // Un paragraphe de nœuds texte et de sauts de ligne conserve la syntaxe, sans balise fournie par la note.
    const paragraph=document.createElement('p');
    value.split(/\r?\n/).forEach((line,i)=>{
      if(i)paragraph.append(document.createElement('br'));
      paragraph.append(document.createTextNode(line));
    });
    clip.setData('text/html',paragraph.outerHTML);
    field.focus();
    const range=document.createRange();
    range.selectNodeContents(field.lastElementChild||field);range.collapse(false);
    const selection=window.getSelection();
    selection.removeAllRanges();selection.addRange(range);
    if(!memeCible()||!field.isConnected||field.textContent!==before)return reply(false,'champ');
    // L'événement passe par le traitement de collage de l'éditeur de T3. Il ne touche pas au presse-papiers Windows.
    field.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:clip}));
    setTimeout(()=>{
      if(!memeCible()||!field.isConnected)return reply(false,'incertain');
      const now=normalize(field.textContent);
      const ok=now===normalize(before+value);
      reply(ok,ok?'ajoute':field.textContent===before?'champ':'incertain');
    },130);
  }catch{reply(false,'incertain');}
}

/** Script ajouté à la page de T3. Il ne parle qu'aux adresses de NEXUS données ici, et ne lit aucun texte de conversation. */
export function pontScript(origins) {
  return `(() => {
  if (window.parent === window || (window.top && window.parent !== window.top)) return;
  const permis = ${JSON.stringify(origins)};
  let origine = '';
  try { origine = (location.ancestorOrigins && location.ancestorOrigins[0]) || new URL(document.referrer).origin; } catch {}
  if (!permis.includes(origine)) return;
  const lire = (cle) => { try { return JSON.parse(localStorage.getItem(cle) || 'null'); } catch { return null; } };
  // T3 0.1.16 et 0.1.18 (format 9). Seules les métadonnées de cette entrée nous intéressent, jamais le texte de draftsByThreadKey.
  const projetDuBrouillon = (id) => {
    const lu = lire('t3code:composer-drafts:v1');
    const fils = lu?.version === 9 && lu.state?.draftThreadsByThreadKey;
    const f = fils && Object.hasOwn(fils, id) && fils[id];
    if (!f || f.promotedTo || ![f.projectId, f.threadId, f.environmentId].every(v => typeof v === 'string' && /^[a-z0-9][\\w.:-]{0,119}$/i.test(v))) return null;
    return { projectId: f.projectId, threadId: f.threadId, environmentId: f.environmentId };
  };
  // Clair ou sombre comme NEXUS, seulement si T3 utilise le thème « NEXUS Studio » (un autre choix fait dans T3 est respecté).
  const suivreTheme = (mode) => {
    const CLE = 't3code:theme-appearance-mode';
    try {
      const choisi = localStorage.getItem('t3code:theme');
      if (choisi !== null && choisi !== 'nexus-studio') return;
      const avant = localStorage.getItem(CLE);
      if (avant === mode) return;
      localStorage.setItem(CLE, mode);
      window.dispatchEvent(new StorageEvent('storage', { key: CLE, oldValue: avant, newValue: mode, storageArea: localStorage }));
    } catch {}
  };
  let dernier = '', signaleA = 0;
  let appelDot = false;
  const dire = () => {
    const m = location.pathname.match(/^\\/draft\\/([^/]+)$/);
    let b;
    try { if (m) b = projetDuBrouillon(decodeURIComponent(m[1])); } catch {}
    const msg = { type: 'nexus-t3', version: 1, chemin: location.pathname, projetT3: b?.projectId || '',
      threadId: b?.threadId || '', environmentId: b?.environmentId || '' };
    const cle = JSON.stringify(msg);
    // Le signal de vie n'annonce jamais de capacité native. Le parent périme une cible silencieuse.
    if (cle === dernier) {
      if (Date.now() - signaleA < 2000 || !/^\\/[^/]+\\/[^/]+$/.test(location.pathname)) return;
      msg.veille = true;
    }
    dernier = cle;
    signaleA = Date.now();
    window.parent.postMessage(msg, origine);
  };
  setInterval(dire, 500);
  window.addEventListener('popstate', dire);
  window.addEventListener('pagehide', () => {
    dernier = '';
    window.parent.postMessage({ type: 'nexus-t3-quitte', version: 1 }, origine);
  });
  window.addEventListener('pageshow', dire);
  dire();
  window.addEventListener('message', (e) => {
    if (e.source !== window.parent || e.origin !== origine || !e.data) return;
    const d = e.data;
    if(d.type==='nexus-notes-brouillon' && e.ports?.length===1)return (${ajouterAuBrouillon.toString()})(d,e.ports[0],projetDuBrouillon);
    if (d.type === 'nexus-recharger') location.reload();
    if (d.type === 'nexus-dot-appel') appelDot = d.actif === true;
    if (d.type === 'nexus-theme' && (d.mode === 'light' || d.mode === 'dark')) suivreTheme(d.mode);
    if (d.type === 'nexus-redire') { dernier = ''; dire(); }
    if (d.type === 'nexus-aller' && typeof d.chemin === 'string' && /^\\/(?![\\/\\\\])/.test(d.chemin)) location.assign(d.chemin);
  });
  // F9 : mode Focus de NEXUS, F10 : panneau Aperçu, même quand le curseur est dans T3 (Ctrl+B et Ctrl+K restent ceux de T3).
  window.addEventListener('keydown', (e) => {
    if (appelDot && e.key === 'F8' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
      e.preventDefault();
      if (!e.repeat) window.parent.postMessage({ type: 'nexus-dot-f8', appui: true }, origine);
    }
    if (e.key === 'F9' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) { e.preventDefault(); window.parent.postMessage({ type: 'nexus-t3-focus' }, origine); }
    if (e.key === 'F10' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) { e.preventDefault(); if(!e.repeat)window.parent.postMessage({ type: 'nexus-t3-apercu' }, origine); }
    if(e.key==='Escape'&&!e.repeat&&!e.target?.closest?.('input,textarea,[contenteditable=true],[role=dialog]')&&!document.querySelector('[role=dialog],[role=menu]')) {
      setTimeout(()=>{if(!e.defaultPrevented)window.parent.postMessage({type:'nexus-t3-escape'},origine);},0);
    }
  }, true);
  const relacher = () => { if (appelDot) window.parent.postMessage({ type: 'nexus-dot-f8', appui: false }, origine); };
  window.addEventListener('keyup', e => { if(e.key==='F8') relacher(); }, true);
  window.addEventListener('blur', relacher);
})();
`;
}

const NOUVEAU_PATH = '/__nexus/nouveau';

/** Adresse (dans le relais) qui ouvre un nouveau fil T3 dans un projet précis. */
export function nouveauFilPath({ projetT3, environnement, dossier, mode }) {
  return `${NOUVEAU_PATH}?${new URLSearchParams({ projet: projetT3, env: environnement, dossier, mode })}`;
}

/**
 * Nouveau fil dans un projet précis. T3 (0.1.16 et 0.1.18) n'a pas d'adresse pour cela : il garde ses brouillons dans le navigateur.
 * Cette page, ouverte à la place de T3, ajoute un brouillon vide (ou reprend celui du projet), puis ouvre T3 dessus.
 * Aucun autre brouillon n'est touché. Si T3 change ce format, la page va simplement à l'accueil de T3.
 */
const PAGE_NOUVEAU = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Nouveau fil</title><style>html{color-scheme:light dark}body{background:light-dark(#e3e5e9,#1c1f26)}</style></head><body><script>
(() => {
  const q = new URLSearchParams(location.search);
  const projet = q.get('projet') || '', env = q.get('env') || '', mode = q.get('mode') || '';
  let but = '/';
  try {
    if (!/^[\\w.:-]{1,120}$/.test(projet) || !/^[\\w.:-]{1,120}$/.test(env)) throw 0;
    const CLE = 't3code:composer-drafts:v1';
    const lu = JSON.parse(localStorage.getItem(CLE) || 'null') || { state: {}, version: 9 };
    if (lu.version !== 9 || !lu.state || typeof lu.state !== 'object') throw 0;
    const fils = lu.state.draftThreadsByThreadKey ||= {};
    const parProjet = lu.state.logicalProjectDraftThreadKeyByLogicalProjectKey ||= {};
    const drafts = lu.state.draftsByThreadKey ||= {};
    if ([fils, parProjet, drafts].some(v => !v || typeof v !== 'object' || Array.isArray(v))) throw 0;
    lu.state.stickyModelSelectionByProvider ||= {};
    lu.state.stickyOptionsByModelByProvider ||= {};
    const cle = env + ':' + (q.get('dossier') || '').toLowerCase();
    const deja = Object.entries(fils).filter(([id, f]) => f && f.projectId === projet && f.environmentId === env &&
      !f.promotedTo && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,119}$/.test(id) && typeof f.threadId === 'string').map(([id]) => id);
    let id = deja.includes(parProjet[cle]) ? parProjet[cle] : deja[0];
    if (!id) {
      id = crypto.randomUUID();
      fils[id] = { threadId: crypto.randomUUID(), environmentId: env, projectId: projet, logicalProjectKey: cle, createdAt: new Date().toISOString(), ...(mode ? { runtimeMode: mode } : {}), interactionMode: 'default', branch: null, worktreePath: null, envMode: 'local', startFromOrigin: false, promotedTo: null };
    }
    // T3 consulte le mode du compositeur avant celui du projet. Un brouillon repris garde son texte, ses pièces et son mode.
    const neuf = !deja.includes(id);
    const draft = Object.hasOwn(drafts,id) ? drafts[id] : {};
    if (!draft || typeof draft !== 'object' || Array.isArray(draft)) throw 0;
    drafts[id] = { prompt: '', attachments: [], ...draft, ...(neuf && mode ? { runtimeMode: mode } : {}) };
    // Un brouillon né dans T3 peut être classé par dépôt Git. Lui ajouter notre clé ferait remplacer son projet par un chemin.
    if (fils[id].logicalProjectKey === cle) parProjet[cle] = id;
    localStorage.setItem(CLE, JSON.stringify(lu));
    localStorage.setItem('t3code:last-used-project:v1', JSON.stringify(env + ':' + projet));
    but = '/draft/' + encodeURIComponent(id);
  } catch {}
  location.replace(but);
})();
</script></body></html>`;

const PAGE_ATTENTE = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta http-equiv="refresh" content="2"><title>T3 Code démarre</title>
<style>html{color-scheme:light dark}body{margin:0;height:100vh;display:grid;place-items:center;background:light-dark(#e3e5e9,#1c1f26);color:light-dark(#4f5766,#a3adbe);font:15px system-ui,sans-serif}strong{color:light-dark(#242830,#eef2f8)}</style></head>
<body><p><strong>T3 Code n’est pas encore prêt.</strong><br>NEXUS s’en occupe : cette page revient toute seule.</p></body></html>`;

function rewriteCsp(csp, ancestors) {
  const rule = `frame-ancestors ${ancestors}`;
  if (!csp) return rule;
  if (/frame-ancestors\b/i.test(csp)) return csp.replace(/frame-ancestors[^;]*/i, rule);
  return `${csp.replace(/;\s*$/, '')}; ${rule}`;
}

/**
 * Crée le relais (sans l'ouvrir).
 * @param {{ port: number, cible: number, nexusPort: number }} options port du relais, port de T3, port de NEXUS
 */
export function createT3Relay({ port, cible, nexusPort }) {
  const origins = [`http://127.0.0.1:${nexusPort}`, `http://localhost:${nexusPort}`];
  const ancestors = origins.join(' ');
  const script = pontScript(origins);
  const portOf = () => server.address()?.port || port;
  const okHost = (h) => h === `127.0.0.1:${portOf()}` || h === `localhost:${portOf()}`;

  /** En-têtes envoyés à T3, ou null si la requête ne vient pas de la page de T3 elle-même. */
  const headersFor = (req) => {
    if (!okHost(req.headers.host)) return null;
    const out = { ...req.headers, host: `${HOST}:${cible}` };
    if (out.origin) {
      if (out.origin !== `http://127.0.0.1:${portOf()}` && out.origin !== `http://localhost:${portOf()}`) return null;
      out.origin = `http://${HOST}:${cible}`;
    } else if (req.headers.upgrade || !['GET', 'HEAD', 'OPTIONS'].includes(req.method || 'GET')) {
      // Un navigateur donne toujours l'origine pour un WebSocket ou une écriture : sans elle, ce n'est pas la page.
      return null;
    }
    const site = req.headers['sec-fetch-site'];
    // « same-site » est la page NEXUS (autre port) qui ouvre le cadre : admis pour une page, pas pour le reste.
    if (site && site !== 'same-origin' && site !== 'none' && req.headers['sec-fetch-mode'] !== 'navigate') return null;
    delete out['accept-encoding'];
    return out;
  };

  const server = http.createServer((req, res) => {
    const headers = headersFor(req);
    if (!headers) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Refusé'); return; }
    if (req.url === PONT_PATH) {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(script);
      return;
    }
    if (String(req.url).split('?')[0] === NOUVEAU_PATH) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': `frame-ancestors ${ancestors}` });
      res.end(PAGE_NOUVEAU);
      return;
    }
    // Les aperçus de T3 sont des pièces jointes dans un second cadre.
    // Ne jamais injecter le pont de l’Atelier dans un document joint.
    const asset = /^\/api\/assets\/[\w.-]+\/[^/?#]+(?:\?|$)/.test(req.url);
    const wantsPage = (req.method || 'GET') === 'GET' && String(req.headers.accept || '').includes('text/html');
    const wait = () => {
      if (res.headersSent) { res.destroy(); return; }
      if (wantsPage) {
        res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': `frame-ancestors ${ancestors}` });
        res.end(PAGE_ATTENTE);
      } else { res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('T3 Code ne répond pas.'); }
    };
    // Page : jamais « pas modifiée », sinon le navigateur garderait une version sans le pont.
    if (wantsPage) { delete headers['if-none-match']; delete headers['if-modified-since']; }
    const up = http.request({ host: HOST, port: cible, path: req.url, method: req.method, headers }, (answer) => {
      const out = { ...answer.headers };
      delete out['x-frame-options'];
      const isHtml = /^text\/html(?:\s*;|$)/i.test(String(out['content-type'] || ''));
      // Le navigateur valide chaque parent, y compris le relais T3 entre NEXUS et l’aperçu.
      const parents = asset && isHtml && answer.statusCode === 200 ? `'self' ${ancestors}` : ancestors;
      out['content-security-policy'] = rewriteCsp(out['content-security-policy'], parents);
    const html = wantsPage && !/^\/api(?:\/|$)/i.test(req.url) && isHtml;
      if (wantsPage && !asset && answer.statusCode === 503) { answer.resume(); wait(); return; }
      if (!html || answer.statusCode !== 200) {
        res.writeHead(answer.statusCode || 502, out);
        answer.pipe(res);
        answer.on('error', () => res.destroy());
        return;
      }
      const parts = [];
      answer.on('data', (d) => parts.push(d));
      answer.on('error', wait);
      answer.on('end', () => {
        const page = Buffer.concat(parts).toString('utf8').replace(/<head([^>]*)>/i, `<head$1><script src="${PONT_PATH}"></script>`);
        delete out['content-length'];
        delete out['transfer-encoding'];
        delete out.etag;
        out['cache-control'] = 'no-store';
        res.writeHead(200, { ...out, 'content-length': Buffer.byteLength(page) });
        res.end(page);
      });
    });
    up.on('error', wait);
    res.on('close', () => { if (!res.writableFinished) up.destroy(); });
    req.pipe(up);
  });

  const sockets = new Set();
  server.on('upgrade', (req, client, head) => {
    const headers = headersFor(req);
    if (!headers) { client.destroy(); return; }
    const up = net.connect(cible, HOST, () => {
      up.write(`${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
      if (head.length) up.write(head);
      up.pipe(client);
      client.pipe(up);
    });
    sockets.add(client);
    const end = () => { sockets.delete(client); client.destroy(); up.destroy(); };
    for (const s of [up, client]) { s.on('error', end); s.on('close', end); }
  });
  /** Ferme tout de suite, liaisons ouvertes comprises (tests, changement de port). */
  server.closeNow = () => new Promise((resolve) => {
    for (const s of sockets) s.destroy();
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
  return server;
}
