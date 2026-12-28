// Double du contrat MCP de T3 0.1.16. Zéro lancement d’IA, zéro accès à T3.
export function simulationAtelier(lancer, journal = [], options = [{ id:'thought_level',values:['low','medium','high','xhigh','max'] }]) {
  const session = {sessionId:'session-test',subject:'mcp-client',method:'bearer-access-token',
    scopes:['orchestration:read','orchestration:operate'],token:'test-local-seulement'};
  const runner = async args => {
    journal.push(args);
    if (args.join(' ') === 'auth session revoke session-test') return '';
    if (args.slice(0,3).join(' ') !== 'auth session issue') throw Error('Commande inattendue');
    return JSON.stringify(session);
  };
  const transport = async (endpoint,{method,headers,body}) => {
    if (headers.Authorization !== 'Bearer ' + session.token) throw Error('Session non simulée');
    if (method === 'DELETE') { journal.push('fin'); return new Response(null,{status:204}); }
    const msg = JSON.parse(body);
    journal.push(msg.method);
    const ok = result => Response.json({jsonrpc:'2.0', id:msg.id,result},{headers:{'mcp-session-id':'test'}});
    if (msg.method === 'initialize') return ok({protocolVersion:msg.params.protocolVersion,capabilities:{tools:{}}});
    if (msg.method === 'notifications/initialized') return new Response(null,{status:202});
    if (msg.method === 'tools/call' && msg.params.name === 'orchestrator_capabilities') {
      return ok({structuredContent:{providers:[{providerInstanceId:'antigravity',models:[{id:msg.params.arguments.search,options}]}]}});
    }
    if (msg.method !== 'tools/call' || msg.params.name !== 't3_thread_launch') throw Error('Action inattendue');
    const data = msg.params.arguments;
    const result = await lancer(data);
    return ok({structuredContent:{projectId:data.projectId,runId:'run-test',...result}});
  };
  return {runner,transport};
}
