/**
 * T3 (0.1.16 et 0.1.18) utilise lui-même t3_thread_launch derrière « thread start ». Seul
 * le contrat MCP permet de fixer le mode. Le client NEXUS reste sur la boucle
 * locale, ne demande que les droits d’orchestration et ne lance qu’un fil.
 */
import { randomUUID } from 'node:crypto';

import { identiteServeurT3, t3Config } from './t3-config.mjs';
import { tourT3 } from '../public/js/atelier-identifiants.mjs';
const scopes = ['orchestration:read','orchestration:operate'];
const protocol = '2025-06-18';
const maxResponse = 1024 * 1024;
const validId = s => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,119}$/.test(s);
const echec = (message, code = 't3-session') => Object.assign(new Error(message), { statusCode:502, code });

// La réponse peut être JSON ou un flux de messages SSE. Ignorer les notifications
// et refuser une réponse tronquée, d'une autre demande ou d'un autre type.
async function lireReponse(res, id) {
  if (!res.ok) {
    await res.body?.cancel();
    throw echec('Requête T3 refusée.');
  }
  if (!id) {
    await res.body?.cancel();
    return;
  }
  const type = (res.headers.get('content-type') || '').split(';')[0].trim();
  if (!['application/json','text/event-stream'].includes(type)) throw echec('Format de réponse T3 inconnu.');
  const decoder = new TextDecoder('utf-8', { fatal:true });
  let bytes = 0, pending = '';
  for await (const chunk of res.body) {
    bytes += chunk.byteLength;
    if (bytes > maxResponse) throw echec('Réponse T3 trop volumineuse.');
    pending += decoder.decode(chunk, { stream:true });
    if (type !== 'text/event-stream') continue;
    const messages = pending.split(/\r?\n\r?\n/);
    pending = messages.pop();
    for (const event of messages) {
      const text = event.split(/\r?\n/).filter(s => s.startsWith('data:')).map(s => s.slice(5).trimStart()).join('\n');
      if (!text) continue;
      const message = JSON.parse(text);
      if (message.id !== id || message.method) continue;
      if (message.jsonrpc !== '2.0' || message.error || !message.result) throw echec('T3 a refusé la demande.');
      return message.result;
    }
  }
  if (type === 'application/json') {
    const message = JSON.parse(pending + decoder.decode());
    if (message?.id === id && message.jsonrpc === '2.0' && !message.method && !message.error && message.result) return message.result;
  }
  throw echec('Réponse T3 incomplète.');
}

async function modeleDeclare(rpc, selection) {
  const { instanceId, model, options } = selection;
  if (instanceId !== 'antigravity' || !options?.length) return { selection };
  // Le nom de l’option dépend du catalogue de l’instance Antigravity, même pour un même modèle.
  const result = await rpc('tools/call', {name:'orchestrator_capabilities', arguments:{search:model}});
  const providers = result?.structuredContent?.providers;
  const provider = Array.isArray(providers) && providers.find(p => p.providerInstanceId === instanceId);
  const annonce = Array.isArray(provider?.models) && provider.models.find(m => m.id === model);
  if (result?.isError || !annonce) throw echec('Le modèle choisi est absent du catalogue T3. Le brouillon est conservé.', 't3-modele');
  const possible = (annonce.options || []).filter(o => ['thought_level','thinking_level'].includes(o.id));
  if (!possible.length) return {
    selection:{ instanceId, model },
    avertissement:'Ce modèle ne propose pas de réglage de l’effort dans T3. Il utilise sa valeur par défaut.',
  };
  const choix = options[0].value;
  for (const o of possible) {
    const v = o.values?.find(x => typeof x === 'string' && x.toLowerCase() === choix);
    if (v !== undefined) return { selection:{ instanceId, model, options:[{id:o.id,value:v}] } };
  }
  throw echec('Cet effort n’est pas proposé par T3 pour ce modèle. Choisis un autre niveau. Le brouillon est conservé.', 't3-modele');
}

export async function lancerDansAtelier({ serveur, port, commande, transport = fetch, verifier, projectId, title, prompt, modelSelection,
  identite = () => identiteServeurT3({ ...t3Config(), port, serveur }) }) {
  // Pas d’adresse dérivée de la requête HTTP, de redirection ou d'agent distant.
  if (!Number.isInteger(port) || serveur !== 'http://127.0.0.1:' + port || !validId(projectId)) {
    throw echec('Le projet et l’adresse locale de T3 doivent être vérifiés avant le lancement.');
  }
  if (!prompt?.trim() || prompt.length > 120000) throw echec('Vérifie la longueur de la demande avec son contexte (120 000 caractères maximum).');
  const instance = identite();
  const memeServeur = () => !!instance && instance === identite();
  const indisponible = () => echec('Serveur T3 local non vérifié ou remplacé. Vérifie l’Atelier avant de réessayer.', 't3-destination');
  if (!instance) throw indisponible();
  const endpoint = serveur + '/mcp';
  let issued, session, version, demandeTransmise = false;
  const headers = () => ({
    'Content-Type':'application/json', Accept:'application/json, text/event-stream',
    Authorization:'Bearer ' + issued.token,
    ...(session ? {'mcp-session-id':session} : {}),
    ...(version ? {'mcp-protocol-version':version} : {}),
  });
  async function rpc(method, params) {
    if (!memeServeur()) throw indisponible();
    const id = method === 'notifications/initialized' ? undefined : randomUUID();
    const res = await transport(endpoint, {
      method:'POST', headers:headers(), redirect:'error', signal:AbortSignal.timeout(method === 'tools/call' ? 30000 : 8000),
      body:JSON.stringify({jsonrpc:'2.0', id, method, params}),
    });
    const next = res.headers.get('mcp-session-id');
    if (next && (next.length > 512 || (session && session !== next))) throw echec('La session T3 a changé.');
    if (next) session = next;
    return lireReponse(res,id);
  }
  try {
    // Une session bearer "mcp-client" sans plafond explicite est supervisée
    // par EnvironmentAuth.authenticateMcpClient dans cette version de T3.
    issued = JSON.parse(await commande(['auth','session','issue','--subject','mcp-client',
      '--scope',scopes[0],'--scope',scopes[1],'--label','NEXUS · Atelier','--ttl','2m','--json']));
    if (!validId(issued?.sessionId) || issued.method !== 'bearer-access-token' || issued.subject !== 'mcp-client'
      || !Array.isArray(issued.scopes) || issued.scopes.length !== scopes.length || !scopes.every(s => issued.scopes.includes(s))
      || typeof issued.token !== 'string' || !issued.token || /[\s\0]/.test(issued.token)) throw echec('Session T3 refusée.');
    const init = await rpc('initialize',{protocolVersion:protocol, capabilities:{}, clientInfo:{name:'nexus-atelier',version:'1.30.0'}});
    if (init?.protocolVersion !== protocol || !init.capabilities?.tools) throw echec('Protocole T3 différent.');
    version = protocol;
    await rpc('notifications/initialized');
    const { selection, avertissement } = await modeleDeclare(rpc, modelSelection);
    // Dernière vérification juste avant la commande qui peut démarrer une IA.
    if (!await verifier()) throw echec('Le projet, ses droits ou l’environnement T3 ont changé. Vérifie le brouillon.', 't3-destination');
    demandeTransmise = true;
    const result = await rpc('tools/call',{name:'t3_thread_launch',arguments:{
      clientRequestId:randomUUID(), projectId, title, message:prompt, modelSelection:selection,
      runtimeMode:'approval-required', workspaceStrategy:{type:'root'}, generateTitle:true,
    }});
    const r = result?.structuredContent;
    if (result?.isError || !validId(r?.threadId) || r.projectId !== projectId || !tourT3(r.runId, r.threadId)) throw echec('Lancement non confirmé.');
    return {threadId:r.threadId, runId:r.runId, ...(avertissement ? {avertissement} : {})};
  } catch (e) {
    if (['t3-destination','t3-modele'].includes(e?.code)) throw e;
    // Aucune reprise automatique. Ne jamais afficher un corps de réponse ou la commande d’authentification.
    if (demandeTransmise) throw echec('Lancement non confirmé. Vérifie les fils de T3 avant de réessayer. Le brouillon est conservé.', 't3-incertain');
    throw echec('Impossible de préparer une session T3 avec demandes d’accord. Aucun fil lancé. Le brouillon est conservé.');
  } finally {
    if (session && memeServeur()) {
      try {
        const res = await transport(endpoint,{method:'DELETE',headers:headers(),redirect:'error',signal:AbortSignal.timeout(2500)});
        await res.body?.cancel();
      } catch { /* révocation indépendante ci-dessous */ }
    }
    if (validId(issued?.sessionId)) {
      try { await commande(['auth','session','revoke',issued.sessionId],{timeoutMs:5000}); }
      catch { /* la session éphémère expire aussi côté T3 */ }
    }
  }
}
