// Le dossier d'une session est figé au premier tour. La fiche du projet, elle, peut avoir changé.
function comparablePath(value) {
  const dir = String(value || '');
  if (/^(?:[a-z]:[\\/]|\\\\)/i.test(dir)) return dir.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
  return dir.replace(/\/+$/, '') || dir;
}

export function threadWriteMismatch(projectId, participant, project) {
  if (!projectId && !participant.cwd) return '';
  if (!project || project.id !== projectId || !project.path || !participant.cwd ||
      (project.nodeId || 'local') !== participant.nodeId ||
      comparablePath(project.path) !== comparablePath(participant.cwd)) {
    return 'Le dossier ou la machine de ce fil ne correspond plus au projet. Ouvre un nouveau fil depuis le projet pour autoriser des modifications.';
  }
  return '';
}
