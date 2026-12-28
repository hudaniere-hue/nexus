// Onglet Consommation du panneau Dot. Affiche les relevés du Mac, sans rien envoyer ailleurs.
const nombre = (n) => n.toLocaleString('fr-FR');
const court = (n) => n.toLocaleString('fr-FR', { notation: 'compact', maximumFractionDigits: n < 1e6 ? 0 : 2 });
export const dollars = (s) => {
  if (s.appels && s.sansPrix === s.appels) return 'prix inconnu';
  const n = s.prix;
  if (n > 0 && n < 0.01) return 'moins de 0,01 $';
  return (
    (s.sansPrix ? 'au moins ' : '') +
    n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) +
    ' $'
  );
};
export const duree = (s) => {
  const m = Math.round(s / 60);
  return m < 1
    ? s
      ? 'moins d’une minute'
      : '0 min'
    : m < 60
      ? m + ' min'
      : Math.floor(m / 60) + ' h ' + String(m % 60).padStart(2, '0');
};
const jetons = (s) => s.entree + s.cache + s.sortie;
const pluriel = (n, mot) => nombre(n) + ' ' + mot + (n > 1 ? 's' : '');
const midi = (jour) => new Date(jour + 'T12:00:00');
const decaler = (jour, n) => {
  const d = midi(jour);
  d.setDate(d.getDate() + n);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((x) => String(x).padStart(2, '0')).join('-');
};
const dire = (jour, options) => midi(jour).toLocaleDateString('fr-FR', options);
const vide = () => ({
  appels: 0,
  entree: 0,
  cache: 0,
  sortie: 0,
  reflexion: 0,
  prix: 0,
  sansPrix: 0,
  voix: { appels: 0, secondes: 0 },
});
/** Additionne les jours à partir d'une date comprise. */
export function depuis(jours, debut) {
  const t = vide();
  for (const j of jours) {
    if (j.jour < debut) continue;
    for (const k of ['appels', 'entree', 'cache', 'sortie', 'reflexion', 'prix', 'sansPrix']) t[k] += j[k];
    t.voix.appels += j.voix.appels;
    t.voix.secondes += j.voix.secondes;
  }
  return t;
}
export const lundi = (jour) => decaler(jour, -((midi(jour).getDay() + 6) % 7));

const css = `
.dc{flex:1;min-height:0;overflow:auto;padding:4px 30px 32px;color:var(--ink)}
.dc>*{max-width:860px;margin-inline:auto!important}
.dc-tuiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px}
.dc-tuile,.dc-bloc{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:16px 18px}
.dc-tuile span,.dc-tuile small{display:block}
.dc-tuile strong{display:block;font-size:1.7rem;font-weight:650;line-height:1.25;margin:4px 0 2px}
.dc-tuile p{font-size:.95rem}
.dc-bloc{margin-top:14px!important}
.dc-graphe{position:relative;display:flex;align-items:flex-end;height:170px;margin-top:14px;border-bottom:1px solid var(--line-bright)}
.dc-jour{flex:1;min-width:0;height:100%;display:flex;flex-flow:column;justify-content:flex-end;align-items:center;background:none;border:0;padding:0 1px;color:var(--ink);font:inherit;cursor:default}
.dc-jour i{display:block;width:100%;max-width:24px;background:var(--violet);border-radius:4px 4px 0 0}
.dc-jour span{font-size:12px;white-space:nowrap;margin-bottom:4px}
.dc-jour:is(:hover,:focus-visible) i{filter:brightness(1.18)}
.dc-axe{display:flex;margin-top:6px}
.dc-axe small{flex:1;min-width:0;text-align:center;white-space:nowrap}
.dc-bulle{position:absolute;z-index:1;top:0;pointer-events:none;background:var(--surface-strong);border:1px solid var(--line-bright);border-radius:10px;padding:8px 11px;font-size:12px;line-height:1.5;white-space:pre-line;max-width:210px}
.dc-table{overflow-x:auto}
.dc table{width:100%;border-collapse:collapse;font-size:.88rem;margin-top:8px}
.dc :is(th,td){padding:7px 8px;text-align:right;white-space:nowrap;border-bottom:1px solid var(--line);font-variant-numeric:tabular-nums}
.dc :is(th,td):first-child{text-align:left;padding-left:0}
.dc th{font-weight:550;color:var(--muted)}
.dc tr:last-child td{border-bottom:0}
.dc-notes{margin-top:14px!important;font-size:.88rem;line-height:1.55;color:var(--muted)}
.dc-notes p+p{margin-top:6px!important}
.dc-notes a{color:inherit}
@container dot (max-width:560px){.dc{padding-inline:14px}.dc-axe small:nth-child(even){visibility:hidden}.dc table{font-size:.82rem}.dc :is(th,td){padding-inline:5px}.dc :is(th,td):nth-child(2){display:none}}
`;
function el(tag, texte, classe) {
  const e = document.createElement(tag);
  if (texte !== undefined) e.textContent = texte;
  if (classe) e.className = classe;
  return e;
}
function tuile(titre, s) {
  const t = el('div', undefined, 'dc-tuile');
  t.append(
    el('span', titre),
    el('strong', court(jetons(s)) + ' jetons'),
    el('p', dollars(s) + ' au tarif API'),
    el('small', pluriel(s.appels, 'réponse') + ' du modèle · voix ' + duree(s.voix.secondes)),
  );
  return t;
}
function graphe(data) {
  const bloc = el('section', undefined, 'dc-bloc');
  bloc.append(el('h3', 'Prix API par jour, 14 derniers jours'));
  const zone = el('div', undefined, 'dc-graphe');
  const axe = el('div', undefined, 'dc-axe');
  const bulle = el('div', undefined, 'dc-bulle');
  bulle.hidden = true;
  const par = new Map(data.jours.map((j) => [j.jour, j]));
  const jours = Array.from({ length: 14 }, (_, i) => decaler(data.aujourdhui, i - 13));
  const valeurs = jours.map((j) => par.get(j) || vide());
  const max = Math.max(...valeurs.map((v) => v.prix));
  jours.forEach((jour, i) => {
    const v = valeurs[i];
    const nom =
      jour === data.aujourdhui ? 'Aujourd’hui' : dire(jour, { weekday: 'long', day: 'numeric', month: 'long' });
    const detail = `${dollars(v)}\n${nombre(jetons(v))} jetons\n${pluriel(v.appels, 'réponse')} · voix ${duree(v.voix.secondes)}`;
    const b = el('button', undefined, 'dc-jour');
    b.type = 'button';
    b.setAttribute('aria-label', nom + ' : ' + detail.replaceAll('\n', ', '));
    // Un seul montant écrit : le plus haut. Les autres sont dans la bulle et le tableau.
    if (max && v.prix === max) b.append(el('span', dollars(v)));
    const barre = el('i');
    barre.style.height = max && v.prix ? Math.max(2, (v.prix / max) * 140) + 'px' : '0';
    b.append(barre);
    const montrer = () => {
      bulle.textContent = nom + '\n' + detail;
      bulle.style.left = i < 7 ? ((i + 1) / 14) * 100 + '%' : 'auto';
      bulle.style.right = i < 7 ? 'auto' : ((14 - i) / 14) * 100 + '%';
      bulle.hidden = false;
    };
    b.onpointerenter = b.onfocus = montrer;
    b.onpointerleave = b.onblur = () => (bulle.hidden = true);
    zone.append(b);
    axe.append(el('small', dire(jour, { day: 'numeric', month: 'numeric' })));
  });
  zone.append(bulle);
  bloc.append(zone, axe);
  return bloc;
}
function tableau(titre, premier, lignes) {
  const bloc = el('section', undefined, 'dc-bloc');
  const table = el('table');
  const tete = el('tr');
  for (const t of [premier, 'Réponses', 'Entrée', 'Cache', 'Sortie', 'Prix API']) tete.append(el('th', t));
  table.append(tete);
  for (const [nom, s] of lignes) {
    const tr = el('tr');
    for (const t of [nom, nombre(s.appels), nombre(s.entree), nombre(s.cache), nombre(s.sortie), dollars(s)])
      tr.append(el('td', t));
    table.append(tr);
  }
  const defile = el('div', undefined, 'dc-table');
  defile.append(table);
  bloc.append(el('h3', titre), defile);
  return bloc;
}
function dessiner(data) {
  if (!data.total.appels && !data.voix.appels && !data.illisibles)
    return [el('p', 'Aucune réponse de Dot relevée pour l’instant.', 'dc-bloc')];
  const debut = data.jours[0]?.jour;
  const tuiles = el('div', undefined, 'dc-tuiles');
  tuiles.append(
    tuile('Aujourd’hui', depuis(data.jours, data.aujourdhui)),
    tuile('Cette semaine, depuis lundi', depuis(data.jours, lundi(data.aujourdhui))),
    tuile(debut ? 'Depuis le ' + dire(debut, { day: 'numeric', month: 'long' }) : 'Total', {
      ...data.total,
      voix: data.voix,
    }),
  );
  const notes = el('div', undefined, 'dc-notes');
  const note = (texte) => notes.append(el('p', texte));
  if (data.illisibles)
    note(
      `⚠ ${pluriel(data.illisibles, 'relevé')} illisible${data.illisibles > 1 ? 's' : ''}. Le total est incomplet, peut-être à cause d’une mise à jour d’Antigravity.`,
    );
  note('Prix fictif : Dot utilise ton forfait Google, rien n’est facturé.');
  note('Le son des appels n’est pas compté : Antigravity garde seulement leur durée.');
  if (data.total.sansPrix)
    note('Un des modèles utilisés n’a pas de tarif connu ici. Ses jetons sont comptés, pas son prix.');
  if (data.tarifs.cachePayant)
    note(
      'Depuis le 12 janvier 2027, Google facture aussi l’écriture du cache. Elle n’est pas comptée ici : le vrai prix serait un peu plus élevé.',
    );
  const source = el(
    'p',
    'Tarif standard relevé le ' +
      dire(data.tarifs.releve, { day: 'numeric', month: 'long', year: 'numeric' }) +
      ' · ',
  );
  const lien = el('a', 'page de Google');
  lien.href = data.tarifs.source;
  lien.target = '_blank';
  lien.rel = 'noopener noreferrer';
  source.append(lien);
  notes.append(source);
  return [
    tuiles,
    graphe(data),
    tableau(
      'Détail par jour',
      'Jour',
      [...data.jours]
        .reverse()
        .slice(0, 31)
        .map((j) => [dire(j.jour, { weekday: 'short', day: 'numeric', month: 'short' }), j]),
    ),
    tableau(
      'Par modèle, depuis le début',
      'Modèle',
      data.modeles.map((m) => [m.nom, m]),
    ),
    notes,
  ];
}
/** Section à placer dans le volet. `actualiser` relit les compteurs et garde l'affichage précédent en cas d'échec. */
export function vueConso() {
  const section = el('section', undefined, 'dc');
  section.setAttribute('aria-label', 'Consommation de Dot');
  const style = el('style', css);
  const corps = el('div');
  corps.append(el('p', 'Lecture des compteurs…'));
  section.append(style, corps);
  let encours, dernier;
  async function lire() {
    const r = await fetch('/api/dot-pc/consommation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Dot-Panel': 'open' },
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw Error();
    const data = await r.json();
    const { releve, ...contenu } = data;
    const texte = JSON.stringify(contenu);
    // Ne pas refermer une bulle ni perdre le défilement quand rien n'a changé.
    if (texte !== dernier) corps.replaceChildren(...dessiner(data));
    dernier = texte;
    return (
      'Relevé à ' + new Date(releve).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) + '.'
    );
  }
  const actualiser = () => (encours ??= lire().finally(() => (encours = null)));
  return { section, actualiser };
}
