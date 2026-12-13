#!/usr/bin/env node
/**
 * Pont d'autorisation (piste 1) : petit serveur MCP lancé par Claude (`--mcp-config`), qui reçoit ses
 * demandes de permission (`--permission-prompt-tool mcp__nexusperm__demander`) et les transmet à NEXUS,
 * puis attend ta décision dans la page. Aucune dépendance. Variables : NEXUS_PERM_URL, NEXUS_PERM_TOKEN.
 * Toute panne (NEXUS injoignable, jeton refusé) = refus : jamais d'autorisation par défaut.
 */
import readline from 'node:readline';
import { permissionToolResult } from './permissions.mjs';

const BASE = String(process.env.NEXUS_PERM_URL || '').replace(/\/+$/, '');
const TOKEN = String(process.env.NEXUS_PERM_TOKEN || '');
const MAX_TOTAL_MS = 11 * 60 * 1000;

const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);

async function post(path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function ask(args) {
  const input = args?.input && typeof args.input === 'object' ? args.input : {};
  try {
    if (!BASE || !TOKEN) throw new Error('pont mal configuré');
    const { id } = await post('/api/permissions/request', { token: TOKEN, tool_name: String(args?.tool_name || ''), input });
    const start = Date.now();
    while (Date.now() - start < MAX_TOTAL_MS) {
      const d = await post(`/api/permissions/${encodeURIComponent(id)}/wait`, { token: TOKEN });
      if (d.status && d.status !== 'pending') return permissionToolResult(d.status, input, d.message);
    }
    return permissionToolResult('deny', input, 'Pas de réponse de l’utilisateur : refusé.');
  } catch (err) {
    return permissionToolResult('deny', input, `Autorisation impossible à obtenir (NEXUS : ${err.message}) : refusé.`);
  }
}

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = msg;
  if (method === 'initialize') {
    send({ jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'nexusperm', version: '1.0.0' } } });
  } else if (method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        tools: [{
          name: 'demander',
          description: 'Demande à l’utilisateur, dans NEXUS, l’autorisation d’utiliser un outil (commande, téléchargement, modification).',
          inputSchema: {
            type: 'object',
            properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } },
            required: ['tool_name', 'input'],
          },
        }],
      },
    });
  } else if (method === 'tools/call') {
    if (params?.name !== 'demander') {
      send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Outil inconnu.' } });
      return;
    }
    const result = await ask(params.arguments);
    send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(result) }] } });
  } else if (method === 'ping') {
    send({ jsonrpc: '2.0', id, result: {} });
  } else if (id !== undefined) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Méthode inconnue.' } });
  }
});
