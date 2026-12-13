/**
 * Outils de l'IA locale (option `--outils web,fichiers` de local-cli.mjs) : le modèle les appelle lui-même
 * (appel d'outils Ollama), local-cli les exécute et lui rend le résultat.
 *  - web      : chercher_web (DuckDuckGo, sans compte), lire_page (texte d'une page http/https)
 *  - fichiers : lister_dossier, lire_fichier, chercher_dans_fichiers — LECTURE SEULE, limités aux racines
 *               données (dossier du projet + fichiers joints), fichiers sensibles refusés.
 */
import fs from 'node:fs';
import path from 'node:path';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';
const SENSIBLE = /(^\.env|id_rsa|id_ed25519|\.pem$|\.key$|\.pfx$|credentials|secret|token|\.kdbx$|cookies)/i;
const TEXT_EXT = new Set(['.md', '.txt', '.json', '.csv', '.tsv', '.yaml', '.yml', '.xml', '.html', '.htm', '.mjs', '.js', '.ts', '.py', '.log', '.srt', '.ged']);
const MAX_OUT = 12000;

const decodeEntities = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
export function htmlToText(html) {
  return decodeEntities(String(html)
    .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
}

export function toolDefinitions(kinds) {
  const defs = [];
  if (kinds.includes('web')) {
    defs.push(
      { type: 'function', function: { name: 'chercher_web', description: 'Recherche sur le web (moteur DuckDuckGo). Rend titres, adresses et extraits. Ensuite, ouvre les pages utiles avec lire_page pour vérifier.', parameters: { type: 'object', properties: { requete: { type: 'string', description: 'mots-clés' } }, required: ['requete'] } } },
      { type: 'function', function: { name: 'lire_page', description: 'Lit le texte d’une page web (http ou https).', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } } },
    );
  }
  if (kinds.includes('fichiers')) {
    defs.push(
      { type: 'function', function: { name: 'lister_dossier', description: 'Liste les fichiers d’un dossier du projet (lecture seule).', parameters: { type: 'object', properties: { chemin: { type: 'string', description: 'chemin relatif au projet, « . » pour la racine' } }, required: ['chemin'] } } },
      { type: 'function', function: { name: 'lire_fichier', description: 'Lit un fichier texte du projet (lecture seule). debut = numéro de ligne de départ (1 par défaut).', parameters: { type: 'object', properties: { chemin: { type: 'string' }, debut: { type: 'number' } }, required: ['chemin'] } } },
      { type: 'function', function: { name: 'chercher_dans_fichiers', description: 'Cherche un mot ou une expression (sans tenir compte des majuscules ni des accents) dans les fichiers texte du projet ; rend fichier:ligne: texte.', parameters: { type: 'object', properties: { motif: { type: 'string' }, dossier: { type: 'string', description: 'sous-dossier, « . » par défaut' } }, required: ['motif'] } } },
    );
  }
  return defs;
}

const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Résout un chemin demandé par le modèle dans une des racines autorisées, sinon null. */
export function resolveInRoots(roots, p) {
  const asked = String(p || '.');
  for (const root of roots) {
    const full = path.resolve(root, asked);
    const rel = path.relative(root, full);
    if (!rel.startsWith('..') && !path.isAbsolute(rel) && fs.existsSync(full)) return full;
  }
  return null;
}

function walk(dir, out, depth = 0) {
  if (depth > 6 || out.length > 5000) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === 'node_modules' || SENSIBLE.test(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out, depth + 1);
    else if (TEXT_EXT.has(path.extname(e.name).toLowerCase())) out.push(full);
  }
}

// DuckDuckGo (version légère, sans compte). S'il refuse (trop de requêtes), on ne force pas : repli sur l'API
// publique de Wikipédia en français, puis message clair au modèle.
async function ddg(requete) {
  const r = await fetch(`https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(requete)}&kl=fr-fr`, { headers: { 'user-agent': UA, 'accept-language': 'fr-FR,fr;q=0.9' }, signal: AbortSignal.timeout(20000) });
  const html = await r.text();
  const res = [];
  const re = /<a[^>]+href="([^"]+)"[^>]*class='result-link'>([\s\S]*?)<\/a>[\s\S]*?(?:class='result-snippet'>([\s\S]*?)<\/td>)?/g;
  let m;
  while ((m = re.exec(html)) && res.length < 8) {
    let url = decodeEntities(m[1]);
    const u = url.match(/uddg=([^&]+)/);
    if (u) url = decodeURIComponent(u[1]);
    if (/duckduckgo\.com\/y\.js|ad_domain=/.test(url)) continue; // publicité
    res.push(`- ${htmlToText(m[2])}\n  ${url}\n  ${htmlToText(m[3] || '')}`);
  }
  return res;
}
async function wikipedia(requete) {
  const r = await fetch(`https://fr.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=6&srsearch=${encodeURIComponent(requete)}`, { headers: { 'user-agent': 'NEXUS-IA-locale/1.0 (usage personnel)' }, signal: AbortSignal.timeout(20000) });
  const j = await r.json();
  return (j.query?.search || []).map((s) => `- ${s.title}\n  https://fr.wikipedia.org/wiki/${encodeURIComponent(s.title.replace(/ /g, '_'))}\n  ${htmlToText(s.snippet)}`);
}
async function chercherWeb(requete) {
  let res = await ddg(requete).catch(() => []);
  if (res.length) return `(DuckDuckGo)\n${res.join('\n')}`;
  res = await wikipedia(requete).catch(() => []);
  if (res.length) return `(DuckDuckGo indisponible pour l'instant ; résultats de Wikipédia seulement)\n${res.join('\n')}`;
  return 'Aucun résultat : moteur de recherche indisponible pour l’instant. Dis-le à l’utilisateur, n’invente pas.';
}

async function lirePage(url) {
  if (!/^https?:\/\//i.test(url)) return 'Adresse refusée : seulement http ou https.';
  const r = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'fr-FR,fr;q=0.9' }, redirect: 'follow', signal: AbortSignal.timeout(25000) });
  const type = r.headers.get('content-type') || '';
  if (!/text|html|json|xml/i.test(type)) return `Page non textuelle (${type || 'type inconnu'}) : non lue.`;
  const text = /html/i.test(type) ? htmlToText(await r.text()) : await r.text();
  return `[${r.status}] ${url}\n${text.slice(0, MAX_OUT)}${text.length > MAX_OUT ? '\n[… page coupée]' : ''}`;
}

export async function runTool(name, args, { roots = [] } = {}) {
  try {
    if (name === 'chercher_web') return await chercherWeb(String(args.requete || ''));
    if (name === 'lire_page') return await lirePage(String(args.url || ''));
    if (!roots.length) return 'Aucun dossier n’est ouvert à l’IA locale.';
    if (name === 'lister_dossier') {
      const dir = resolveInRoots(roots, args.chemin);
      if (!dir || !fs.statSync(dir).isDirectory()) return 'Dossier introuvable ou hors du projet.';
      return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith('.') && !SENSIBLE.test(e.name)).slice(0, 300)
        .map((e) => (e.isDirectory() ? `${e.name}/` : `${e.name} (${fs.statSync(path.join(dir, e.name)).size} o)`)).join('\n') || '(vide)';
    }
    if (name === 'lire_fichier') {
      const f = resolveInRoots(roots, args.chemin);
      if (!f || !fs.statSync(f).isFile()) return 'Fichier introuvable ou hors du projet.';
      if (SENSIBLE.test(path.basename(f))) return 'Fichier sensible : lecture refusée.';
      if (!TEXT_EXT.has(path.extname(f).toLowerCase())) return 'Ce n’est pas un fichier texte.';
      const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
      const start = Math.max(1, Number(args.debut) || 1);
      let out = '';
      let i = start - 1;
      for (; i < lines.length && out.length < MAX_OUT; i++) out += `${i + 1}: ${lines[i]}\n`;
      return out + (i < lines.length ? `[… suite à partir de la ligne ${i + 1} : rappelle lire_fichier avec debut=${i + 1}]` : '[fin du fichier]');
    }
    if (name === 'chercher_dans_fichiers') {
      const motif = fold(args.motif);
      if (motif.length < 2) return 'Motif trop court.';
      const out = [];
      for (const root of roots) {
        const base = resolveInRoots([root], args.dossier || '.');
        if (!base) continue;
        const files = [];
        if (fs.statSync(base).isDirectory()) walk(base, files); else files.push(base);
        for (const f of files) {
          const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
          lines.forEach((l, i) => { if (out.length < 80 && fold(l).includes(motif)) out.push(`${path.relative(root, f)}:${i + 1}: ${l.slice(0, 300)}`); });
        }
      }
      return out.length ? out.join('\n') : 'Aucune ligne trouvée.';
    }
    return `Outil inconnu : ${name}`;
  } catch (err) {
    return `Erreur de l’outil ${name} : ${err?.message || err}`;
  }
}
