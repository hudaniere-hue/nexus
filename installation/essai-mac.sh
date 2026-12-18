#!/bin/bash
# Machine éphémère de validation. Pas de compte, de modèle ou de données personnelles.
set -euo pipefail
[[ "$(uname)" = Darwin && "${GITHUB_ACTIONS:-}" = true ]] || exit 2
export NEXUS_DATA_DIR="$RUNNER_TEMP/Données démo" NEXUS_PORT=46271
export NEXUS_NO_QUOTA=1 NEXUS_NO_MAJ_CHECK=1 NEXUS_NO_DRIVE_WATCH=1
export NEXUS_OLLAMA_URL=http://127.0.0.1:46272
export NEXUS_T3_PORT=46273 NEXUS_T3_RELAIS_PORT=46274
unset T3CODE_HOME NEXUS_T3_CLI
mkdir -p "$NEXUS_DATA_DIR"
node installation/diagnostic.mjs
pid=
stop() {
  if [[ -n "$pid" ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" || true
    pid=
  fi
}
trap stop EXIT
launch() {
  ./Lancer-NEXUS.command --sans-navigateur &
  pid=$!
  for _ in {1..50}; do
    kill -0 "$pid"
    if curl -sf "http://127.0.0.1:$NEXUS_PORT/api/health" | grep -q -- '-mac[.]'; then return; fi
    sleep 1
  done
  return 1
}
launch
node installation/verifier.mjs --port "$NEXUS_PORT"
./Lancer-NEXUS.command --sans-navigateur
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const root = process.env.RUNNER_TEMP + "/Coffre d'essai été";
await fs.mkdir(root, {recursive:true});
await fs.writeFile(root + '/Note.md', 'Essai de mémoire');
const base = 'http://127.0.0.1:' + process.env.NEXUS_PORT;
const request = async (url, body, method = 'POST') => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.ok(r.ok, url + ' : ' + r.status);
  return r.json();
};
const project = await request('/api/projects', { name:'Coffre été', path:root, editPolicy:'none' });
assert.equal(project.editPolicy, 'none');
await request('/api/projects/' + project.id + '/state', { etat: 'Reprise confirmée' }, 'PUT');
await request('/api/projects/' + project.id + '/journal', { author:'Essai', text:'Note de test confirmée' });
const foreign = await fetch(base + '/api/state', { headers: {Origin:'https://example.invalid'} });
assert.equal(foreign.status,403);
const dialog = await fetch(base + '/api/mac/choisir-dossier', {
  method:'POST', headers: { 'Content-Type': 'application/json' }
});
assert.equal(dialog.status,403); // un outil sans origine de page ne peut ouvrir le sélecteur
const { chooseMacFolder } = await import('./server/bureau.mjs');
const { execFileSync } = await import('node:child_process');
await chooseMacFolder({local:true, execute:async (_exe, args) => {
  execFileSync('/usr/bin/osacompile', ['-o',process.env.RUNNER_TEMP + '/selecteur.scpt',...args]);
  return {stdout:''};
}});
JS
stop
launch
node outils/nexus.mjs ici --dossier "$RUNNER_TEMP/Coffre d'essai été" | grep -F 'Reprise confirmée'
node outils/nexus.mjs ici --dossier "$RUNNER_TEMP/Coffre d'essai été" | grep -F 'Note de test confirmée'
stop
node installation/installer-t3.mjs --oui
node installation/installer-t3.mjs --oui # relancer sans retélécharger ni écraser
launch
if ! node installation/verifier.mjs --port "$NEXUS_PORT"; then
  node --input-type=module <<'JS'
import fs from 'node:fs/promises';
const stats = await (await fetch('http://127.0.0.1:46271/api/t3/etat')).json();
console.error('Atelier', stats.garde?.etat, 'relances', stats.garde?.relances, 'relais', stats.relaisOk);
const log = process.env.NEXUS_DATA_DIR + '/logs/t3-' + new Date().toISOString().slice(0, 10) + '.err.log';
const trace = await fs.readFile(log, 'utf8').catch(() => '');
const codes = ['ENOENT', 'EACCES', 'EADDRINUSE', 'MODULE_NOT_FOUND', 'dlopen', 'Library not loaded',
  'not found', 'Bun', 'SQLite', 'unknown option', 'missing', 'permission', 'failed', 'panic'];
console.error('Codes reconnus', codes.filter(c => trace.toLowerCase().includes(c.toLowerCase())));
// Ne jamais consigner la sortie brute, qui pourrait contenir un jeton de démarrage.
JS
  exit 1
fi
curl -sf "http://127.0.0.1:$NEXUS_PORT/api/t3/etat" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const t=JSON.parse(s);if(!t.configure||!t.serveurOk||!t.relaisOk)process.exit(1)})"
stop
