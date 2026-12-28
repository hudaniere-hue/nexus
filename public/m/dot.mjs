// Dot sur téléphone : bilan et discussion dans une seule page. Aucun HTML venu du serveur n'est interprété.
const $ = (s) => document.querySelector(s);
const el = (nom, texte, classe) => { const e = document.createElement(nom); if (texte) e.textContent = texte; if (classe) e.className = classe; return e; };
const icone = (nom) => { const ns = 'http://www.w3.org/2000/svg', s = document.createElementNS(ns, 'svg'), u = document.createElementNS(ns, 'use'); u.setAttribute('href', '#i-' + nom); s.append(u); s.setAttribute('aria-hidden', 'true'); return s; };
const bouton = (texte, action, classe = 'bouton') => { const b = el('button', texte, classe); b.type = 'button'; b.onclick = action; return b; };
const majuscule = (s) => s[0].toUpperCase() + s.slice(1);
const enumerer = (noms) => (noms.length > 2 ? noms.length + ' agents' : noms.join(' et '));
const parametres = new URLSearchParams(location.search);
// Même page dans NEXUS sur le Mac : le bilan et les suivis, sans la partie propre au téléphone.
const surPc = parametres.has('pc');
document.body.classList.toggle('pc', surPc);

async function appel(chemin, corps, delai = 20000) {
  const r = await fetch('/api/' + chemin, { cache: 'no-store', signal: AbortSignal.timeout(delai), ...(corps ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps) } : {}) }).catch(() => null);
  if (!r) throw Object.assign(Error('Ton Mac ne répond pas. Vérifie Tailscale et que le Mac est allumé.'), { reseau: true });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Error(d.error || 'NEXUS a refusé la demande.');
  return d;
}
const veilleur = (nom, corps) => appel('veilleur/mobile/' + nom, corps);
const telephone = (nom, corps) => appel('dot-pc/telephone/' + nom, corps, nom.startsWith('agent/') ? 65000 : 35000);
let effacer;
function dire(texte = '', erreur = false, defaire = null) {
  clearTimeout(effacer);
  // Une feuille ouverte cache tout ce qui est derrière elle : y porter le message.
  ($('#feuille').open ? $('#feuille') : document.body).append($('#message'));
  $('#message').textContent = texte; $('#message').classList.toggle('erreur', erreur);
  // Un geste fait trop vite se rattrape tout de suite.
  if (texte && defaire) $('#message').append(bouton('Annuler', () => { dire(); defaire(); }, ''));
  if (texte) effacer = setTimeout(dire, erreur ? 9000 : defaire ? 7000 : 4000);
}

// ---------------------------------------------------------------- Bilan
let vue, recu = 0, coupure = '', abonnement = null, occupe = false, sur = '', surDelai, dessine = '';
const ouverts = new Set(['neuf']);
const ecran = surPc ? 'pc' : 'telephone';
const situations = { question: 'pose une question', accord: 'attend ton accord', attente: 'attend ton intervention' };

const heure = (t) => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const ouvrable = (x) => x.repondre && x.etat !== 'accord';
/** Une phrase pour la situation, une autre pour le contexte. */
function resumer() {
  if (coupure) return ['Je n’arrive pas à joindre ton Mac.', (vue ? `Voici ce que je savais à ${heure(recu)}. ` : '') + 'Vérifie qu’il est allumé et que Tailscale est actif ici.', 'absent'];
  const neuf = vue.nouveau.total;
  const cours = (neuf ? `${neuf} ${neuf > 1 ? 'nouveautés' : 'nouveauté'}. ` : '') + travaux();
  const noms = (l) => [...new Set(l.map((x) => x.agent))];
  if (vue.attendent.length) {
    const n = noms(vue.attendent), ici = vue.attendent.filter(ouvrable).length, pc = vue.attendent.length - ici, v = vue.problemes.length;
    // D'abord ce qui peut se régler tout de suite, depuis ce téléphone.
    const actions = surPc ? [] : [ici && `${ici} ${ici > 1 ? 'réponses' : 'réponse'} ici`, vue.lecture?.ok === false && 'lecture incomplète', pc && `${pc} sur le Mac`, v && `${v} à vérifier`].filter(Boolean).map((x) => x.replaceAll(' ', '\u00a0'));
    return [enumerer(n) + (n.length > 1 ? ' t’attendent.' : ' t’attend.'), actions.join(' · ') || cours, 'attend'];
  }
  if (vue.problemes.length) { const n = noms(vue.problemes); return [n.length > 1 ? 'Des travaux sont à vérifier.' : `Un travail de ${n[0]} est à vérifier.`, cours, 'attend']; }
  if (vue.lecture?.ok === false) return ['Je ne vois pas tes agents.', `${vue.lecture.raison}. Dernière lecture : ${vue.lecture.dernier}.`, 'absent'];
  if (vue.rappels?.length) { const n = vue.rappels.length; return [n > 1 ? `Tu as ${n} rappels.` : 'Tu as un rappel.', cours, 'attend']; }
  if (vue.remis.length) { const n = vue.remis.length; return ['Rien à régler pour l’instant.', `${n > 1 ? n + ' affaires reviennent' : 'Une affaire revient'} plus tard. ` + cours, '']; }
  return ['Personne ne t’attend.', cours + (vue.limites.length ? ' Surveillance incomplète, détail en bas.' : ''), ''];
}
function entete(x, phrase) {
  const qui = el('p', '', 'qui'), quoi = el('span', phrase);
  if (x.nouveau) { const p = el('i', '', 'neuf'); p.setAttribute('role', 'img'); p.setAttribute('aria-label', 'Nouveau'); quoi.prepend(p); }
  qui.append(quoi, el('time', x.quand)); return qui;
}
/** Régler une affaire : chaque geste se défait depuis le message qui suit. */
function regler(x, choix) {
  void agir(() => veilleur('regler', { id: x.id, choix }), (r) => (choix === 'fait' ? 'C’est réglé.' : `Remis à plus tard : ${r.quand}.`), () => remettre(x));
}
const remettre = (x) => agir(() => veilleur('regler', { id: x.id, choix: 'remettre' }), 'De retour dans la liste.');
/** « Fait » manque pour un agent qui attend : seule ta réponse peut régler sa question. */
function gestes(x, nom, fait = true) {
  const d = el('div', '', 'gestes');
  for (const [choix, texte] of [...(fait ? [['fait', 'Fait']] : []), ...vue.plusTard.map((p) => [p.choix, p.texte])]) {
    const b = bouton(texte, () => regler(x, choix), 'lien'); b.setAttribute('aria-label', texte + ' : ' + nom); b.disabled = occupe || !!coupure; d.append(b);
  }
  return d;
}
/** Une question à laquelle répondre d'ici : la seule grande carte, avec le seul vrai bouton. */
function carte(x, phrase) {
  const c = el('article', '', 'carte');
  c.append(entete(x, x.agent + ' ' + phrase), el('h2', x.titre || x.projet));
  if (x.titre) c.append(el('p', x.projet, 'projet'));
  if (!surPc) c.append(bouton(x.etat === 'question' ? 'Lire la question' : 'Lire et répondre', () => ouvrirAgent(x)));
  c.append(gestes(x, x.titre || x.projet, false));
  return c;
}
function affaire(x, image) {
  const actif = x.lire && !surPc, a = actif ? bouton('', () => ouvrirAgent(x), 'affaire') : el('div', '', 'affaire'), d = el('div');
  const phrase = image === 'pc' ? (x.etat === 'accord' ? 'Accord sur le Mac, dans T3' : 'À régler sur le Mac') : x.motif || 'À vérifier';
  d.append(entete(x, phrase), el('h2', x.titre || x.projet), el('p', x.agent + ' · ' + x.projet, 'projet'));
  a.append(icone(image), d); if (actif) a.append(icone('suite'));
  const b = el('div', '', 'bloc'); b.append(a, gestes(x, x.titre || x.projet, image !== 'pc'));
  return b;
}
function textes(titre, sous) { const t = el('span', '', 'textes'); t.append(el('b', titre)); if (sous) t.append(el('small', sous)); return t; }
function sujet(cle, image, titre, apercu, contenu) {
  const d = el('details', '', 'sujet'), s = el('summary'), c = el('div', '', 'dedans');
  d.open = ouverts.has(cle); d.ontoggle = () => (d.open ? ouverts.add(cle) : ouverts.delete(cle));
  s.append(icone(image), textes(titre, apercu), icone('suite')); c.append(...contenu); d.append(s, c);
  return d;
}
function rang(titre, sous, fin, action) {
  const r = action ? bouton('', action, 'rang') : el('div', '', 'rang');
  r.append(textes(titre, sous)); if (fin) r.append(typeof fin === 'string' ? el('time', fin) : fin); if (action) r.append(icone('suite'));
  return r;
}
function rangSuivi(x) {
  const attente = sur === x.id;
  const b = bouton(attente ? 'Confirmer' : 'Annuler', () => {
    clearTimeout(surDelai);
    // Sans deuxième toucher, l'annulation s'oublie seule.
    if (!attente) { sur = x.id; surDelai = setTimeout(() => { sur = ''; dessiner(true); }, 6000); return dessiner(true); }
    sur = ''; void agir(() => veilleur('annuler', { id: x.id }), 'Annulé.');
  }, 'lien' + (attente ? ' danger' : ''));
  b.setAttribute('aria-label', (attente ? 'Confirmer l’annulation : ' : 'Annuler : ') + x.texte); b.disabled = occupe || !!coupure;
  return rang(x.texte, x.quand, b);
}
function lien(texte, action, danger) { const b = bouton(texte, action, 'lien' + (danger ? ' danger' : '')); b.disabled = occupe || !!coupure; return b; }
/** Ce qui a changé depuis la dernière visite, et rien d'autre. */
function sujetNeuf() {
  const { depuis, total: n, termines, changements } = vue.nouveau;
  const vu = lien('Tout vu', () => agir(() => veilleur('visite', { ou: ecran, jusqua: vue.nouveau.jusqua, tout: true }), 'C’est noté.'));
  const lignes = [...changements.map((x) => rang(x.titre, x.texte, x.quand)), ...termines.map(rangFini)];
  return sujet('neuf', 'neuf', n > 1 ? n + ' nouveautés' : '1 nouveauté', 'Depuis ' + depuis, [el('p', 'Depuis ' + depuis, 'date'), ...lignes, ...(n > lignes.length ? [rang('Et ' + (n - lignes.length) + ' de plus', 'Demande le détail à Dot')] : []), vu]);
}
const rangFini = (x) => rang(x.titre || x.projet, x.agent + ' a fini · ' + x.projet, x.quand, x.lire && !surPc ? () => ouvrirAgent(x) : null);
/** Préparer demain : cours, heure de départ, rappels du jour. */
function sujetDemain() {
  const d = vue.demain, l = [], rappels = vue.suivis.filter((s) => s.jour === d.date), ecole = !!d.cours?.length;
  if (!d.type && !rappels.length) return null;
  if (ecole) l.push(...d.cours.map((c) => rang((c.examen ? 'Examen · ' : '') + c.titre, '', c.heures)));
  else if (d.type) l.push(rang(majuscule(d.resume || 'Rien dans ton emploi du temps')));
  if (ecole) l.push(rang(d.depart ? 'Départ à ' + d.departDit : 'Heure de départ', d.trajet ? d.trajet + ' min de trajet' : 'Il me manque ton temps de trajet', lien(d.trajet ? 'Changer' : 'Régler', reglerTrajet)));
  if (d.depart && !d.rappelDepart) l.push(rang('Rappel de départ', 'Dix minutes avant, sur ton téléphone et ton Mac', lien('Me rappeler', () => agir(() => veilleur('depart', { active: true }), (r) => 'Je te rappelle de partir : ' + r.quand + '.'))));
  l.push(...rappels.map(rangSuivi));
  if (d.limite) l.push(rang('À vérifier', d.limite));
  if (!surPc) l.push(lien('Ajouter un rappel', () => { parler(d.ceMatin ? 'Rappelle-moi ce matin à ' : 'Rappelle-moi demain à '); zone.focus({ preventScroll: true }); }));
  const n = rappels.length, apercu = [ecole ? 'Cours à ' + d.cours[0].heures.split(' – ')[0] : majuscule(d.resume || ''), d.depart && 'départ à ' + d.departDit, n && n + (n > 1 ? ' rappels' : ' rappel')].filter(Boolean).join(' · ');
  return sujet('demain', 'depart', d.ceMatin ? 'Préparer ce matin' : 'Préparer demain', apercu || majuscule(d.jour), [el('p', majuscule(d.jour), 'date'), ...l]);
}
function reglerTrajet() {
  const f = el('form', '', 'trajet'), l = el('label', '', 'ligne'), i = el('input'), ok = el('button', 'Enregistrer', 'bouton');
  Object.assign(i, { type: 'number', inputMode: 'numeric', min: 0, max: 240, required: true, value: vue.demain.trajet || '' });
  l.append(el('span', 'Minutes de porte à porte, marge comprise'), i); f.append(l, ok);
  f.onsubmit = (e) => { e.preventDefault(); const minutes = Number(i.value); feuille.close(); void agir(() => veilleur('trajet', { minutes }), minutes ? 'Temps de trajet enregistré.' : 'Heure de départ désactivée.'); };
  montrer('trajet', 'Temps de trajet', el('p', 'Je calcule ton heure de départ à partir de ton premier cours. Mets 0 pour ne plus la voir.'), f);
}
function dessiner(force) {
  // L'heure du relevé change à chaque lecture : elle ne justifie pas de refaire la page sous le doigt.
  const neuf = JSON.stringify([vue, coupure, occupe, abonnement], (k, v) => (k === 'jusqua' ? undefined : k === 'plusTard' ? v.map((p) => p.choix) : v));
  if (!force && neuf === dessine) return; dessine = neuf;
  const [phrase, detail, humeur] = resumer();
  $('#phrase').textContent = phrase; $('#detail').textContent = detail; $('#orbe').className = 'orbe ' + humeur;
  $('#ressayer').hidden = !coupure;
  for (const b of document.querySelectorAll('[data-lieu]')) { b.setAttribute('aria-pressed', String(b.dataset.lieu === vue?.presence)); b.disabled = occupe || !vue || !!coupure; }
  $('#ecrire span').textContent = coupure ? 'Préparer un message' : 'Écris à Dot';
  if (!vue) return;
  const ici = vue.attendent.filter(ouvrable), ailleurs = [...vue.attendent.filter((x) => !ouvrable(x)).map((x) => affaire(x, 'pc')), ...vue.problemes.map((x) => affaire(x, 'verifier'))];
  const groupe = el('div', '', 'groupe'); groupe.append(...ailleurs);
  const echus = el('div', '', 'groupe');
  for (const x of vue.rappels || []) {
    const b = el('div', '', 'bloc'), a = el('div', '', 'affaire'), d = el('div');
    d.append(entete(x, 'Rappel'), el('h2', x.texte)); a.append(icone('suivi'), d); b.append(a, gestes(x, x.texte)); echus.append(b);
  }
  const total = echus.children.length + ici.length + ailleurs.length;
  $('#urgent').replaceChildren(...(total ? [el('h2', 'À régler · ' + total, 'section')] : []), ...(echus.children.length ? [echus] : []), ...ici.map((x) => carte(x, situations[x.etat] || 'attend')), ...(ailleurs.length ? [groupe] : []));
  if (!total && !surPc && !coupure) {
    const i = el('div', '', 'idees'); i.append(...['Qu’est-ce qui a avancé ?', ...(vue.journee?.demain ? ['J’ai quoi demain ?'] : [])].map((t) => bouton(t, () => { parler('', false); void envoyer(t); }, '')));
    $('#urgent').append(i);
  }
  const r = [];
  const alertes = [];
  if (!surPc && vue.presence === 'absent' && vue.alertes.cle && !relie()) {
    const d = el('div', '', 'sujet'), b = bouton('', reglages, '');
    b.append(icone('alerte'), textes('Alertes désactivées', 'Activer sur ce téléphone'), icone('suite')); d.append(b); alertes.push(d);
  }
  const { aujourdhui } = vue.journee || {};
  if (vue.remis.length) {
    const n = vue.remis.length;
    r.push(sujet('remis', 'suivi', n > 1 ? n + ' affaires remises à plus tard' : '1 affaire remise à plus tard', 'La prochaine revient : ' + vue.remis[0].quand, vue.remis.map((x) => { const b = lien('Remettre', () => remettre(x)); b.setAttribute('aria-label', 'Remettre dans la liste : ' + x.texte); return rang(x.texte, 'Revient : ' + x.quand, b); })));
  }
  if (vue.nouveau.total) r.push(sujetNeuf());
  const jour = [aujourdhui && sujet('jour', 'jour', 'Aujourd’hui', majuscule(aujourdhui), [rang(majuscule(aujourdhui))]), sujetDemain()].filter(Boolean);
  // L'après-midi, c'est demain qui compte.
  r.push(...(new Date().getHours() >= 14 ? jour.reverse() : jour));
  const n = vue.suivis.length, prochain = vue.suivis.find((x) => x.quand) || vue.suivis[0];
  r.push(sujet('suivi', 'suivi', n > 1 ? n + ' suivis et rappels' : n ? '1 suivi ou rappel' : 'Aucun rappel', n ? [prochain.texte, prochain.quand].filter(Boolean).join(' · ') : 'Dis-le à Dot, il s’en occupe', n ? vue.suivis.map(rangSuivi) : [rang('Dis par exemple', '« Rappelle-moi demain à 8 h de… », « Préviens-moi si un agent est bloqué » ou « Tous les soirs à 19 h, fais-moi le bilan ».')]));
  if (vue.courrier?.nonLus) {
    const n = vue.courrier.nonLus, l = vue.courrier.liste;
    // Question fixe : l'objet et l'expéditeur, écrits par des tiers, ne doivent jamais entrer dans un message de la personne.
    r.push(sujet('mail', 'mail', n >= 10 ? '10 mails non lus ou plus' : n > 1 ? n + ' mails non lus' : '1 mail non lu', l.map((m) => m.de).join(', '), [...l.map((m) => rang(m.de, m.objet || 'Sans objet', m.quand)), ...(surPc ? [] : [bouton('Demander un résumé à Dot', () => parler('Résume mes mails non lus.'), 'lien')])]));
  }
  if (vue.termines.length) { const n = vue.termines.length; r.push(sujet('fini', 'fini', n > 1 ? n + ' travaux déjà vus' : '1 travail déjà vu', vue.termines[0].titre || vue.termines[0].projet, vue.termines.map(rangFini))); }
  $('#reste').replaceChildren(...alertes, ...r);
  $('#periode').textContent = [...(vue.nouveau.total ? [] : ['Rien de neuf depuis ' + vue.nouveau.depuis]), ...(vue.nouveau.total || vue.termines.length ? [vue.periode.depuisLeDepart ? 'Depuis ton départ, ' + vue.periode.de : 'Bilan depuis ' + vue.periode.de] : []), ...(vue.attendent.length && vue.enCours ? [vue.enCours + (vue.enCours > 1 ? ' travaux en cours' : ' travail en cours')] : []), ...vue.limites].map((x) => x.replace(/\.$/, '')).join('. ') + '.';
  if ($('#feuille').open && $('#feuille').dataset.nom === 'reglages') reglages();
}
async function actualiser() {
  try { vue = await veilleur('etat?ou=' + ecran); recu = Date.now(); coupure = ''; } catch (e) { if (e.reseau || !vue) coupure = e.message; dessiner(); throw e; }
  dessiner(); noterVisite();
}
let montre = '', montreA = 0;
/** Dire au PC jusqu'où les nouveautés ont été montrées. Seulement si le bilan est vraiment à l'écran. */
function noterVisite() {
  if (document.hidden || !innerHeight || document.querySelector('.vue:not([hidden])')) return;
  const neuf = JSON.stringify([vue.nouveau.termines, vue.nouveau.changements, vue.problemes, vue.attendent].map((l) => l.map((x) => x.id || x.titre + x.quand)));
  if (neuf === montre && Date.now() - montreA < 240000) return;
  montre = neuf; montreA = Date.now(); veilleur('visite', { ou: ecran, jusqua: vue.nouveau.jusqua }).catch(() => { montre = ''; });
}
const travaux = () => (vue.enCours ? `${vue.enCours} ${vue.enCours > 1 ? 'travaux' : 'travail'} en cours.` : 'Aucun travail en cours.');
async function agir(fn, succes, defaire) {
  if (occupe) return; occupe = true; dessiner();
  let texte = succes, rate = false;
  try { const r = await fn(); if (typeof succes === 'function') texte = succes(r); } catch (e) { texte = e.message; rate = true; }
  occupe = false;
  await actualiser().catch((e) => { texte = e.message; rate = true; });
  dessiner(true); dire(texte, rate, rate ? null : defaire);
}
const reponses = { maison: 'Bon retour. Voici ce qui s’est passé.', absent: 'Noté, bonne route.', jeu: 'Noté, bon jeu. Rien ne s’affichera.', nuit: 'Bonne nuit. Les alertes attendent demain.' };
for (const b of document.querySelectorAll('[data-lieu]')) b.onclick = () => agir(() => veilleur('presence', { mode: b.dataset.lieu }), reponses[b.dataset.lieu]);
$('#ressayer').onclick = () => { $('#orbe').classList.add('pense'); void actualiser().catch(() => $('#orbe').classList.remove('pense')); };

// ---------------------------------------------------------------- Feuilles et alertes
const feuille = $('#feuille');
function montrer(nom, titre, ...contenu) {
  feuille.dataset.nom = nom; $('#feuille-titre').textContent = titre; $('#feuille-corps').replaceChildren(...contenu);
  if (!feuille.open) feuille.showModal();
}
$('#fermer').onclick = () => feuille.close();
// Le bord intérieur de la feuille fait partie d'elle : seul un toucher vraiment dehors la ferme.
feuille.onclick = (e) => { const r = feuille.getBoundingClientRect(); if (e.target === feuille && (e.clientY < r.top || e.clientX < r.left || e.clientX > r.right)) feuille.close(); };
feuille.onclose = () => document.body.append($('#message'));
const octets = (x) => Uint8Array.from(atob(x.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(x.length / 4) * 4, '=')), (c) => c.charCodeAt(0));
const possible = () => isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const installee = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const relie = () => !!(abonnement && vue?.alertes.appareils.includes(abonnement.id));
async function identifiant(s) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s.endpoint));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}
function reglages() {
  const c = [el('h3', 'Alertes sur ce téléphone')];
  if (!vue) c.push(el('p', 'Réglages indisponibles : ton Mac ne répond pas.'));
  else if (!vue.alertes.cle) c.push(el('p', 'Alertes indisponibles : l’extension d’envoi manque sur le Mac.'));
  else if (!possible()) {
    const ol = el('ol'); for (const t of ['Touche Partager dans Safari.', 'Choisis « Sur l’écran d’accueil », puis Ajouter.', 'Ouvre Dot avec sa nouvelle icône.']) ol.append(el('li', t));
    c.push(el('p', 'Pour recevoir des alertes sur iPhone, pose Dot sur l’écran d’accueil :'), ol);
  } else if (!relie()) {
    c.push(el('p', 'Quand tu es noté Absent, tu seras prévenu si un agent est bloqué ou t’attend. L’alerte ne dit ni le projet ni l’agent.'), bouton('Activer les alertes', activer));
    if (!installee()) c.push(el('small', 'Sur iPhone, ouvre d’abord Dot depuis l’écran d’accueil.', 'pied'));
  } else {
    const l = el('label', '', 'ligne'), i = el('input'); i.type = 'checkbox'; i.setAttribute('role', 'switch'); i.checked = vue.absence;
    i.onchange = () => agir(() => veilleur('absence', { active: i.checked }), i.checked ? 'Surveillance des absences activée.' : 'Surveillance des absences coupée.');
    l.append(el('span', 'Me prévenir pendant mes absences si un agent est bloqué ou m’attend'), i);
    c.push(l, bouton('Envoyer un essai', () => agir(async () => { const { joints } = await veilleur('essai', { id: abonnement.id }); if (!joints) throw Error('L’essai n’est pas parti. Réactive les alertes.'); }, 'Essai envoyé, il arrive dans quelques secondes.'), 'bouton leger'), bouton('Couper sur ce téléphone', couper, 'bouton leger'));
  }
  for (const b of c) if (b.matches('button')) b.disabled = occupe;
  const nexus = el('a', 'Ouvrir NEXUS', 'pied'); nexus.href = '/';
  montrer('reglages', 'Réglages', ...c, nexus);
}
$('#reglages').onclick = reglages;
const activer = () => agir(async () => {
  // La demande doit suivre directement le toucher, sinon iOS la refuse.
  const accord = await Notification.requestPermission();
  if (accord !== 'granted') throw Error('Notifications refusées. Autorise-les dans Réglages → Notifications → Dot.');
  await navigator.serviceWorker.register('/m/sw.js', { scope: '/m/', updateViaCache: 'none' });
  const reg = await navigator.serviceWorker.ready;
  const cle = octets(vue.alertes.cle);
  let s = await reg.pushManager.getSubscription();
  if (s && String(new Uint8Array(s.options.applicationServerKey)) !== String(cle)) { await s.unsubscribe(); s = null; }
  s ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: cle });
  const { endpoint, keys } = s.toJSON();
  const { id } = await veilleur('abonner', { appareil: { endpoint, keys } });
  abonnement = { id };
  await veilleur('absence', { active: true });
}, 'Alertes activées. Passe en Absent quand tu pars.');
const couper = () => agir(async () => {
  const s = await (await navigator.serviceWorker.getRegistration('/m/'))?.pushManager.getSubscription();
  await veilleur('retirer', { id: abonnement.id }); await s?.unsubscribe(); abonnement = null;
}, 'Alertes coupées sur ce téléphone.');

// ---------------------------------------------------------------- Discussion
const zone = $('#discussion textarea'), fil = $('#fil');
let echange = { messages: [] }, lu = false, empreinte = '', minuteur, attente = null, panne = '', correction = false, garde = '';
// Durée de vie d'un brouillon côté PC. Passé ce délai, « Oui, envoie » serait refusé.
const VALABLE = 120000;
function enLigne(cible, texte) {
  for (const m of texte.matchAll(/\*\*([^*]+)\*\*|`([^`]+)`|([^*`]+|[*`])/g)) cible.append(m[1] ? el('strong', m[1]) : m[2] ? el('code', m[2]) : m[3]);
}
function rendre(texte) {
  const b = el('div', '', 'dot'); let ul = null, p = null, cite = null;
  for (const brut of texte.split('\n')) {
    const l = brut.trim(), puce = /^(?:[-*•]|\d+[.)])\s+(.*)$/.exec(l);
    if (!l) { ul = p = cite = null; continue; }
    if (puce) { p = cite = null; if (!ul) b.append((ul = el('ul'))); const li = el('li'); enLigne(li, puce[1]); ul.append(li); continue; }
    ul = null;
    // Citation : le texte exact que Dot propose d'envoyer.
    if (/^>\s?/.test(l)) { p = null; if (cite) cite.append(el('br')); else b.append((cite = el('p', '', 'cite'))); enLigne(cite, l.replace(/^>\s?/, '')); continue; }
    cite = null;
    if (p) p.append(el('br')); else b.append((p = el('p')));
    enLigne(p, l.replace(/^#{1,4}\s+/, ''));
  }
  return b;
}
function moment(a) {
  const d = new Date(a), jours = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(a).setHours(0, 0, 0, 0)) / 86400000);
  const jour = jours === 0 ? '' : jours === 1 ? 'Hier, ' : d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }) + ', ';
  return majuscule(jour + d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }));
}
function accueilDuFil() {
  const v = el('div', '', 'vide'), propositions = ['Qui a besoin de moi ?', 'Qu’est-ce qui a avancé ?'];
  if (vue?.journee) propositions.push('J’ai quoi demain ?');
  if (vue?.courrier) propositions.push('Résume mes mails non lus.');
  v.append(el('i', '', 'orbe'), el('h3', 'Je t’écoute.'), ...propositions.map((t) => bouton(t, () => envoyer(t), '')));
  return v;
}
function dessinerFil() {
  const b = $('#envoyer'); b.disabled = !!attente || (!echange.occupe && !zone.value.trim());
  if (b.dataset.arret !== String(!!echange.occupe)) { b.dataset.arret = String(!!echange.occupe); b.replaceChildren(icone(echange.occupe ? 'arret' : 'envoi')); b.setAttribute('aria-label', echange.occupe ? 'Arrêter la réponse' : 'Envoyer'); }
  $('#titre').textContent = echange.titre || 'Dot';
  const expire = Date.now() - Date.parse(echange.messages.at(-1)?.a) > VALABLE;
  const neuf = JSON.stringify([echange, attente, panne, lu, correction, expire]);
  if (neuf === empreinte) return; empreinte = neuf;
  const enBas = fil.scrollHeight - fil.scrollTop - fil.clientHeight < 90;
  const l = [], note = (texte, classe = 'note') => l.push([classe + texte, () => el('p', texte, classe)]);
  if (echange.titre) note('Suite de ton fil du Mac. Dot se souvient du début, même s’il n’est pas affiché ici.');
  if (lu && !echange.messages.length && !attente && !echange.titre && !panne) l.push(['vide' + !!vue, accueilDuFil]);
  let avant = 0;
  for (const m of echange.messages) {
    const t = Date.parse(m.a); if (t && t - avant > 1800000) l.push(['heure' + m.a, () => el('time', moment(m.a), 'jour')]); avant = t || avant;
    l.push([m.de + m.texte, () => (m.de === 'moi' ? el('div', m.texte, 'moi') : rendre(m.texte))]);
    if (m.fini === 'interrompu') note(m.raison || 'Réponse interrompue. Vérifie si l’action a été faite avant de redemander.', 'note erreur');
  }
  const dernier = echange.messages.at(-1);
  if (attente && !(dernier?.de === 'moi' && dernier.texte === attente.texte)) l.push(['moi' + attente.texte, () => el('div', attente.texte, 'moi')]);
  // Accord que Dot vient de demander, le texte à envoyer est juste au-dessus. Le Mac revérifie tout avant d'envoyer.
  if (!echange.occupe && !attente && !panne && dernier?.de === 'dot' && /oui,\s+envoie/i.test(dernier.texte) && !/aucun envoi|non reconnu|ne renvoie pas|pas été envoyé/i.test(dernier.texte)) {
    if (expire) note('Ce texte n’est plus valable, il fallait répondre dans les deux minutes. Demande à Dot de le préparer à nouveau.');
    else if (correction) l.push(['correction', () => { const d = el('div', '', 'correction'); d.append(el('span', 'Dis ce qu’il faut changer. Rien n’est envoyé.'), bouton('Garder ce texte', () => corriger(false), 'lien')); return d; }]);
    else l.push(['accord', () => { const a = el('div', '', 'accord'); a.append(bouton('Oui, envoie', () => envoyer('Oui, envoie')), bouton('Modifier', () => corriger(true), 'bouton leger')); return a; }]);
  }
  if (echange.partiel) l.push(['dot' + echange.partiel, () => rendre(echange.partiel)]);
  else if (echange.occupe || attente) { const t = echange.statut || 'Envoi…'; l.push(['pensee' + t, () => { const p = el('div', '', 'pensee'); p.append(el('i', '', 'orbe pense'), el('span', t)); return p; }]); }
  if (echange.ouvertSurPc) note('Ce fil est ouvert sur le Mac. Ferme Dot là-bas ou commence un nouveau fil.');
  if (panne) note(panne, 'note erreur');
  // Une réponse qui s'écrit n'est annoncée qu'une fois finie.
  fil.setAttribute('aria-busy', String(!!echange.occupe));
  poser(fil, l);
  if (enBas) fil.scrollTop = fil.scrollHeight;
}
/** Ne refait que ce qui a changé : ni saut, ni bouton perdu sous le doigt, ni relecture de tout le fil à voix haute. */
function poser(parent, liste) {
  liste.forEach(([cle, creer], i) => {
    const n = parent.children[i]; if (n?.cle === cle) return;
    const e = creer(); e.cle = cle; if (n) n.replaceWith(e); else parent.append(e);
  });
  while (parent.children.length > liste.length) parent.lastElementChild.remove();
}
function corriger(oui) { correction = oui; zone.placeholder = oui ? 'Que veux-tu changer ?' : 'Écris à Dot'; if (oui) zone.focus(); dessinerFil(); fil.scrollTop = fil.scrollHeight; }
const discute = () => !$('#discussion').hidden;
async function lire() {
  clearTimeout(minuteur);
  try { echange = await telephone('etat'); lu = true; panne = ''; } catch (e) { panne = e.message; }
  dessinerFil();
  if (!document.hidden && discute()) minuteur = setTimeout(lire, echange.occupe ? 900 : 15000);
}
async function envoyer(direct) {
  if (echange.occupe) { if (!direct) { await telephone('arreter', {}).catch((e) => { panne = e.message; }); await lire(); } return; }
  const texte = direct || zone.value.trim(); if (!texte || attente) return;
  // Même clé pour chaque essai : après une coupure réseau, le Mac reconnaît la demande et ne la traite qu'une fois.
  correction = false; attente = { texte, cle: crypto.randomUUID() }; if (!direct) { zone.value = garde; garde = ''; } zone.placeholder = 'Écris à Dot'; ajuster(); panne = ''; dessinerFil(); fil.scrollTop = fil.scrollHeight;
  for (let essai = 0; ; essai++) {
    try { await telephone('envoyer', { texte, cle: attente.cle }); break; } catch (e) {
      if (e.reseau && essai < 2) { await new Promise((r) => setTimeout(r, 1500)); continue; }
      if (!direct) zone.value = [texte, zone.value].filter(Boolean).join('\n'); attente = null; panne = e.message; ajuster(); dessinerFil(); return;
    }
  }
  attente = null; await lire(); fil.scrollTop = fil.scrollHeight;
}
function ajuster(z = zone) {
  z.style.height = 'auto'; z.style.height = z.scrollHeight + 'px';
  if (z !== zone) $('#agent .envoi').disabled = !z.value.trim() || !!fiche.attend; else $('#envoyer').disabled = !!attente || (!echange.occupe && !zone.value.trim());
}
$('#discussion form').onsubmit = (e) => { e.preventDefault(); void envoyer(); };
zone.oninput = () => ajuster();
zone.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && matchMedia('(pointer: fine)').matches) { e.preventDefault(); void envoyer(); } };
$('#fils').onclick = async () => {
  const note = el('p', 'Lecture des fils du Mac…');
  const faire = async (nom, corps) => { try { await telephone(nom, corps); feuille.close(); empreinte = ''; await lire(); } catch (e) { note.textContent = e.message; } };
  montrer('fils', 'Fils', bouton('Nouveau fil', () => faire('nouveau', {})), note);
  note.style.marginTop = '16px';
  try {
    const d = await telephone('fils');
    note.textContent = d.ouvertSurPc ? 'Dot est ouvert sur le Mac. Ferme-le là-bas pour reprendre un de ses fils ici.' : d.fils.length ? 'Reprendre un fil du Mac' : 'Aucun autre fil enregistré.';
    note.after(...d.fils.map((f) => rang(f.titre, f.date, '', () => faire('reprendre', { id: f.id }))));
  } catch (e) { note.textContent = e.message; }
};

// ---------------------------------------------------------------- Répondre à un agent
// La personne lit et répond elle-même : aucun modèle, aucun quota. Le Mac revérifie le tour et la question avant d'envoyer.
let fiche = { ref: '' };
const brouillons = new Map();
const formAgent = $('#agent form'), zoneAgent = $('#agent textarea'), filAgent = $('#agent-fil');
function ouvrirAgent(x) { history.pushState({ bilan: true, x: { agent: x.agent, projet: x.projet } }, '', '#agent=' + x.ref); afficher(); }
function etape(suite) { Object.assign(fiche, suite); dessinerAgent(); }
async function lireAgent(ref) {
  const f = (fiche = { ref, etape: 'lecture', ...(history.state?.x || {}) });
  zoneAgent.value = brouillons.get(ref) || ''; dessinerAgent(); filAgent.scrollTop = 0;
  try { const vu = await telephone('agent/lire', { ref }); if (fiche === f) etape({ etape: 'reponse', vu, agent: vu.agent, projet: vu.projet }); } catch (e) { if (fiche === f) etape({ etape: 'erreur', texte: e.message }); }
}
async function relire(texte) {
  const f = fiche; if (!texte.trim() || !f.vu?.reponsePossible || f.attend) return;
  zoneAgent.blur(); brouillons.set(f.ref, texte); etape({ attend: true, avis: '' });
  try { const d = await telephone('agent/preparer', { ref: f.ref, texte }); if (fiche === f) etape({ etape: 'relecture', attend: false, d, fin: Date.now() + d.duree * 1000 - 5000 }); } catch (e) { if (fiche === f) etape({ attend: false, avis: e.message }); }
  if (fiche !== f) return;
  filAgent.scrollTop = filAgent.scrollHeight;
  // Passé ce délai, le Mac refuserait ce brouillon : le dire avant que la personne touche le bouton.
  if (f.d) setTimeout(() => { if (fiche === f && f.etape === 'relecture' && Date.now() >= f.fin) dessinerAgent(); }, f.fin - Date.now() + 50);
}
async function partir() {
  const f = fiche; if (f.etape !== 'relecture' || Date.now() >= f.fin) return;
  etape({ etape: 'envoi' });
  for (let essai = 0; ; essai++) {
    try { await telephone('agent/repondre', { brouillon: f.d.brouillon }); brouillons.delete(f.ref); if (fiche === f) etape({ etape: 'fait', a: Date.now() }); else dire('Réponse reçue par ' + f.agent + '.'); return; } catch (e) {
      // Même brouillon : le Mac rend le résultat du premier envoi, il ne recommence pas.
      if (e.reseau && essai < 3) { await new Promise((r) => setTimeout(r, 1500)); continue; }
      const texte = e.reseau ? 'Je ne sais pas si ta réponse est partie : le Mac ne répond plus. Vérifie le fil dans T3 avant de la renvoyer.' : e.message;
      if (fiche === f) etape({ etape: 'erreur', texte }); else dire(texte, true); return;
    }
  }
}
function dessinerAgent() {
  const f = fiche, v = f.vu, l = [], note = (t, c = 'note') => l.push([c + t, () => el('p', t, c)]);
  $('#agent-titre').textContent = f.agent || 'Agent';
  const ecrire = f.etape === 'reponse' && v.reponsePossible; formAgent.hidden = !ecrire;
  if (ecrire) { zoneAgent.placeholder = v.questions.length ? 'Ou écris ta réponse' : 'Écris à ' + f.agent; ajuster(zoneAgent); }
  if (f.etape === 'lecture') l.push(['charge', () => { const p = el('div', '', 'pensee'); p.append(el('i', '', 'orbe pense'), el('span', 'Je lis le fil…')); return p; }]);
  if (v) {
    l.push(['tete', () => el('p', [v.projet, v.titre].filter(Boolean).join(' · '), 'sousligne')]);
    const message = v.derniersMessagesAgent.at(-1);
    // Une question se suffit souvent : le message qui la précède reste à portée, replié s'il est long.
    if (message && v.questions.length && message.length > 700) l.push(['contexte', () => { const d = el('details'); d.append(el('summary', 'Lire son message'), rendre(message)); return d; }]);
    else if (message) l.push(['message', () => rendre(message)]);
    v.questions.forEach((q, i) => l.push(['q' + i + f.etape + f.attend, () => {
      const d = el('div', '', 'question'); d.append(el('h3', q.texte));
      q.choix.forEach((choix, k) => {
        const b = v.reponsePossible && f.etape === 'reponse' ? bouton('', () => (q.plusieurs ? cocher(b, choix) : relire(choix)), 'choix') : el('div', '', 'choix');
        b.append(el('b', choix)); if (q.details?.[k]) b.append(el('small', q.details[k]));
        if (b.matches('button')) { b.disabled = !!f.attend; if (q.plusieurs) b.setAttribute('aria-pressed', String(zoneAgent.value.split('\n').includes(choix))); }
        d.append(b);
      });
      return d;
    }]));
    if (f.etape === 'reponse' && !v.reponsePossible) note(/approbation/.test(v.etat) ? 'Cet accord se donne sur le Mac, dans T3.' : v.questions.length > 1 ? 'Plusieurs questions à la fois : réponds-y sur le Mac, dans T3.' : /terminé/.test(v.etat) ? 'Son travail est fini, mais T3 garde ce fil en attente. Tu peux le lire ici. Pour lui répondre, ouvre-le dans T3 sur le Mac.' : 'Ce fil ne peut pas recevoir de réponse d’ici. Ouvre-le dans T3.');
  }
  if (f.attend) note('Je prépare ta réponse…');
  if (f.avis) note(f.avis, 'note erreur');
  if (f.etape === 'relecture') {
    const perime = Date.now() >= f.fin;
    l.push(['relecture' + f.d.brouillon + perime, () => {
      const d = el('div', '', 'relecture'), a = el('div', '', 'accord');
      d.append(el('p', `À ${f.d.agent} · ${f.d.projet}`, 'note'), el('p', f.d.texte, 'cite'));
      if (perime) a.append(bouton('Relire à nouveau', () => { etape({ etape: 'reponse' }); void relire(f.d.texte); }));
      else a.append(bouton('Oui, envoie', partir));
      a.append(bouton('Modifier', () => { zoneAgent.value = f.d.texte; etape({ etape: 'reponse' }); zoneAgent.focus(); }, 'bouton leger')); d.append(a); return d;
    }]);
  }
  if (f.etape === 'envoi') l.push(['envoi', () => { const p = el('div', '', 'pensee'); p.append(el('i', '', 'orbe pense'), el('span', 'J’envoie à ' + f.agent + '…')); return p; }]);
  if (f.etape === 'fait') l.push(['fait', () => { const d = el('div', '', 'relecture'); d.append(el('p', f.d.texte, 'cite'), el('p', `Reçu par ${f.agent} à ${heure(f.a)}.`, 'note'), bouton('Retour au bilan', $('#agent-retour').onclick)); return d; }]);
  if (f.etape === 'erreur') { note(f.texte, 'note erreur'); l.push(['relire', () => bouton('Relire le fil', () => lireAgent(f.ref), 'bouton leger')]); }
  if (['reponse', 'erreur'].includes(f.etape) && !f.attend) l.push(['conseil', () => bouton('Demander conseil à Dot', () => parler(`Aide-moi à répondre à ${f.agent || 'mon agent'} sur ${f.projet || 'mon projet'}.`), 'lien')]);
  poser(filAgent, l);
}
/** Question à plusieurs réponses : chaque choix ajoute ou retire sa ligne. */
function cocher(b, choix) {
  const lignes = zoneAgent.value.split('\n').filter(Boolean), i = lignes.indexOf(choix); if (i < 0) lignes.push(choix); else lignes.splice(i, 1);
  zoneAgent.value = lignes.join('\n'); b.setAttribute('aria-pressed', String(i < 0)); brouillons.set(fiche.ref, zoneAgent.value); ajuster(zoneAgent);
}
formAgent.onsubmit = (e) => { e.preventDefault(); void relire(zoneAgent.value); };
zoneAgent.oninput = () => { brouillons.set(fiche.ref, zoneAgent.value); ajuster(zoneAgent); };

// ---------------------------------------------------------------- Passage de l'un à l'autre
let hauteur = 0;
function parler(texte = '', clavier = true) {
  // Une question proposée ne fait pas perdre un message commencé : il revient après l'envoi.
  if (texte) { if (zone.value.trim() && zone.value !== texte) garde ||= zone.value; zone.value = texte.slice(0, 400); }
  if (location.hash !== '#fil') history.pushState({ bilan: true }, '', '#fil');
  afficher();
  // Dans le même toucher, sinon iOS n'ouvre pas le clavier. Une question proposée se relit d'abord, clavier fermé.
  if (!texte && clavier) zone.focus({ preventScroll: true });
}
function afficher() {
  const cible = surPc ? '' : location.hash === '#fil' ? 'discussion' : /^#agent=[0-9a-f]{12}$/.test(location.hash) ? 'agent' : '';
  const ouvrir = !!cible, ref = cible === 'agent' ? location.hash.slice(7) : '', avant = document.querySelector('.vue:not([hidden])')?.id || '';
  if (cible === avant && ref === fiche.ref) return;
  if (feuille.open) feuille.close();
  if (ouvrir && !avant) { hauteur = scrollY; document.body.style.setProperty('--garde', -hauteur + 'px'); }
  if (cible !== avant) document.activeElement?.blur?.();
  $('#discussion').hidden = cible !== 'discussion'; $('#agent').hidden = cible !== 'agent'; if (cible !== 'agent') fiche = { ref: '' }; $('#accueil').inert = $('#appel-dot').inert = ouvrir; document.body.classList.toggle('parle', ouvrir); if (!ouvrir) scrollTo(0, hauteur);
  if (cible === 'agent') { clearTimeout(minuteur); void lireAgent(ref); return; }
  if (ouvrir) { ajuster(); void lire().then(() => { fil.scrollTop = fil.scrollHeight; }); } else { clearTimeout(minuteur); void actualiser().catch(() => {}); }
}
$('#ecrire').onclick = () => parler();
$('#retour').onclick = $('#agent-retour').onclick = () => { if (history.state?.bilan) history.back(); else { history.replaceState(null, '', location.pathname); afficher(); } };
addEventListener('popstate', afficher);
// iOS ne réduit pas la page quand le clavier s'ouvre : suivre la partie réellement visible.
const visible = window.visualViewport;
function suivreClavier() {
  if (visible.scale > 1.01) return;
  const fil = document.querySelector('.vue:not([hidden]) .fil') || $('#fil');
  const s = document.documentElement, ouvert = !!document.activeElement?.matches('.vue textarea') && innerHeight - visible.height > 80;
  const enBas = fil.scrollHeight - fil.scrollTop - fil.clientHeight < 90;
  document.body.classList.toggle('clavier', ouvert);
  if (ouvert) { s.style.setProperty('--haut', visible.height + 'px'); s.style.setProperty('--decale', visible.offsetTop + 'px'); if (enBas) fil.scrollTop = fil.scrollHeight; } else { s.style.removeProperty('--haut'); s.style.removeProperty('--decale'); }
}
visible?.addEventListener('resize', suivreClavier); visible?.addEventListener('scroll', suivreClavier);
for (const quand of ['focusin', 'focusout']) document.addEventListener(quand, () => visible && setTimeout(suivreClavier, 60));

setInterval(() => { if (!document.hidden && !occupe && !sur && !document.querySelector('.vue:not([hidden])')) actualiser().catch(() => {}); }, 30000);
addEventListener('visibilitychange', () => { if (document.hidden || occupe) return; if (discute()) void lire(); else if (!fiche.ref) void actualiser().catch(() => {}); });
// Venu d'un lien : proposer la question, sans l'envoyer à la place de la personne.
const propose = parametres.get('texte');
if (propose) { zone.value = propose.slice(0, 400); history.replaceState(null, '', location.pathname + '#fil'); }
afficher();
if (!surPc && possible()) {
  const s = await (await navigator.serviceWorker.getRegistration('/m/').catch(() => null))?.pushManager.getSubscription().catch(() => null);
  if (s) abonnement = { id: await identifiant(s) };
}
await actualiser().catch(() => {});
if (discute()) { empreinte = ''; dessinerFil(); }
