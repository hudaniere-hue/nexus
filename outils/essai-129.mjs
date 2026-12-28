// Démo facultative. Ce point d’entrée lance une instance locale avec ses propres données.
// Rien n’est amorcé par npm start, ni ajouté au projet de la personne.
import fs from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import os from 'node:os';
import { once } from 'node:events';
import { projetsExemple, dossiersExemple, ajouterNotes, historiqueExemple, servicesExemple } from './exemple-ergonomie.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const projet = 'rivage';
const fil = 'fil-rivage';
const titre = 'Le samedi à la médiathèque';
const exemples = {
  '/api/t3/etat': { configure:false, disponible:false },
  '/api/t3/fils': [],
  '/api/gdrive': { available:false, folders:[] },
  '/api/permissions': [],
  '/api/quota': {},
};

function filtrer(method, pathname) {
  if (method === 'GET') {
    if (Object.hasOwn(exemples, pathname)) return { status:200, body:exemples[pathname] };
    if (/^\/api\/(health|state|home|stats\/durees|threads(?:\/[\w-]+)?|history|runs(?:\/[\w-]+)?|projects(?:\/[\w-]+(?:\/(?:context|documents|etat|journal|fiche|obsidian))?)?|notes\/(?:configuration|boite|media\/[\w-]+\/[\w.-]+))$/.test(pathname)) return;
  }
  if (/^\/api\/apercus(?:\/|$)/.test(pathname)) return;
  if (method === 'POST' && /^\/api\/(notes\/(?:fiche-decision|archiver|attribuer|memoire|decision)|projects\/rivage\/obsidian|runs\/[\w-]+\/export)$/.test(pathname)) return;
  return { status:403, body:{ error:'Cette fonction est désactivée dans la démo locale de Livrables.' } };
}

function rapport(revu) {
  const tableau = revu ? [32,48,57,63] : [32,48,57];
  const budget = revu ? '1 800 €' : '1 500 €';
  return [
    '# Une ouverture le samedi matin',
    'La médiathèque du quartier teste une permanence de **9 h à 13 h**. Les familles peuvent emprunter des livres et participer à un atelier de lecture.',
    '## Bilan du pilote',
    revu ? 'Sur quatre samedis, **200 visites** ont été enregistrées. La dernière permanence a accueilli presque deux fois plus de monde que la première.'
      : 'Sur trois samedis, **137 visites** ont été enregistrées.',
    ['```chart', JSON.stringify({
      type:'bar', data:{ labels:tableau.map((_,i) => 'Samedi '+(i+1)),
        datasets:[{ label:'Visites', data:tableau, backgroundColor:'#297e85',borderRadius:6 }] },
      options:{ plugins:{legend:{display:false}}, scales:{y:{beginAtZero:true}} },
    }), '```'].join('\n'),
    '## Proposition',
    '| Poste | Hypothèse |\n| --- | --- |\n| Durée | '+(revu ? '6 semaines' : '4 semaines')+' |\n| Équipe | 2 personnes |\n| Budget | '+budget+' |',
    '## Décision à prendre',
    'Confirmer le budget et choisir la date du premier atelier. Le prochain bilan distinguera les visites libres des inscriptions.',
    '*Exemple fictif, fourni pour essayer NEXUS.*',
  ].join('\n\n');
}

async function peupler(dir, port, ergonomie) {
  const { getStoredProjects, saveProjects, getRuns, saveRuns, appendArchive, getRunById } = await import('../server/store.mjs');
  const { createApercu, listApercus, addApercuNote } = await import('../server/apercus.mjs');
  const { readThread, addThread } = await import('../server/thread-store.mjs');
  const { createBindings } = await import('../server/liaisons-notes.mjs');
  const chemin = join(dir,'Projet');
  const vault = join(dir,'Coffre');
  const existants = await getStoredProjects();
  const attendus = ergonomie ? projetsExemple(dir) :
    [{ id:projet, name:'Rivage', path:chemin, description:'Quartier des bibliothèques · exemple fictif' }];
  if (existants.length === 1 && existants[0].id === 'nexus-ia') {
    await saveProjects(attendus);
  } else if (existants.length !== attendus.length || attendus.some(p=>!existants.some(e=>e.id===p.id && e.path===p.path && (!e.nodeId || e.nodeId==='local')))) {
    throw Error('Cet espace contient un autre projet. La démo ne le modifiera pas.');
  }
  const bindings = createBindings(port);
  try {
    if (!await bindings.load()) await bindings.connect({ projectId:projet, vault, revision:0 });
    if (ergonomie) await ajouterNotes(bindings, vault);
  } finally { await bindings.close(); }
  const { apercus } = await listApercus({ projectId:projet, threadId:fil });
  if (ergonomie) {
    const {demandes,archive} = historiqueExemple();
    if (!await getRunById(archive.id)) await appendArchive('runs',[archive]);
    const runs = await getRuns();
    if (!runs.some(r=>r.id===demandes[0].id)) await saveRuns(runs.concat(demandes));
  }
  if (apercus.length) return apercus[0].id;
  const now = new Date().toISOString();
  const messages = [false,true].map((revu,i) => ({
    id:'rep-'+i, author:'a', runId:'essai-'+i, status:'success', text:rapport(revu), at:now,
  }));
  const participants = { a:{agent:'claude', nodeId:'local', cwd:chemin} };
  if (!await readThread(fil)) await addThread({
    id:fil, projectId:projet, title:titre, createdAt:now, updatedAt:now, seenAt:now, status:'idle',
    participants, sessions:{a:{started:false}}, auto:{active:false,remaining:0,used:0}, messages,
  });
  const autres = await getRuns();
  if (!autres.some(r=>r.id===messages[0].runId)) await saveRuns(messages.map(m => ({
    id:m.runId, kind:'thread', threadId:fil, messageId:m.id, threadSlot:'a', status:'success', projectId:projet,
    title:titre, createdAt:now, startedAt:now, finishedAt:now, prompt:'Rédiger le bilan du pilote.',
    entries:[{slot:'A', agent:'claude', status:'success', label:'Exemple', displayCommand:'Données fictives', stdout:m.text, stderr:''}],
  })).reverse().concat(autres));
  const publier = (m, parentId) => createApercu({
    projectId:projet, titre, auteur:'Exemple', contenu:m.text, format:'markdown', epingle:true, parentId,
    origin:{ kind:'nexus', threadId:fil, messageId:m.id, runId:m.runId, slot:'A' },
  });
  const a = await publier(messages[0]);
  await addApercuNote(a.id,{ texte:'Préciser si le budget inclut les heures supplémentaires.', extrait:'Confirmer le budget', auteur:'Équipe' });
  return (await publier(messages[1],a.id)).id;
}

// Le coffre ne peut pas se trouver sous ROOT_DIR. Deux copies voisines
// doivent aussi pouvoir utiliser deux jeux de données indépendants.
export function dossierEssai(code = root, ergonomie = false) {
  return resolve(code) + (ergonomie ? '.essai-ergonomie-129' : '.essai-129');
}

async function preparerDossier(dir, ergonomie) {
  const marque = join(dir,'.nexus-essai-129');
  const contenu = ergonomie ? 'NEXUS 1.29 · démonstration d’ergonomie\n' : 'NEXUS 1.29 · espace de démonstration\n';
  const refuse = () => Error('La démo nécessite un dossier dédié, sans redirection. Vérifie ' + dir);
  await fs.mkdir(dir,{recursive:true});
  const dossier = await fs.lstat(dir);
  if (!dossier.isDirectory() || dossier.isSymbolicLink()) throw refuse();
  const existants = await fs.readdir(dir);
  if (!existants.length) {
    await fs.writeFile(marque,contenu,{flag:'wx'});
  } else {
    if (!existants.includes('.nexus-essai-129')) throw refuse();
    const info = await fs.lstat(marque);
    if (!info.isFile() || info.isSymbolicLink() || info.size !== Buffer.byteLength(contenu) ||
      await fs.readFile(marque,'utf8') !== contenu) throw refuse();
  }
  for (const nom of ['Profil','Donnees','Projet','Coffre',...(ergonomie ? dossiersExemple : [])]) {
    const chemin = join(dir,nom);
    await fs.mkdir(chemin,{recursive:true});
    const st = await fs.lstat(chemin);
    if (!st.isDirectory() || st.isSymbolicLink()) throw refuse();
  }
}

export async function demarrerEssai({ ergonomie = false, dir = dossierEssai(root,ergonomie), port = ergonomie ? 56238 : 56237 } = {}) {
  await preparerDossier(dir,ergonomie);
  const home = join(dir,'Profil');
  Object.assign(process.env,{
    HOME:home, USERPROFILE:home, APPDATA:home, LOCALAPPDATA:home, XDG_CONFIG_HOME:home,
    NEXUS_DATA_DIR:join(dir,'Donnees'), NEXUS_PORT:String(port), T3CODE_HOME:'', NEXUS_T3_CLI:'',
    NEXUS_NO_QUOTA:'1', NEXUS_NO_DRIVE_WATCH:'1', NEXUS_NO_MAJ_CHECK:'1', NEXUS_NO_DOT:'1', NEXUS_NO_VEILLEUR:'1',
  });
  const { createNexusServer } = await import('../server/index.mjs');
  const { getConfiguredPort, HOST } = await import('../server/config.mjs');
  const n = getConfiguredPort();
  if (n === 4242) throw Error('Le port habituel de NEXUS est réservé.');
  const tools = Object.fromEntries(['agy','claude','codex','git','ssh','python'].map(k=>[k,{available:false,version:'Démo locale'}]));
  tools.node = { available:true, version:process.version };
  const env = { essai:true, host:'Exemple', platform:os.platform(), cores:os.cpus().length, totalMemGB:Math.round(os.totalmem()/2**30), tools };
  let exemplesLocaux;
  const server = await createNexusServer({essai:{env,filtrer(method,pathname) {
    const reponse = exemplesLocaux?.(method,pathname);
    if (reponse?.local) return;
    return reponse || filtrer(method,pathname);
  }}});
  try {
    const id = await peupler(dir,n,ergonomie);
    if (ergonomie) exemplesLocaux = await servicesExemple();
    server.listen(n,HOST);
    await once(server,'listening');
    return { server, url:'http://'+HOST+':'+n+'/#/'+(ergonomie ? 'demande/rivage' : 'livrables/'+id) };
  } catch (e) {
    server.close();
    throw e;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const ergonomie = process.argv.includes('--ergonomie');
  const port = process.argv.slice(2).find(arg=>!arg.startsWith('--')) || (ergonomie ? 56238 : 56237);
  try {
    const {url} = await demarrerEssai({port,ergonomie});
    if (process.platform === 'win32' && process.argv.includes('--ouvrir')) {
      const {execFile} = await import('node:child_process');
      // L'adresse est composée uniquement de la boucle locale, du port validé et de l'identifiant créé.
      execFile('explorer.exe',[url],{windowsHide:true},()=>{});
    }
    console.log('\nNEXUS 1.29 · Démo locale sans appel IA\n\n  '+url+'\n\nDossier de démonstration · '+dossierEssai(root,ergonomie)+'\n'+
      (ergonomie ? 'Essaie un brouillon par projet ou cherche « évaluation » dans Historique.' : 'Ouvre le lien, puis choisis Comparer.')+' Ctrl+C pour arrêter.\n');
  } catch (e) {
    console.error(e.code === 'EADDRINUSE' ? (ergonomie ? 'Port occupé. Essaie npm run essai -- 56239 --ergonomie' : 'Port occupé. Essaie npm run essai -- 56238') : e.message);
    process.exitCode = 1;
  }
}
