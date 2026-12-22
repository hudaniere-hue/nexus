/**
 * Pages Web surveillées pour la personne : une lecture à l'heure choisie, une comparaison, aucune IA.
 * Dot résume les changements seulement si on le lui demande. Le contenu d'une page reste une donnée non fiable.
 *
 * Seules les adresses publiques sont lues : ni ce Mac, ni le réseau local, ni Tailscale, même après une redirection.
 */
import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import fs from 'node:fs/promises';
import { isIP } from 'node:net';
import { CHAQUE, prochaine } from './veilleur.mjs';

const MAX = 20;
const SEMAINE = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const erreur = (m, statusCode = 400) => Object.assign(new Error(m), { statusCode });
const verifier = (ok, m, code) => {
  if (!ok) throw erreur(m, code);
};
const simple = (s) => String(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export function adressePublique(ip) {
  if (isIP(ip) === 4) {
    const [a, b, c] = ip.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 192 && b === 0 && c === 0) || (a === 198 && (b === 18 || b === 19)));
  }
  const v6 = ip.toLowerCase();
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v6);
  if (v4) return adressePublique(v4[1]);
  // Adresses mondiales seulement, hors tunnels qui cachent une adresse IPv4.
  return isIP(ip) === 6 && /^[23]/.test(v6) && !/^(?:2002:|2001:0{0,4}:|64:ff9b:)/.test(v6);
}
export async function verifierAdresse(brute, resoudre = lookup) {
  let u;
  try {
    u = new URL(brute);
  } catch {
    throw erreur('Adresse de page invalide.');
  }
  verifier(['https:', 'http:'].includes(u.protocol) && !u.username && !u.password && (!u.port || ['80', '443'].includes(u.port)), 'Seule une page Web publique peut être surveillée.');
  const nom = u.hostname.replace(/^\[|\]$/g, '');
  verifier(!/(?:^|\.)(?:localhost|local|lan|home|internal|ts\.net)$/i.test(nom) && (isIP(nom) || nom.includes('.')), 'Seule une page Web publique peut être surveillée.');
  const ips = isIP(nom) ? [{ address: nom }] : await resoudre(nom, { all: true }).catch(() => { throw erreur('Site introuvable.', 404); });
  verifier(ips.length && ips.every((x) => adressePublique(x.address)), 'Seule une page Web publique peut être surveillée.');
  u.hash = '';
  return u.href;
}

const entites = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', ecirc: 'ê', euro: '€', rsquo: '’', lsquo: '‘', laquo: '«', raquo: '»', hellip: '…', ndash: '–', mdash: '—' };
const decoder = (s) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (tout, x) => {
  if (x[0] !== '#') return entites[x] ?? entites[x.toLowerCase()] ?? tout;
  const n = /^#x/i.test(x) ? parseInt(x.slice(2), 16) : Number(x.slice(1));
  return n > 31 && n < 0x110000 ? String.fromCodePoint(n) : ' ';
});
const estFlux = (t) => /<(?:rss|feed|rdf:RDF)\b/i.test(String(t).slice(0, 3000));
/** Lignes de texte utiles d'une page ou d'un flux. */
export function lignes(html) {
  let t = String(html);
  const flux = estFlux(t);
  if (flux) {
    t = [...t.matchAll(/<(item|entry)\b[\s\S]*?<\/\1>/gi)].map((m) => /<title[^>]*>([\s\S]*?)<\/title>/i.exec(m[0])?.[1] || '').map((x) => x.replace(/<!\[CDATA\[|\]\]>/g, '')).join('\n');
  } else {
    t = t.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|noscript|svg|nav|header|footer|form|iframe|template|aside)\b[\s\S]*?<\/\1\s*>/gi, '\n');
    const coeur = /<(main|article)\b[^>]*>([\s\S]*)<\/\1\s*>/i.exec(t)?.[2];
    if (coeur && coeur.replace(/<[^>]+>/g, '').trim().length > 400) t = coeur;
    t = t.replace(/<(?:br|\/?(?:p|div|li|ul|ol|h[1-6]|tr|td|th|table|section|article|dt|dd|blockquote|pre))\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ');
  }
  const vues = new Set();
  return decoder(t).split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l.length > (flux ? 0 : 2) && !vues.has(l) && vues.add(l)).slice(0, 700).map((l) => l.slice(0, 400));
}
/** Ce qui apparaît et disparaît. Un compteur ou une date qui bouge seul n'est pas une nouveauté, un prix ou une version si. */
export function comparer(avant, apres) {
  const chiffres = (l) => l.replace(/\d+/g, '#');
  const important = (l) => /[€$£%]|\bv?\d+\.\d+/.test(l);
  const difference = (de, vers) => {
    const exact = new Set(de), forme = new Set(de.map(chiffres));
    return vers.filter((l) => !exact.has(l) && (!/\d/.test(l) || !forme.has(chiffres(l)) || important(l)));
  };
  return { ajouts: difference(avant, apres).slice(0, 60), retraits: difference(apres, avant).slice(0, 30) };
}

async function telecharger(depart) {
  let url = depart;
  for (let i = 0; i < 5; i++) {
    url = await verifierAdresse(url);
    const r = await fetch(url, { redirect: 'manual', credentials: 'omit', headers: { 'User-Agent': 'Mozilla/5.0 (compatible)', Accept: 'text/html,application/xhtml+xml,application/rss+xml,application/atom+xml,text/plain', 'Accept-Language': 'fr,en;q=0.6' }, signal: AbortSignal.timeout(20000) });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
      await r.body?.cancel().catch(() => {});
      url = new URL(r.headers.get('location'), url).href;
      continue;
    }
    verifier(r.ok, r.status === 404 ? 'Page introuvable.' : [401, 403, 429].includes(r.status) ? 'Ce site refuse la lecture automatique.' : 'La page ne répond pas correctement.', 502);
    verifier(/text\/|xml|xhtml/.test(r.headers.get('content-type') || ''), 'Ce lien n’est pas une page de texte.', 415);
    const parts = [];
    let taille = 0;
    for await (const p of r.body) {
      parts.push(p);
      if ((taille += p.length) > 3000000) break;
    }
    const brut = Buffer.concat(parts);
    const jeu = /charset=["']?([\w-]+)/i.exec(r.headers.get('content-type') || '')?.[1] || /<meta[^>]+charset=["']?([\w-]+)/i.exec(brut.subarray(0, 2000).toString('latin1'))?.[1] || 'utf-8';
    try {
      return new TextDecoder(jeu).decode(brut);
    } catch {
      return brut.toString('utf8');
    }
  }
  throw erreur('Trop de redirections.', 502);
}

export function creerPages({ fichier, ecrire, signaler, lireUrl = telecharger, maintenant = () => new Date() }) {
  let etat = null;
  let file = Promise.resolve();
  const seul = (fn) => {
    const op = file.then(fn);
    file = op.catch(() => {});
    return op;
  };
  async function charger() {
    if (etat) return etat;
    try {
      const lu = JSON.parse(await fs.readFile(fichier, 'utf8'));
      if (lu?.schema !== 1 || !Array.isArray(lu.pages)) throw new SyntaxError('format');
      etat = lu;
    } catch (e) {
      if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e;
      if (e instanceof SyntaxError) await fs.rename(fichier, fichier + '.illisible').catch(() => {});
      etat = { schema: 1, pages: [] };
    }
    return etat;
  }
  async function garder(n) {
    await ecrire(fichier, n);
    etat = n;
  }
  const heure = (iso) => new Date(iso).toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const decrire = (p) => ({ id: p.id, nom: p.nom, url: p.url, rythme: `${CHAQUE[p.chaque]}, prochaine lecture ${heure(p.le)}`, ...(p.mot ? { seulementSi: p.mot } : {}), ...(p.erreurs ? { probleme: p.raison } : {}) });

  const surveiller = ({ url, nom = '', chaque = 'jour', heure: h = '08:00', mot = '', jour = '' }) => {
    verifier(typeof url === 'string' && url.length <= 600, 'Adresse de page attendue.');
    verifier(Object.hasOwn(CHAQUE, chaque), 'Rythme attendu : jour, ouvres ou semaine.');
    verifier(/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(h), 'Heure attendue sous la forme 08:00.');
    verifier(!jour || SEMAINE.includes(jour), 'Jour de la semaine attendu, par exemple lundi.');
    const rythme = jour ? 'semaine' : chaque;
    verifier(typeof nom === 'string' && nom.length <= 80 && typeof mot === 'string' && mot.length <= 60, 'Nom ou mot trop long.');
    return seul(async () => {
      const e = await charger();
      const href = await verifierAdresse(url).catch((x) => { if (lireUrl === telecharger) throw x; return url; });
      verifier(!e.pages.some((p) => p.url === href && p.mot === mot), 'Cette page est déjà surveillée.', 409);
      verifier(e.pages.length < MAX, 'Vingt pages au plus. Arrête une ancienne surveillance.', 409);
      const html = await lireUrl(href);
      const l = lignes(html);
      // Un flux n'a que des titres, parfois très courts : un seul suffit.
      verifier(estFlux(html) ? l.length : l.join('').length >= 150, 'Je ne vois presque aucun texte : ce site demande sans doute un navigateur ou une connexion. Surveillance non créée.', 422);
      const titre = decoder(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] || '').replace(/\s+/g, ' ').trim();
      const [hh, mm] = h.split(':').map(Number);
      const debut = new Date(maintenant());
      debut.setHours(hh, mm, 0, 0);
      // « Chaque lundi » : partir du dernier lundi, la prochaine échéance tombe alors sur le bon jour.
      if (jour) debut.setDate(debut.getDate() - ((debut.getDay() - SEMAINE.indexOf(jour) + 7) % 7));
      const premiere = Number(debut) > Number(maintenant()) ? debut.toISOString() : prochaine(debut.toISOString(), rythme, Number(maintenant()));
      const t = maintenant().toISOString();
      const p = { id: 'p' + randomUUID().replaceAll('-', '').slice(0, 7), nom: (nom.trim() || titre || new URL(href).hostname).slice(0, 80), url: href, mot: mot.trim(), chaque: rythme, le: rythme === 'ouvres' && [0, 6].includes(new Date(premiere).getDay()) ? prochaine(premiere, rythme, Number(maintenant())) : premiere, cree: t, lu: t, erreurs: 0, raison: '', lignes: l, changements: [] };
      await garder({ ...e, pages: [...e.pages, p] });
      return { cree: true, page: decrire(p), debutDuTexte: l.slice(0, 4).join(' / ').slice(0, 300) };
    });
  };
  const arreter = ({ id }) => seul(async () => {
    const e = await charger();
    const p = e.pages.find((x) => x.id === id);
    verifier(p, 'Page surveillée introuvable.', 404);
    await garder({ ...e, pages: e.pages.filter((x) => x.id !== id) });
    return { arretee: true, nom: p.nom };
  });
  const voir = ({ id = '' } = {}) => seul(async () => {
    const e = await charger();
    if (!id) return { pages: e.pages.map((p) => ({ ...decrire(p), dernierChangement: p.changements[0] ? heure(p.changements[0].at) : 'aucun depuis le début' })) };
    const p = e.pages.find((x) => x.id === id);
    verifier(p, 'Page surveillée introuvable.', 404);
    return { page: decrire(p), changements: p.changements.slice(0, 3).map((c) => ({ quand: heure(c.at), ajouts: c.ajouts.slice(0, 25), retraits: c.retraits.slice(0, 10) })) };
  });

  async function lire(id) {
    const e = await charger();
    const avant = e.pages.find((p) => p.id === id);
    const p = structuredClone(avant);
    const t = maintenant();
    let annonce = null;
    p.le = prochaine(p.le, p.chaque, Number(t));
    try {
      const l = lignes(await lireUrl(p.url));
      // Une page presque vide est une panne ou un blocage, pas un grand ménage.
      verifier(l.join('').length >= Math.min(150, p.lignes.join('').length / 5), 'Page presque vide.', 502);
      const c = comparer(p.lignes, l);
      const utiles = p.mot ? c.ajouts.filter((x) => simple(x).includes(simple(p.mot))) : c.ajouts;
      if (c.ajouts.length || c.retraits.length) p.changements = [{ at: t.toISOString(), ...c }, ...p.changements].slice(0, 8);
      if (utiles.length) annonce = { titre: `Du nouveau sur « ${p.nom} »`, texte: `${utiles[0].slice(0, 150)}${utiles.length > 1 ? ` (et ${utiles.length - 1} de plus)` : ''}. Demande à Dot de te résumer.` };
      Object.assign(p, { lignes: l, lu: t.toISOString(), erreurs: 0, raison: '' });
    } catch (x) {
      p.erreurs++;
      p.raison = x.statusCode ? x.message : 'La page ne répond pas.';
      if (p.erreurs === 3) annonce = { titre: `« ${p.nom} » n’est plus lisible`, texte: `Trois lectures ratées de suite. ${p.raison}` };
    }
    // L'alerte avant l'enregistrement : après une panne d'écriture, elle peut se répéter mais pas se perdre.
    if (annonce) await signaler(annonce);
    await garder({ ...e, pages: e.pages.map((x) => (x.id === id ? p : x)) });
  }
  return {
    surveiller, arreter, voir,
    async tic() {
      const dues = (await charger()).pages.filter((p) => Date.parse(p.le) <= Number(maintenant())).map((p) => p.id);
      for (const id of dues) await seul(async () => { if ((await charger()).pages.some((p) => p.id === id)) await lire(id); });
    },
    resume: async () => (await charger()).pages.map((p) => ({ id: p.id, texte: `Page « ${p.nom} »${p.mot ? ` (si « ${p.mot} »)` : ''}`, quand: decrire(p).rythme })),
  };
}
