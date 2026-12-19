// Le contexte suit la requête d'origine y compris à travers les promesses du lanceur.
// Un appel distant ou une exécution sans contexte ne reçoit aucune instruction de notes.
import { AsyncLocalStorage } from 'node:async_hooks';
const current = new AsyncLocalStorage();
export const withNotesContext = (provider, operation) => current.run(provider, operation);
export async function notesGuidance(project, withFiles) {
  const provider = current.getStore();
  if (!provider || !withFiles || project.privacyCheck || (project.nodeId && project.nodeId !== 'local'))
    return '';
  let timer;
  try {
    // Un support indisponible ne doit pas immobiliser le fil, la mission ou la commande « ici ».
    const unavailable = 'Mémoire Obsidian momentanément indisponible. N’utilise pas le coffre.';
    const slow = new Promise((resolve) => {
      timer = setTimeout(() => resolve(unavailable), 2500);
      timer.unref?.();
    });
    return await Promise.race([provider(project.id), slow]);
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}
