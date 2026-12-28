/**
 * Agent ACP factice du banc d'essai T3. Aucune IA, aucun réseau, aucun fichier écrit.
 * T3 le lance comme une commande locale. Le texte reçu choisit le comportement :
 *   [accord]   demande une permission puis répond selon la décision
 *   [question] pose une question à deux choix puis répond avec le choix reçu
 *   [lent N]   répond après N secondes (interruptible)
 *   [echec]    termine le tour en erreur
 *   [long N]   répond avec N kilo-octets de texte
 *   sinon      répond « Réponse factice » avec un rappel de la dernière ligne de la demande
 */
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';

const sessions = new Map();
const attentes = new Map();
let suivant = 1;
const ecrire = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
const dire = (sessionId, text) => ecrire({
  method: 'session/update',
  params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } },
});
const demander = (method, params) => new Promise((resolve) => {
  const id = suivant++;
  attentes.set(id, resolve);
  ecrire({ id, method, params });
});

async function tour({ sessionId, prompt }) {
  const s = sessions.get(sessionId) || {};
  sessions.set(sessionId, s);
  s.annule = false;
  const texte = (prompt || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  if (/\[echec\]/.test(texte)) throw Object.assign(new Error('Échec factice demandé.'), { code: -32000 });
  const lent = texte.match(/\[lent (\d+)\]/);
  if (lent) {
    const fin = Date.now() + Number(lent[1]) * 1000;
    while (Date.now() < fin && !s.annule) await new Promise((r) => setTimeout(r, 100));
    if (s.annule) return { stopReason: 'cancelled' };
  }
  if (/\[accord\]/.test(texte)) {
    const toolCallId = 'outil-' + randomUUID();
    ecrire({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId, title: 'echo banc', kind: 'execute', status: 'pending', rawInput: { command: 'echo banc' } } } });
    const r = await demander('session/request_permission', {
      sessionId,
      toolCall: { toolCallId, title: 'echo banc', kind: 'execute', status: 'pending', rawInput: { command: 'echo banc' } },
      options: [
        { optionId: 'oui', name: 'Autoriser une fois', kind: 'allow_once' },
        { optionId: 'non', name: 'Refuser', kind: 'reject_once' },
      ],
    });
    const oui = r?.outcome?.outcome === 'selected' && r.outcome.optionId === 'oui';
    ecrire({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId, status: oui ? 'completed' : 'failed' } } });
    if (s.annule) return { stopReason: 'cancelled' };
    dire(sessionId, oui ? 'Accord reçu.' : 'Accord refusé.');
    return { stopReason: 'end_turn' };
  }
  if (/\[question\]/.test(texte)) {
    const r = await demander('elicitation/create', {
      sessionId, mode: 'form', message: 'Quelle option choisir ?',
      requestedSchema: { type: 'object', required: ['choix'], properties: { choix: { type: 'string', title: 'Quelle option choisir ?', oneOf: [{ const: 'a', title: 'Option A' }, { const: 'b', title: 'Option B' }] } } },
    });
    if (s.annule) return { stopReason: 'cancelled' };
    dire(sessionId, 'Choix reçu : ' + (r?.content?.choix || r?.action || 'aucun'));
    return { stopReason: 'end_turn' };
  }
  const long = texte.match(/\[long (\d+)\]/);
  if (long) dire(sessionId, 'x'.repeat(Number(long[1]) * 1024));
  const derniere = texte.trim().split(/\r?\n/).at(-1).slice(0, 160);
  dire(sessionId, `Réponse factice, accentuée et complète. Demande lue : ${derniere}`);
  return { stopReason: 'end_turn' };
}

const methodes = {
  initialize: () => ({
    protocolVersion: 1,
    agentInfo: { name: 'agent-factice-nexus', version: '1.0.0' },
    agentCapabilities: { loadSession: true, promptCapabilities: { image: false, audio: false, embeddedContext: true } },
    authMethods: [],
  }),
  'session/new': () => { const sessionId = randomUUID(); sessions.set(sessionId, {}); return { sessionId }; },
  'session/load': ({ sessionId }) => { sessions.set(sessionId, {}); return {}; },
  'session/prompt': tour,
  'session/set_mode': () => ({}),
  'session/set_config_option': () => ({ configOptions: [] }),
};

createInterface({ input: process.stdin }).on('line', async (ligne) => {
  let m;
  try { m = JSON.parse(ligne); } catch { return; }
  if (!m.method) { attentes.get(m.id)?.(m.result); attentes.delete(m.id); return; }
  if (m.method === 'session/cancel') { const s = sessions.get(m.params?.sessionId); if (s) s.annule = true; return; }
  if (m.id === undefined) return;
  const f = methodes[m.method];
  if (!f) { ecrire({ id: m.id, error: { code: -32601, message: 'Méthode non prise en charge par l’agent factice.' } }); return; }
  try { ecrire({ id: m.id, result: await f(m.params || {}) }); }
  catch (e) { ecrire({ id: m.id, error: { code: e.code || -32603, message: e.message } }); }
}).on('close', () => process.exit(0));
