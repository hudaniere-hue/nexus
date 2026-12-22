/**
 * Veille sur Antigravity, le moteur de Dot : une lecture par jour de sources officielles, sans IA ni quota.
 * Rien de personnel n'est envoyé : ce sont des pages publiques, demandées sans compte.
 *
 * Alerte seulement si la voix, l'iPhone ou le Hub change, si une phrase suivie disparaît de la documentation,
 * ou si une version que Dot ne connaît pas est publiée. Le reste est gardé pour qui le demande.
 */
import fs from 'node:fs/promises';

const HEURE = 3600000;
const JOURNAL = 'https://raw.githubusercontent.com/google-antigravity/antigravity-cli/main/CHANGELOG.md';
// À garder identique à hubVersion() de Dot : une autre branche bloque son ouverture jusqu'à vérification.
export const BRANCHE = '1.6';
export const PAGES = {
  voix: { url: 'https://antigravity.google/docs/voice-mode/', phrase: /voice mode \(gemini live\) is not supported on antigravity mobile/i, annonce: 'La documentation ne dit plus que la voix est exclue d’Antigravity sur iPhone.' },
  europe: { url: 'https://antigravity.google/docs/mobile/overview/', phrase: /except the (?:eea|european economic area)/i, annonce: 'La documentation n’exclut plus l’Europe pour l’application Antigravity iPhone.' },
};
const THEMES = [
  ['voix', /\bvoice mode\b|gemini live|two-way voice/i, true],
  ['iPhone', /\bios\b|iphone|ipados|antigravity mobile|mobile (?:app|client)/i, true],
  ['Hub', /--hub\b/i, true],
  ['outils', /\bmcp\b.*\b(?:stdio|server|tool)|pretooluse|sessionstart|stream-json|--conversation\b/i, false],
  ['Helium', /\bhelium\b/i, false],
  ['permissions', /\b(?:deny|ask|allow)\b[^.]*\brules?\b/i, false],
];
const AILLEURS = /\b(?:macos|linux|workspace|enterprise|google cloud|ssh|wsl|googlebook)\b/i;
const erreur = (m, statusCode = 400) => Object.assign(new Error(m), { statusCode });
const nombre = (v) => v.split('.').reduce((n, x) => n * 1000 + Number(x), 0);

/** Versions du journal, de la plus récente à la plus ancienne, avec les seules lignes qui touchent Dot. */
export function trier(texte) {
  const versions = [];
  for (const brute of String(texte).split(/\r?\n/)) {
    const titre = /^## (\d{1,3}\.\d{1,3}\.\d{1,4})\b/.exec(brute);
    if (titre) versions.push({ version: titre[1], lignes: [] });
    else if (versions.length && /^- /.test(brute)) {
      const ligne = brute.slice(2).trim();
      const theme = THEMES.find(([, motif]) => motif.test(ligne));
      if (!theme || (AILLEURS.test(ligne) && !/windows|\bios\b|iphone/i.test(ligne))) continue;
      versions.at(-1).lignes.push({ theme: theme[0], fort: theme[2] && /^(?:Added|Changed|Removed)\b/.test(ligne), texte: ligne.slice(0, 420) });
    }
  }
  return versions.sort((a, b) => nombre(b.version) - nombre(a.version));
}

export function creerVeille({ fichier, ecrire, signaler, lireUrl = telecharger, maintenant = () => new Date() }) {
  let etat = null;
  let encours = null;
  const vide = () => ({ schema: 1, active: true, version: '', controle: '', essai: '', branche: BRANCHE, pages: {}, nouveautes: [], erreur: '' });
  async function charger() {
    if (etat) return etat;
    try {
      const lu = JSON.parse(await fs.readFile(fichier, 'utf8'));
      etat = lu?.schema === 1 && Array.isArray(lu.nouveautes) ? { ...vide(), ...lu } : vide();
    } catch (e) {
      if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e;
      etat = vide();
    }
    return etat;
  }
  async function garder(n) {
    await ecrire(fichier, n);
    etat = n;
  }
  async function controler() {
    const avant = await charger();
    const n = structuredClone(avant);
    const t = maintenant().toISOString();
    const annonces = [];
    const rates = [];
    n.essai = t;
    try {
      const versions = trier(await lireUrl(JOURNAL, 160000));
      if (!versions.length) throw new Error('format');
      const derniere = versions[0].version;
      // Première lecture : prendre un repère, ne pas annoncer tout le passé.
      const neuves = n.version ? versions.filter((v) => nombre(v.version) > nombre(n.version)) : [];
      const fortes = neuves.flatMap((v) => v.lignes.filter((l) => l.fort).map((l) => l.theme));
      if (fortes.length) annonces.push(`Antigravity ${derniere} change ${[...new Set(fortes)].map((x) => ({ voix: 'la voix', iPhone: 'l’iPhone', Hub: 'le Hub' })[x]).join(' et ')}.`);
      const branche = derniere.split('.').slice(0, 2).join('.');
      if (branche !== BRANCHE && branche !== n.branche) annonces.push(`Antigravity ${derniere} est sorti. Dot peut refuser de s’ouvrir après cette mise à jour, il faudra le vérifier.`);
      n.branche = branche;
      n.nouveautes = [...neuves.filter((v) => v.lignes.length).map((v) => ({ ...v, vu: t })), ...n.nouveautes].slice(0, 15);
      if (!n.version) n.nouveautes = versions.slice(0, 3).filter((v) => v.lignes.length).map((v) => ({ ...v, vu: t }));
      n.version = derniere;
    } catch {
      rates.push('journal des versions');
    }
    for (const [nom, page] of Object.entries(PAGES)) {
      try {
        const texte = String(await lireUrl(page.url, 900000)).replace(/<script\b[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
        // Page vide, déplacée ou d'erreur : ne rien conclure de l'absence de la phrase.
        if (texte.length < 3000 || !/antigravity/i.test(texte)) throw new Error('page');
        const presente = page.phrase.test(texte);
        const p = (n.pages[nom] ??= { presente: null, absences: 0 });
        if (presente) Object.assign(p, { presente: true, absences: 0 });
        else if (p.presente !== false) {
          p.absences++;
          // Confirmer sur une deuxième lecture : une phrase peut manquer le temps d'une mise en ligne.
          if (p.presente && p.absences >= 2) { p.presente = false; annonces.push(page.annonce + ' À vérifier sur la page officielle.'); }
        }
      } catch {
        rates.push(nom === 'voix' ? 'page de la voix' : 'page de l’application iPhone');
      }
    }
    n.erreur = rates.length ? 'Non lu : ' + rates.join(', ') + '.' : '';
    if (rates.length < 3) n.controle = t;
    // L'alerte d'abord : si l'enregistrement échoue ensuite, elle peut se répéter mais jamais se perdre.
    if (annonces.length) await signaler({ titre: 'Du nouveau pour Dot', texte: annonces.join(' ') });
    await garder(n);
    return { annonces: annonces.length };
  }
  function due(e) {
    const t = Number(maintenant());
    const doute = Object.values(e.pages).some((p) => p.presente && p.absences);
    return e.active && t - (Date.parse(e.essai) || 0) >= (e.erreur || doute ? 3 : 24) * HEURE;
  }
  return {
    /** Appelé souvent, ne lit le réseau que si un contrôle est dû. */
    async tic() {
      if (encours || !due(await charger())) return;
      encours = controler().finally(() => { encours = null; });
      return encours;
    },
    async voir() {
      const e = await charger();
      return {
        active: e.active, derniereVersion: e.version || 'inconnue', controle: e.controle, ...(e.erreur ? { limite: e.erreur } : {}),
        voixSurIphone: e.pages.voix?.presente == null ? 'inconnu' : e.pages.voix.presente ? 'toujours exclue par la documentation' : 'n’est plus exclue, à vérifier',
        applicationIphoneEnEurope: e.pages.europe?.presente == null ? 'inconnu' : e.pages.europe.presente ? 'toujours exclue par la documentation' : 'n’est plus exclue, à vérifier',
        nouveautes: e.nouveautes.slice(0, 5).map((v) => ({ version: v.version, lignes: v.lignes.slice(0, 8).map((l) => `${l.theme} : ${l.texte}`) })),
        source: 'github.com/google-antigravity/antigravity-cli',
      };
    },
    async regler({ active }) {
      if (typeof active !== 'boolean') throw erreur('Choix attendu : true ou false.');
      await garder({ ...structuredClone(await charger()), active });
      return { active };
    },
  };
}

async function telecharger(url, max) {
  const r = await fetch(url, { redirect: 'error', credentials: 'omit', headers: { 'User-Agent': 'node' }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const morceaux = [];
  let taille = 0;
  // Le journal complet est long : les versions récentes sont au début.
  for await (const m of r.body) {
    morceaux.push(m);
    if ((taille += m.length) >= max) break;
  }
  return Buffer.concat(morceaux).toString('utf8');
}
