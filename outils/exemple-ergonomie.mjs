// Jeu d'essai autonome. Aucun appel de fournisseur, d'inventaire réseau ou de machine distante.
import { join, resolve } from 'node:path';

export const dossiersExemple = ['Observatoire','Jardin'];

export function projetsExemple(dir) {
  return [
    {id:'rivage', name:'Rivage', path:join(dir,'Projet'), tag:'Lecture', description:'Quartier des bibliothèques · exemple fictif'},
    {id:'soleil', name:'Observatoire de la côte et suivi des bénévoles', path:join(dir,dossiersExemple[0]), tag:'Études', description:'Recenser les observations du littoral'},
    {id:'jardin', name:'Jardin partagé', path:join(dir,dossiersExemple[1]), tag:'Vie locale', description:'Organiser les ateliers du samedi'},
  ];
}

export const notesExemple = [
  ['Bilan du pilote','Les quatre permanences ont accueilli 200 personnes. Voir [[Budget 2027]].'],
  ['Budget 2027','La proposition s’élève à 1 800 €. Voir [[Bilan du pilote]].'],
  ['Agenda des ateliers','La prochaine réunion concerne le [[Budget 2027]].'],
];

export async function ajouterNotes(bindings, coffre) {
  if (resolve(bindings.vault) !== resolve(coffre)) throw Error('Coffre inattendu. Vérifie le dossier de démonstration.');
  const ctx = await bindings.context('rivage');
  const { files, incomplete } = await bindings.disk.scan(ctx);
  if (incomplete) throw Error('Le coffre de démonstration est incomplet.');
  for (const [title,text] of notesExemple) {
    if (!files.some(f=>f.file === title+'.md')) await bindings.disk.create(ctx,{ title, text });
  }
}

export function historiqueExemple() {
  const mois = ['janvier','février','mars','avril','mai','juin','juillet','août','septembre','octobre','novembre','décembre'];
  const themes = ['Semis','Entretien des parcelles','Récolte','Permanences','Arrosage','Compost'];
  const demande = (id,title,projectId,jour,texte) => ({
    id, title, projectId, kind:'mission', createdAt:jour.toISOString(), status:'success', durationMs:3000,
    finishedAt:new Date(+jour+3000).toISOString(), prompt:'Préparer une synthèse · '+title,
    entries:[{status:'success',label:'Exemple',agent:'agy',stdout:texte,stderr:'',displayCommand:'Simulation locale'}],
  });
  const demandes = Array.from({length:39},(_,i)=>{
    const date = new Date(Date.UTC(2025,9,25-7*i,12));
    const titre = themes[i%themes.length]+' · '+date.getUTCDate()+' '+mois[date.getUTCMonth()];
    return demande('exemple-'+i,titre,'jardin',date,'Séance du jardin partagé. Compte rendu de démonstration n° '+(39-i)+'.');
  });
  const archive = demande('bilan-littoral','Évaluation trimestrielle','soleil',new Date('2024-12-19T13:00:00Z'),
    'Les bénévoles ont répertorié 14 sites. La prochaine étape est de valider la carte avec les associations locales.');
  return { demandes, archive };
}

export function donneesServices() {
  return {
    '/api/images':{images:[],favoris:[],total:0,config:{ready:false,formats:[],loras:[],modeles:[]},job:null,last:null},
    '/api/images/carte':{available:false,ok:false,processes:[]},
    '/api/images/ia-locale':{available:false,models:[]},
    '/api/tailscale/peers':{available:false,peers:[]},
    '/api/lots':{lots:[],counts:{tous:0},total:0,available:false,root:'Exemple'},
    '/api/mise-a-jour':{etat:'inactif'},
  };
}

export async function servicesExemple() {
  const { buildQueueView } = await import('../server/home.mjs');
  const file = await buildQueueView();
  const maintenant = new Date().toISOString();
  file.fonds = {enCours:[],derniers:[{label:'Suivi du jardin · exemple',projectId:'jardin',
    id:'fond-1700000000000-abcdef',status:'success',startedAt:maintenant,finishedAt:maintenant,dureeMs:3800}]};
  const donnees = donneesServices();
  donnees['/api/queue'] = file;
  return (method,route) => {
    if (method !== 'GET') return null;
    if (Object.hasOwn(donnees,route)) return {status:200,body:donnees[route]};
    if (/^\/api\/projects\/(rivage|soleil|jardin)\/(state|etats|snapshots|actions|pistes)$/.test(route)) return {local:true};
    return null;
  };
}
