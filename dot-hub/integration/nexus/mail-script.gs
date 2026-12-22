/**
 * DOT · Courrier (Google Apps Script). Tourne dans TON compte Google, pour Dot sur ton Mac.
 *
 * Ce qu'il permet : chercher et lire tes mails, répondre ou écrire à UNE personne, en texte simple.
 * Ce qu'il ne sait pas faire, même si on le lui demande : supprimer, transférer, mettre en copie, joindre un fichier.
 * Limites appliquées ici, chez Google : 10 envois par jour, dont 3 à des personnes jamais contactées.
 *
 * Chaque demande est signée avec une clé que seul ton Mac connaît. Sans elle, le script répond « refus ».
 * Installation : voir les étapes données par Claude. Pour tout couper : exécuter « couper » ou supprimer le projet.
 */
var ENVOIS_PAR_JOUR = 10;
var INCONNUS_PAR_JOUR = 3;

/** À exécuter une fois, avant le déploiement. Google demande l'autorisation, puis la clé s'affiche en bas. */
function cle() {
  var p = PropertiesService.getScriptProperties();
  GmailApp.getInboxUnreadCount();
  if (!p.getProperty('cle')) p.setProperty('cle', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
  Logger.log('TA CLÉ (à copier) :\n' + p.getProperty('cle'));
}
/** Coupe l'accès : l'ancienne clé ne marche plus. */
function couper() {
  PropertiesService.getScriptProperties().deleteAllProperties();
  Logger.log('Accès coupé. Exécute « cle » pour en créer un nouveau.');
}

function doGet() { return repondre({ erreur: 'refus' }); }
function doPost(e) {
  try {
    var brut = (e && e.postData && e.postData.contents) || '';
    if (brut.length > 20000) return repondre({ erreur: 'refus' });
    var enveloppe;
    try { enveloppe = JSON.parse(brut) || {}; } catch (x) { return repondre({ erreur: 'refus' }); }
    var secret = PropertiesService.getScriptProperties().getProperty('cle');
    if (!secret || typeof enveloppe.corps !== 'string' || !egal(signer(enveloppe.corps, secret), String(enveloppe.signature))) return repondre({ erreur: 'refus' });
    var d = JSON.parse(enveloppe.corps);
    // Une demande interceptée ou retrouvée plus tard ne peut pas être rejouée.
    if (Math.abs(Date.now() - Number(d.heure)) > 5 * 60000 || !/^[0-9a-f-]{36}$/.test(String(d.numero))) return repondre({ erreur: 'refus' });
    if (d.action === 'chercher') return repondre(chercher(d));
    if (d.action === 'lire') return repondre(lire(d));
    if (d.action === 'connu') return repondre({ connu: connu(adresseSeule(d.adresse)) });
    if (d.action === 'envoyer') return repondre(envoyer(d));
    return repondre({ erreur: 'Demande inconnue.' });
  } catch (x) {
    return repondre({ erreur: x && x.expose ? x.message : 'Gmail n’a pas répondu.' });
  }
}
function repondre(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function refuser(m) { var x = new Error(m); x.expose = true; throw x; }
function signer(texte, secret) {
  return Utilities.computeHmacSha256Signature(texte, secret, Utilities.Charset.UTF_8).map(function (o) { return ('0' + (o & 255).toString(16)).slice(-2); }).join('');
}
function egal(a, b) {
  if (a.length !== b.length) return false;
  var n = 0;
  for (var i = 0; i < a.length; i++) n |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return n === 0;
}
function adresseSeule(s) {
  var m = /<([^<>\s]+@[^<>\s]+)>\s*$/.exec(String(s)) || /^\s*([^<>\s,;]+@[^<>\s,;]+)\s*$/.exec(String(s));
  if (!m) return '';
  var a = m[1].toLowerCase();
  return /^[a-z0-9._%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(a) ? a : '';
}
function resume(m) {
  return { id: m.getId(), de: m.getFrom(), a: m.getTo().slice(0, 200), objet: m.getSubject().slice(0, 200), date: m.getDate().toISOString(), nonLu: m.isUnread(), pieces: m.getAttachments({ includeInlineImages: false }).map(function (p) { return p.getName(); }).slice(0, 8) };
}
function chercher(d) {
  var n = Math.min(15, Math.max(1, Number(d.nombre) || 8));
  var requete = String(d.requete || 'in:inbox').slice(0, 300);
  if (/in:\s*(anywhere|spam|trash)/i.test(requete)) refuser('Recherche limitée aux mails normaux.');
  return { mails: GmailApp.search(requete, 0, n).map(function (f) { var l = f.getMessages(); return resume(l[l.length - 1]); }) };
}
function message(id) {
  if (!/^[0-9a-f]{10,20}$/.test(String(id))) refuser('Mail introuvable.');
  try { return GmailApp.getMessageById(id); } catch (x) { refuser('Mail introuvable.'); }
}
function lire(d) {
  var m = message(d.id), r = resume(m), t = m.getPlainBody().replace(/\r/g, '');
  r.texte = t.slice(0, 6000);
  r.coupe = t.length > 6000;
  r.repondreA = adresseSeule(m.getReplyTo() || m.getFrom());
  return r;
}
function connu(a) {
  return !!a && (GmailApp.search('in:sent to:' + a, 0, 1).length > 0 || GmailApp.search('in:inbox from:' + a, 0, 1).length > 0);
}
function envoyer(d) {
  var verrou = LockService.getScriptLock();
  verrou.waitLock(20000);
  try {
    var p = PropertiesService.getScriptProperties();
    var jour = Utilities.formatDate(new Date(), 'Europe/Paris', 'yyyy-MM-dd');
    var suivi = JSON.parse(p.getProperty('envois') || '{}');
    if (suivi.jour !== jour) suivi = { jour: jour, total: 0, inconnus: 0, numeros: (suivi.numeros || []).slice(-20) };
    // Le Mac peut redemander après une coupure : le même envoi ne part qu'une fois.
    if (suivi.numeros.indexOf(d.numero) >= 0) return { envoye: true, deja: true };
    if (suivi.total >= ENVOIS_PAR_JOUR) refuser('Limite de ' + ENVOIS_PAR_JOUR + ' envois atteinte pour aujourd’hui.');
    var a = adresseSeule(d.a), texte = String(d.texte || '');
    if (!a) refuser('Un seul destinataire, avec une adresse complète.');
    if (!texte.trim() || texte.length > 5000) refuser('Texte de 1 à 5 000 caractères attendu.');
    var origine = d.id ? message(d.id) : null;
    if (origine && adresseSeule(origine.getReplyTo() || origine.getFrom()) !== a) refuser('Le destinataire ne correspond pas à ce mail.');
    var nouveau = !origine && !connu(a);
    if (nouveau && d.adresseTapee !== true) refuser('Tu n’as jamais écrit à cette personne. Tape son adresse toi-même.');
    if (nouveau && suivi.inconnus >= INCONNUS_PAR_JOUR) refuser('Limite de nouveaux destinataires atteinte pour aujourd’hui.');
    var objet = String(d.objet || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
    if (!origine && !objet) refuser('Il manque l’objet.');
    // Compter avant d'envoyer : en cas d'arrêt au milieu, mieux vaut un envoi en moins qu'un doublon.
    suivi.total++;
    if (nouveau) suivi.inconnus++;
    suivi.numeros.push(d.numero);
    p.setProperty('envois', JSON.stringify(suivi));
    if (origine) origine.reply(texte);
    else GmailApp.sendEmail(a, objet, texte);
    return { envoye: true, a: a, restant: ENVOIS_PAR_JOUR - suivi.total };
  } finally {
    verrou.releaseLock();
  }
}
