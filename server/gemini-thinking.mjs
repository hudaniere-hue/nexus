/**
 * Version 1.10.0 (fiche D7 de l'audit) : la réflexion de Gemini pour une réponse d'une conversation.
 * Antigravity (agy, sur ce PC) garde chaque conversation dans ~/.gemini/antigravity-cli/brain/<id>/ ; le fichier
 * .system_generated/logs/transcript_full.jsonl a une ligne par étape, et les étapes du modèle portent un champ
 * « thinking » (complet dans ce fichier ; coupé vers 4 000 caractères dans transcript.jsonl, lu en secours).
 * Lecture seule. Les étapes retenues sont celles écrites pendant le tour (de son départ à sa fin).
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const MAX_STEP_CHARS = 60000;
const MAX_TOTAL_CHARS = 200000;

export function brainRoot() {
  return path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain');
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * @param {{ conversationId: string, from: number, to: number }} p  bornes en millisecondes
 * @returns {Promise<{ available: boolean, reason?: string, steps: Array<{ at: string, text: string, cut: boolean, tools: string[] }>, file?: string }>}
 */
export async function geminiThinking({ conversationId, from, to }) {
  if (!UUID.test(String(conversationId || ''))) return { available: false, reason: 'Conversation de Gemini inconnue pour cette réponse.', steps: [] };
  const logs = path.join(brainRoot(), conversationId, '.system_generated', 'logs');
  let raw = '';
  let file = 'transcript_full.jsonl';
  try {
    raw = await fs.readFile(path.join(logs, file), 'utf8');
  } catch {
    try {
      file = 'transcript.jsonl';
      raw = await fs.readFile(path.join(logs, file), 'utf8');
    } catch {
      return { available: false, reason: 'Le journal de cette conversation de Gemini est introuvable sur ce PC.', steps: [] };
    }
  }
  const steps = [];
  let total = 0;
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (o.source !== 'MODEL' || typeof o.thinking !== 'string' || !o.thinking.trim()) continue;
    const at = Date.parse(o.created_at);
    if (!Number.isFinite(at) || at < from || at > to) continue;
    let text = o.thinking.trim();
    const cut = (o.truncated_fields || []).includes('thinking') || text.length > MAX_STEP_CHARS;
    if (text.length > MAX_STEP_CHARS) text = `${text.slice(0, MAX_STEP_CHARS)}\n…`;
    if (total + text.length > MAX_TOTAL_CHARS) {
      steps.push({ at: o.created_at, text: '(la suite de la réflexion est trop longue pour être affichée ici)', cut: true, tools: [] });
      break;
    }
    total += text.length;
    steps.push({ at: o.created_at, text, cut, tools: (o.tool_calls || []).map((c) => String(c?.name || '')).filter(Boolean).slice(0, 8) });
  }
  if (!steps.length) return { available: false, reason: 'Gemini n’a pas noté de réflexion pour cette réponse.', steps: [], file };
  return { available: true, steps, file };
}
