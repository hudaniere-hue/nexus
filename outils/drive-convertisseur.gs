/**
 * NEXUS — convertisseur Google Docs -> fichiers .md (Google Apps Script)
 *
 * Rôle : Gemini dans Google Drive ne sait créer que des Google Docs. Ce script,
 * qui tourne dans TON compte Google, copie chaque Google Doc placé sous le
 * dossier « NEXUS » de Mon Drive en vrai fichier texte .md, dans le même dossier.
 * Google Drive pour ordinateur le fait ensuite descendre sur G:\ où NEXUS le lit.
 *
 *   Doc « reponse-1.md » (ou « reponse-1 »)  ->  fichier « reponse-1.md »
 *
 * Installation (une seule fois) :
 *   1. script.google.com -> Nouveau projet -> coller tout ce fichier à la place du contenu.
 *   2. Choisir la fonction « installer » en haut, cliquer Exécuter, accepter l'autorisation.
 *   C'est tout : le script tourne ensuite seul toutes les minutes.
 *
 * Désinstaller : exécuter « desinstaller ».
 * Ne touche JAMAIS à rien en dehors du dossier NEXUS, n'efface rien, n'envoie rien ailleurs.
 */

var NOM_DOSSIER_RACINE = 'NEXUS';
var ATTENTE_STABLE_MS = 20 * 1000; // n'exporte pas un Doc modifié il y a moins de 20 s (Gemini écrit encore)

function installer() {
  desinstaller();
  ScriptApp.newTrigger('convertir').timeBased().everyMinutes(1).create();
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('depuis')) {
    // Premier passage : on reprend les Docs des 7 derniers jours.
    props.setProperty('depuis', new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString());
  }
  convertir();
  Logger.log('Installé : conversion toutes les minutes. Dossier surveillé : Mon Drive/' + NOM_DOSSIER_RACINE);
}

function desinstaller() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'convertir') ScriptApp.deleteTrigger(t);
  });
}

function convertir() {
  var verrou = LockService.getScriptLock();
  if (!verrou.tryLock(1000)) return;
  try {
    var props = PropertiesService.getScriptProperties();
    var racineId = trouverRacine_(props);
    if (!racineId) return;

    var depuis = props.getProperty('depuis') || new Date(0).toISOString();
    var maintenant = Date.now();
    // Une seule recherche rapide : les Google Docs modifiés depuis le dernier passage (marge 2 min).
    var borne = new Date(new Date(depuis).getTime() - 2 * 60 * 1000).toISOString();
    var it = DriveApp.searchFiles(
      "mimeType = 'application/vnd.google-apps.document' and trashed = false and modifiedDate > '" + borne + "'"
    );

    var plusAncienEnAttente = null;
    while (it.hasNext()) {
      var doc = it.next();
      var modif = doc.getLastUpdated().getTime();
      var dossier = dossierSousRacine_(doc, racineId);
      if (!dossier) continue;

      if (maintenant - modif < ATTENTE_STABLE_MS) {
        // Pas encore stable : on le reprendra au prochain passage.
        if (plusAncienEnAttente === null || modif < plusAncienEnAttente) plusAncienEnAttente = modif;
        continue;
      }

      var cle = 'doc:' + doc.getId();
      var deja = props.getProperty(cle);
      var etat = deja ? JSON.parse(deja) : null;
      if (etat && etat.modif === modif) continue; // déjà exporté dans cette version

      var texte = exporterMarkdown_(doc.getId());
      var nom = nomFichier_(doc.getName());
      var fichier = null;
      if (etat && etat.fichierId) {
        try { fichier = DriveApp.getFileById(etat.fichierId); if (fichier.isTrashed()) fichier = null; } catch (e) { fichier = null; }
      }
      if (fichier) {
        fichier.setContent(texte);
      } else {
        fichier = dossier.createFile(nom, texte, 'text/markdown');
      }
      props.setProperty(cle, JSON.stringify({ modif: modif, fichierId: fichier.getId() }));
    }

    // Prochaine borne : maintenant, sauf si un Doc attend encore d'être stable.
    var prochaine = plusAncienEnAttente !== null ? Math.min(plusAncienEnAttente, maintenant) : maintenant;
    props.setProperty('depuis', new Date(prochaine).toISOString());
  } finally {
    verrou.releaseLock();
  }
}

/** Dossier « NEXUS » à la racine de Mon Drive (mémorisé). */
function trouverRacine_(props) {
  var id = props.getProperty('racineId');
  if (id) {
    try { var d = DriveApp.getFolderById(id); if (!d.isTrashed()) return id; } catch (e) {}
  }
  var it = DriveApp.getRootFolder().getFoldersByName(NOM_DOSSIER_RACINE);
  if (!it.hasNext()) return null;
  id = it.next().getId();
  props.setProperty('racineId', id);
  return id;
}

/** Renvoie le dossier parent du Doc s'il est (à n'importe quelle profondeur) sous la racine NEXUS, sinon null. */
function dossierSousRacine_(fichier, racineId) {
  var parents = fichier.getParents();
  if (!parents.hasNext()) return null;
  var parent = parents.next();
  var courant = parent;
  for (var i = 0; i < 20; i++) {
    if (courant.getId() === racineId) return parent;
    var p = courant.getParents();
    if (!p.hasNext()) return null;
    courant = p.next();
  }
  return null;
}

/** Contenu du Doc en Markdown (repli : texte brut). */
function exporterMarkdown_(docId) {
  var jeton = ScriptApp.getOAuthToken();
  var types = ['text/markdown', 'text/plain'];
  for (var i = 0; i < types.length; i++) {
    var rep = UrlFetchApp.fetch(
      'https://www.googleapis.com/drive/v3/files/' + docId + '/export?mimeType=' + encodeURIComponent(types[i]),
      { headers: { Authorization: 'Bearer ' + jeton }, muteHttpExceptions: true }
    );
    if (rep.getResponseCode() === 200) return rep.getContentText('UTF-8');
  }
  return DocumentApp.openById(docId).getBody().getText();
}

/** « reponse-1.md » ou « reponse-1.txt » ou « reponse-1 » -> « reponse-1.md » */
function nomFichier_(nomDoc) {
  var base = String(nomDoc).replace(/\.(md|txt|markdown)$/i, '').trim() || 'document';
  return base + '.md';
}
