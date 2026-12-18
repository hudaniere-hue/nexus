/**
 * Vérifie un NEXUS lancé, de bout en bout, sans appeler d'IA (aucun quota).
 *   node installation/verifier.mjs [--port 4242]
 * N'affiche jamais les images ni leurs descriptions.
 */
import { lireJson, option } from './outils-communs.mjs';

const base = `http://127.0.0.1:${Number(option('port', '4242')) || 4242}`;
let fautes = 0;
const dire = (ok, t) => { if (ok === false) fautes++; console.log(`${ok === null ? '  --  ' : ok ? '  OK  ' : 'ÉCHEC '}  ${t}`); };

const sante = await lireJson(`${base}/api/health`, 5000);
dire(Boolean(sante?.ok), sante ? `NEXUS répond (version ${sante.version || '?'})` : `NEXUS ne répond pas sur ${base} : relance NEXUS`);
if (sante) {
  const etat = await lireJson(`${base}/api/state`, 30000);
  const o = etat?.env?.tools || {};
  const dot = await lireJson(`${base}/api/dot/status`, 5000);
  const codexDot = Boolean(o.codex?.available && dot?.enabled && dot.allowed);
  dire(o.claude?.available || o.agy?.available || codexDot ? true : (sante.version?.includes('-mac.') ? null : false), `IA : Claude Code ${o.claude?.available ? 'présent' : 'absent'}, Antigravity ${o.agy?.available ? 'présent' : 'absent'}, Codex ${o.codex?.available ? 'présent' : 'absent'}`);
  dire(dot?.enabled ? Boolean(dot.allowed) : dot ? null : false,
    `Dot · ${dot?.enabled ? (dot.allowed ? 'service disponible' : 'accès refusé') : dot ? 'désactivé' : 'sans réponse'} (compte et voix non testés)`);
  for (const f of ['/', '/js/app.mjs', '/css/nexus.css', '/js/dot/ui.mjs', '/css/dot.css']) {
    const r = await fetch(base + f).catch(() => null);
    dire(Boolean(r?.ok), `Page ${f}`);
  }
  let t3 = await lireJson(`${base}/api/t3/etat`, 8000);
  // T3 met jusqu'à une minute à s'ouvrir la première fois.
  for (let i = 0; i < 20 && t3?.configure && !t3.serveurOk; i++) { await new Promise((r) => setTimeout(r, 3000)); t3 = await lireJson(`${base}/api/t3/etat`, 8000); }
  if (!t3?.configure) dire(null, 'Atelier T3 : pas installé (facultatif)');
  else dire(Boolean(t3.serveurOk && t3.relaisOk), `Atelier T3 : ${t3.serveurOk && t3.relaisOk ? 'prêt' : 'ne répond pas'}`);
  const ol = await lireJson(`${base}/api/images/ia-locale`, 8000);
  dire(ol?.available && ol.models?.length ? true : null, `IA locale : ${ol?.available ? `${ol.models?.length || 0} modèle(s), par défaut ${ol.suggested || 'aucun'}` : 'Ollama pas ouvert (facultatif)'}`);
  const im = await lireJson(`${base}/api/images?limit=1`, 15000);
  dire(im?.config?.ready ? true : null, `Images : ${im?.config?.ready ? `${im.moteurs.length} recette(s) de création` : im?.config?.reason || 'pas de réponse'}`);
}
console.log(fautes ? `\n${fautes} point(s) à corriger.` : '\nLes contrôles locaux ont réussi.');
process.exitCode = fautes ? 1 : 0;
