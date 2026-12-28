/**
 * Sonde du banc T3 : exécute le vrai code de NEXUS et de Dot (dossier donné par --nexus) face à un vrai T3 jetable.
 * Appelée par banc.mjs dans un processus séparé, avec un environnement étanche. Rend un seul objet JSON.
 */
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const arg = (n) => { const i = process.argv.indexOf('--' + n); return i < 0 ? '' : process.argv[i + 1]; };
const nexus = arg('nexus'), action = arg('action'), home = process.env.T3CODE_HOME;
const charger = (f) => import(pathToFileURL(path.join(nexus, f)).href);
const essayer = async (f) => { try { return await f(); } catch (e) { return { refus: String(e.message || e).slice(0, 300), code: e.code, statut: e.statusCode }; } };

const store = await charger('server/store.mjs');
const t3 = await charger('server/t3.mjs');
const { diagnosticT3, identiteServeurT3 } = await charger('server/t3-config.mjs');
const { t3Bridge } = await charger('server/dot/t3-bridge.mjs');
const { readReply } = await charger('server/dot/session.mjs');
const hub = await charger('dot-hub/integration/nexus/threads.mjs');

const projet = { id: 'banc', name: 'Banc', path: arg('projet'), nodeId: 'local', editPolicy: 'full' };
await store.ensureStoreInitialized();
await store.saveProjects([projet]);
// Le compte et les réglages du fournisseur ne sont pas l'objet du banc : l'agent est factice.
const pont = t3Bridge({ verify: async () => {} });
const livraison = hub.localDelivery({ enabled: true, home, version: '0.1.16', reply: true }, path.join(process.env.NEXUS_DATA_DIR, '.local'));

const actions = {
  async releve() {
    const inventaire = await t3.readThreadsFromSqlite();
    const tous = await t3.tousLesFils([projet], { force: true });
    const env = fs.readFileSync(path.join(home, 'userdata', 'environment-id'), 'utf8').trim();
    const parFil = {};
    for (const f of tous.fils) {
      parFil[f.titre] = {
        fil: { id: f.id, statut: f.statut, attend: f.attend, accord: f.accord, question: f.question, enCours: f.enCours, echec: f.echec, clos: f.clos, runId: f.runId, provider: f.provider, modele: f.modele },
        reponse: await essayer(async () => { const r = await t3.lireReponseT3(projet, f.id, { environmentId: env }); return { runId: r.runId, taille: r.texte.length, debut: r.texte.slice(0, 200) }; }),
        dotReponse: String(await essayer(() => readReply({ source: 'T3', id: f.id, runId: f.runId, project: projet.id }))).slice(-200),
        dotQuestion: hub.pendingQuestion(home, f)?.questions?.map((q) => ({ question: q.question, options: q.options?.map((o) => o.label) })) || null,
      };
    }
    return {
      version: await diagnosticT3(), identite: Boolean(identiteServeurT3()),
      inventaire: inventaire && { occupe: inventaire.occupe, incomplet: inventaire.incomplet, fils: inventaire.items.length },
      complet: tous.complet, source: tous.source, enAttente: tous.enAttente, enCours: tous.enCours, parFil,
      dotChoix: await essayer(async () => { const c = pont.choices(projet); return { mode: c.mode, fils: c.threads.map((x) => `${x.title}|${x.agent}|${x.model}|${x.mode}|${x.status}`).sort() }; }),
    };
  },
  discuter: () => t3.discuter(projet, { texte: arg('texte'), provider: arg('fournisseur') || 'claudeAgent', modele: arg('modele'), avecContexte: arg('contexte') === 'oui' }),
  ouvrir: async () => { const r = await t3.ouvrirProjet(projet); return { ...r, fils: r.fils.length }; },
  affiche: () => t3.projetAffiche({ fil: arg('fil') }, [projet]),
  lire: async () => { const r = await t3.lire(arg('fil')); return { statut: r.statut, messages: r.messages.map((m) => ({ role: m.role, texte: String(m.text || '').slice(0, 80) })) }; },
  connexion: async () => { const r = await t3.connexion(); return { ok: /\/pair#token=./.test(r.url), cles: r.cles }; },
  dot: async () => {
    const r = await t3.transmettreDot(projet, { provider: arg('fournisseur') || 'claudeAgent', model: arg('modele') || 'claude-sonnet-5-5', threadId: arg('fil'), prompt: arg('texte'), guard: () => {} });
    return r;
  },
  sonder: () => pont.poll(projet, { issued: arg('fil'), model: arg('modele') || 'claude-sonnet-5-5', agent: 'claude', anchor: arg('ancre') }, arg('marque')),
  async hub() {
    const f = (await t3.tousLesFils([projet], { force: true })).fils.find((x) => x.id === arg('fil'));
    await livraison.verify(f);
    if (arg('texte')) await livraison.send(f, arg('texte'));
    return { verifie: true, envoye: Boolean(arg('texte')), programme: hub.t3Version(home, '0.1.16') };
  },
};
const r = await essayer(actions[action]);
process.stdout.write('\n@@' + JSON.stringify(r ?? null) + '\n');
process.exit(0);
