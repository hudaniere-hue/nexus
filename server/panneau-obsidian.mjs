// Le panneau Obsidian est facultatif. Un code permet d’associer un seul projet
// pendant douze heures. Ni code, ni clé, ni sélection ne sont écrits sur disque.
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { apercusEvents } from './apercus.mjs';
import { readProjectState } from './project-context.mjs';
import { fail as bad } from './coffre.mjs';

const string = (s, max = 30000) => {
  if (typeof s !== 'string' || !s.trim() || s.includes('\0') || s.length > max)
    throw bad('Texte absent ou trop long.');
  return s.trim();
};
function sameSecret(a, b) {
  if (typeof a !== 'string' || !b || a.length !== b.length || !/^[a-zA-Z0-9_-]+$/.test(a)) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

const signal = () => apercusEvents.emit('change', { type: 'memoire-notes' });
export function panel(bindings) {
  let code = '',
    deadline = 0,
    attempts = 0,
    key = '',
    until = 0,
    active = null,
    passages = [],
    projectId = '';
  const paired = () => !!key && Date.now() < until;
  const checkPassages = (id, expected) => {
    if (expected === undefined) return;
    const pending = paired() && (!id || id === projectId) ? passages.map((p) => p.id) : [];
    if (!Array.isArray(expected) || expected.length !== pending.length ||
        expected.some((value, i) => value !== pending[i]))
      throw bad('Les passages ont changé. Rouvre « À relire » avant de déconnecter.', 409);
  };
  const clearPair = (id) => {
    if (id && id !== projectId) return;
    code = '';
    deadline = 0;
    key = '';
    until = 0;
    active = null;
    passages = [];
    projectId = '';
  };
  const act = async (route, b, auth) => {
    if (route === 'associer') {
      if (!code || Date.now() > deadline || ++attempts > 6 || !sameSecret(b.code, code))
        throw bad('Code refusé ou expiré. Demande un nouveau code dans NEXUS.', 403);
      await bindings.context(projectId);
      if (typeof b.vault !== 'string' || !path.isAbsolute(b.vault) || path.relative(bindings.vault, b.vault))
        throw bad('Ce coffre ne correspond pas au code.', 403);
      deadline = 0;
      code = '';
      key = randomBytes(32).toString('hex');
      until = Date.now() + 12 * 3600 * 1000;
      signal();
      return { key, until, projectId, folder: bindings.folders[projectId] };
    }
    if (route === 'extension') {
      if (!paired() || !sameSecret(auth?.startsWith('Bearer ') ? auth.slice(7) : '', key))
        throw bad('Association requise.', 403);
      if (b.action === 'deconnecter') {
        if (b.projectId !== undefined && b.projectId !== projectId) throw bad('Projet non associé.', 403);
        clearPair();
        signal();
        return { ok: true };
      }
      if (b.action === 'fermer') {
        active = null;
        signal();
        return { ok: true };
      }
      if (b.projectId !== projectId) throw bad('Ce projet n’est pas associé.', 403);
      const id = projectId;
      const { p } = await bindings.context(id);
      const note = await bindings.memory.obsidian.request(id, 'GET', {
        searchParams: new URLSearchParams({ note: b.file }),
      });
      const pointer = { projectId: id, file: note.file, title: note.title };
      if (b.action === 'memoire') {
        const s = await readProjectState(id, { journalLimit: 3 });
        return {
          project: p.name,
          etat: s.etat,
          journal: s.journal.slice(0, 3).map((j) => ({ title: j.title, text: j.text })),
        };
      }
      if (b.action === 'suivre') active = pointer;
      else if (b.action === 'passage') {
        if (passages.length >= 10) throw bad('Relis d’abord les passages dans NEXUS.', 409);
        const text = string(b.text, 12000);
        if (!note.text.replace(/\r\n/g, '\n').includes(text.replace(/\r\n/g, '\n')))
          throw bad('La sélection n’est pas encore enregistrée. Réessaie dans un instant.', 409);
        passages.push({ ...pointer, id: randomUUID(), text });
      } else throw bad('Action de l’extension inconnue.');
      signal();
      return { ok: true };
    }
    if (route === 'code') {
      await bindings.context(b.projectId);
      if (paired()) throw bad('Délie d’abord le panneau déjà associé.', 409);
      clearPair();
      projectId = b.projectId;
      attempts = 0;
      deadline = Date.now() + 120000;
      code = randomBytes(6).toString('hex').toUpperCase();
      return { code, deadline };
    }
    if (route === 'delier') {
      if (b.projectId !== undefined && b.projectId !== projectId) throw bad('L’association a changé.', 409);
      checkPassages(b.projectId, b.passages);
      clearPair();
      signal();
      return { ok: true };
    }
    if (route === 'boite') {
      let available = paired();
      if (available)
        try {
          await bindings.context(projectId);
        } catch {
          // Une défaillance temporaire du coffre suspend l'affichage sans effacer la sélection.
          available = false;
        }
      return {
        paired: available,
        projectId: available ? projectId : '',
        active: available ? active : null,
        passages: available ? passages : [],
        proposals: await bindings.memory.pending(),
      };
    }
    if (route === 'passage') {
      passages = passages.filter((p) => p.id !== b.id);
      signal();
      return { ok: true };
    }
    throw bad('Commande inconnue.', 404);
  };
  return { act, clearPair, checkPassages };
}
