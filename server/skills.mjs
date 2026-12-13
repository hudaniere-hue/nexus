import fs from 'node:fs/promises';
import path from 'node:path';
import { SKILLS_DIR } from './config.mjs';

function parseFrontmatter(rawText) {
  const match = rawText.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) {
    return { meta: {}, body: rawText.trim() };
  }
  const yamlBlock = match[1];
  const body = match[2].trim();
  const meta = {};
  const lines = yamlBlock.split(/\r?\n/);
  let currentKey = null;
  let multilineBuffer = [];

  const flushMultiline = () => {
    if (currentKey && multilineBuffer.length > 0) {
      meta[currentKey] = multilineBuffer.join(' ').trim();
      multilineBuffer = [];
    }
  };

  for (const line of lines) {
    const kv = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (kv && !line.startsWith(' ')) {
      flushMultiline();
      currentKey = kv[1];
      const val = kv[2].trim();
      if (val === '>-' || val === '|') {
        multilineBuffer = [];
      } else {
        meta[currentKey] = val.replace(/^['"]|['"]$/g, '');
        currentKey = null;
      }
    } else if (currentKey && /^\s+/.test(line)) {
      multilineBuffer.push(line.trim());
    }
  }
  flushMultiline();
  return { meta, body };
}

/**
 * Lit les skills Antigravity personnels en lecture seule depuis SKILLS_DIR.
 */
export async function listInstalledSkills() {
  try {
    const entries = await fs.readdir(SKILLS_DIR, { withFileTypes: true });
    const skills = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillFile = path.join(SKILLS_DIR, entry.name, 'SKILL.md');
      try {
        const raw = await fs.readFile(skillFile, 'utf8');
        const { meta, body } = parseFrontmatter(raw);
        skills.push({
          id: entry.name,
          name: meta.name || entry.name,
          description: meta.description || 'Skill personnel Antigravity',
          path: skillFile,
          content: body,
        });
      } catch {
        // Ignorer un dossier de skill incomplet sans bloquer le reste
      }
    }
    return skills.sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  } catch {
    return [];
  }
}
