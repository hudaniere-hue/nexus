/**
 * Relie le veilleur à NEXUS : lecture des agents et routes /api/veilleur/, réservées à ce Mac.
 * Exception : /api/veilleur/mobile/, ouvert aussi au téléphone du propriétaire par Tailscale (identité déjà vérifiée
 * par checkRequestOrigin). Il voit projet, agent, titre et situation, sans extrait, et ne crée pas de suivi libre.
 */
import path from 'node:path';
import { getDataPaths } from './config.mjs';
import { getProjects, writeJsonAtomic } from './store.mjs';
import { activity } from './dot/context.mjs';
import { lire as lireFil } from './t3.mjs';
import { gpuStatus } from './images.mjs';
import { localNotes } from './notes.mjs';
import { creerVeilleur, notifier, relever } from './veilleur.mjs';
import { alertesMobiles } from './veilleur-mobile.mjs';
import { creerPages } from './veilleur-pages.mjs';
import { creerVeille } from './veilleur-veille.mjs';
import { extensions } from './dot/extensions.mjs';

export function veilleurHote({ sendJson, sendError, readBodyJson, prive, courrier, actif = () => false, reponses = () => false }, options = {}) {
  const { dataDir } = getDataPaths();
  let minuteur;
  const telephone = alertesMobiles({
    fichier: path.join(dataDir, '.local', 'veilleur', 'mobile.json'),
    ecrire: writeJsonAtomic,
    charger: () => extensions(dataDir).load('web-push'),
    ...options.telephone,
  });
  const veilleur = creerVeilleur({
    fichier: path.join(dataDir, '.local', 'veilleur', 'etat.json'),
    pousser: telephone.pousser,
    // Seulement pour le serveur réel : un essai ne lit jamais les vrais mails.
    courrier: async () => (minuteur && courrier ? courrier() : null),
    ecrire: writeJsonAtomic,
    prive,
    async lire() {
      const [a, projets] = await Promise.all([activity('', { force: true }), getProjects()]);
      return { lignes: relever(a, projets), t3: !a.configured || !!a.available };
    },
    async message(e) {
      if (e.source !== 'T3') return '';
      const { messages } = await lireFil(e.fil);
      return messages.filter((m) => m.role === 'assistant' && m.runId === e.tour && typeof m.text === 'string').at(-1)?.text || '';
    },
    jeu: async () => {
      const g = await gpuStatus();
      return typeof g?.jeu === 'boolean' ? g.jeu : null;
    },
    notifier,
    ...options.veilleur,
  });
  const veille = creerVeille({
    fichier: path.join(dataDir, '.local', 'veilleur', 'veille.json'),
    ecrire: writeJsonAtomic,
    signaler: veilleur.signaler,
    ...options.veille,
  });
  const pages = creerPages({ fichier: path.join(dataDir, '.local', 'veilleur', 'pages.json'), ecrire: writeJsonAtomic, signaler: veilleur.signaler, ...options.pages });
  // Une seule liste et une seule annulation pour la personne : les pages surveillées ont un identifiant en « p ».
  const annuler = (b) => (/^p[0-9a-f]{7}$/.test(b.id) ? pages.arreter(b) : veilleur.annuler(b));
  // Une lecture par jour au plus. Démarre et s'arrête avec le veilleur.
  const demarrer = veilleur.demarrer;
  veilleur.demarrer = () => {
    demarrer();
    // L'un après l'autre et chacun pour soi : une panne de l'un n'arrête pas les autres.
    const tour = async () => {
      for (const [nom, x] of Object.entries({ Veille: veille, Pages: pages })) await x.tic().catch((e) => console.warn(`[${nom}]`, e.message));
    };
    minuteur ??= setInterval(tour, 60000);
    minuteur.unref();
  };
  const fermer = veilleur.fermer;
  veilleur.fermer = () => { clearInterval(minuteur); return fermer(); };
  const lectures = {
    veille: () => veille.voir(),
    pages: (q) => pages.voir({ id: q.get('id') || '' }),
    etat: async () => ({ ...(await veilleur.lister()), pages: await pages.resume() }),
    bilan: (q) => veilleur.bilan({ depuis: q.get('depuis') || '' }) };
  const ecritures = {
    suivre: async (b) => veilleur.suivre(b, await getProjects()),
    rappeler: veilleur.rappeler,
    annuler,
    page: pages.surveiller,
    presence: veilleur.presence,
    pause: veilleur.pause,
    veille: veille.regler,
  };
  const mobile = {
    'GET actif': async () => ({ actif: !!actif() }),
    'GET etat': async () => {
      const vue = await veilleur.mobile();
      // « Lire et répondre » seulement si la personne a autorisé les réponses à ses agents.
      if (!reponses()) for (const nom of ['attendent', 'problemes', 'termines']) vue[nom] = vue[nom].map((x) => ({ ...x, repondre: false }));
      return { ...vue, suivis: [...vue.suivis, ...(await pages.resume())], // Sans l'extension d'envoi, le bilan et les suivis restent consultables.
      alertes: await telephone.info().catch(() => ({ cle: '', appareils: [] })) };
    },
    'POST presence': veilleur.presence,
    'POST absence': veilleur.absence,
    'POST annuler': annuler,
    'POST abonner': telephone.abonner,
    'POST retirer': telephone.retirer,
    'POST essai': async ({ id }) => ({ joints: typeof id === 'string' && id ? await telephone.pousser({ categorie: 'essai', id }) : 0 }),
  };
  return {
    veilleur,
    async handle(req, res, url) {
      if (url.pathname.startsWith('/api/veilleur/mobile/')) {
        if (!localNotes(req) && !/\.ts\.net(:\d+)?$/i.test(String(req.headers.host || ''))) return sendError(res, 403, 'Accès réservé à tes appareils.');
        const nom = `${req.method} ${url.pathname.slice('/api/veilleur/mobile/'.length)}`;
        if (!Object.hasOwn(mobile, nom)) return sendError(res, 404, 'Commande du téléphone introuvable.');
        const b = req.method === 'POST' ? await readBodyJson(req, 6000) : {};
        if (!b || typeof b !== 'object' || Array.isArray(b)) return sendError(res, 400, 'Objet JSON attendu.');
        return sendJson(res, 200, await mobile[nom](b));
      }
      if (!localNotes(req)) return sendError(res, 403, 'Le veilleur se consulte depuis ce Mac.');
      const action = url.pathname.slice('/api/veilleur/'.length);
      if (req.method === 'GET' && Object.hasOwn(lectures, action)) return sendJson(res, 200, await lectures[action](url.searchParams));
      if (req.method === 'POST' && Object.hasOwn(ecritures, action)) {
        const b = await readBodyJson(req, 4000);
        if (!b || typeof b !== 'object' || Array.isArray(b)) return sendError(res, 400, 'Objet JSON attendu.');
        return sendJson(res, 200, await ecritures[action](b));
      }
      return sendError(res, 404, 'Commande du veilleur introuvable.');
    },
  };
}
