// Ne jamais lancer T3 pour obtenir une réponse. Le bilan reste utilisable même
// si le format des messages a changé ou si un fil n’a pas encore répondu.
import path from 'node:path';
import { getProjects } from '../store.mjs';
import { getThread } from '../threads.mjs';
import { projetPourDossier } from '../t3.mjs';
import { t3Config } from '../t3-config.mjs';

export async function readReply(row) {
  if (row.source === 'T3') {
    const { home, actif } = t3Config();
    if (!actif || !home || !row.runId) return '';
    const projects = await getProjects();
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path.join(home, 'userdata', 'statev2.sqlite'), {
      readOnly: true,
      timeout: 250,
    });
    try {
      // Même instantané pour le rattachement au projet, le tour et sa dernière prise de parole.
      db.exec('BEGIN');
      const t = db
        .prepare(
          `SELECT p.workspace_root AS folder,
         json_extract(t.payload_json,'$.lineage.parentThreadId') AS parent,
         (SELECT r.run_id FROM orchestration_v2_projection_runs r WHERE r.thread_id=t.thread_id ORDER BY ordinal DESC LIMIT 1) AS run
        FROM orchestration_v2_projection_threads t
        JOIN projection_projects p ON p.project_id=t.project_id
        WHERE t.thread_id=? AND t.deleted_at IS NULL AND t.archived_at IS NULL AND p.deleted_at IS NULL`,
        )
        .get(row.id);
      if (!t || t.parent || t.run !== row.runId || projetPourDossier(projects, t.folder)?.id !== row.project)
        return '';
      // Ne pas remonter au tour précédent si la personne vient de poser une question.
      const last = db
        .prepare(
          `SELECT CASE WHEN role='assistant' AND streaming=0 AND run_id=?
        THEN substr(json_extract(payload_json,'$.text'),-6000) END AS excerpt
        FROM orchestration_v2_projection_messages WHERE thread_id=? AND role IN ('user','assistant')
        ORDER BY created_at DESC, message_id DESC LIMIT 1`,
        )
        .get(row.runId, row.id);
      return typeof last?.excerpt === 'string' ? last.excerpt : '';
    } finally {
      db.close();
    }
  }
  if (row.source !== 'NEXUS') return '';
  const t = await getThread(row.id);
  if (t.projectId !== row.project || t.archivedAt || (row.at && t.updatedAt !== row.at)) return '';
  const m = t.messages.at(-1);
  return m && ['a', 'b'].includes(m.author) && m.status === 'success' && !m.partial ? m.text : '';
}
