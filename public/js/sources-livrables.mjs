import { api } from './api.mjs';

// Le texte vient exclusivement de la réponse enregistrée. Ni chemin à rouvrir ni HTML de la page.
function formatOf(name) {
  switch (name.split('.').pop().toLowerCase()) {
    case 'md': return 'markdown';
    case 'html': case 'htm': return 'html';
    case 'svg': return 'svg';
    case 'txt': case 'csv': return 'text';
    default: return 'code';
  }
}

function finished(item) {
  return item && !item.dryRun && !['dry-run', 'running', 'queued', 'pending', 'skipped'].includes(item.status);
}

function runSource(run, index) {
  const entry = run?.entries?.[index];
  if (!finished(run) || !finished(entry)) return null;
  const slot = (run.threadSlot || entry.slot || (index ? 'B' : 'A')).toUpperCase();
  return {
    origin: {
      projectId: run.projectId || '', threadId: run.threadId || '', runId: run.id,
      messageId: run.messageId || '', slot,
    },
    title: run.entries.length > 1 ? `${run.title} · ${slot}` : run.title,
    item: entry, text: entry.stdout || '',
  };
}

// Avant l'ajout de messageId, les tours de A et de B étaient tous enregistrés au slot A du run.
// Retrouver la réponse par son identifiant d'exécution uniquement, jamais par son texte ou sa date.
async function messageOrigin(origin) {
  if (!origin.threadId || origin.messageId || !origin.runId) return origin;
  const thread = await api.getThread(origin.threadId).catch(() => null);
  if (thread?.id === origin.threadId && (thread.projectId || '') === origin.projectId) {
    const message = thread.messages.find(m => m.runId === origin.runId && ['a', 'b'].includes(m.author));
    if (message) return { ...origin, messageId: message.id, slot: message.author.toUpperCase() };
  }
  // Fil supprimé, message archivé ou projet réaffecté. Le retour reste possible par l'historique.
  return { ...origin, threadId: '' };
}

// Le fil conserve un extrait de 200 000 caractères au plus. Une lecture ponctuelle du run
// suffit pour récupérer une source plus longue, même archivée. Jamais de substitution par une autre.
async function contentOf(source, file) {
  const { origin, text, item } = source;
  const start = file?.start ?? 0;
  const end = file?.end ?? item.answerEnd ?? text.length;
  if (end <= text.length) return text.slice(start, end);
  if (!origin.threadId || !origin.runId) throw new Error('Le contenu complet de cette source est indisponible.');
  const full = runSource(await api.getRun(origin.runId), 0);
  if (!full || full.origin.runId !== origin.runId || full.origin.threadId !== origin.threadId ||
      full.origin.projectId !== origin.projectId || full.origin.slot !== origin.slot ||
      (full.origin.messageId && full.origin.messageId !== origin.messageId) || full.text.length < end ||
      !full.text.startsWith(text) ||
      (file ? !full.item.artifacts?.some(f => f.id === file.id && f.start === start && f.end === end)
        : (full.item.answerEnd ?? full.text.length) !== end)) {
    throw new Error('Cette exécution ne correspond plus à la réponse demandée.');
  }
  return full.text.slice(start, end);
}

function showActions(host, ctx, source) {
  if (!host) return;
  host.replaceChildren();
  host.hidden = true;
  if (!source || typeof ctx.openLivrable !== 'function') return;
  const { origin, item, text } = source;
  const add = (file = null, decision = false) => {
    const title = file?.name || source.title || 'Réponse IA';
    const button = host.ownerDocument.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-ghost btn-sm';
    button.dataset.livrable = file ? 'file' : decision ? 'decision' : 'answer';
    button.textContent = decision ? 'Fiche de décision' : file ? `Ouvrir dans Livrables · ${title}` : 'Ouvrir dans Livrables';
    button.setAttribute('aria-label', file ? button.textContent : `${button.textContent} · ${title} · ${origin.slot}`);
    button.style.whiteSpace = 'normal';
    button.style.overflowWrap = 'anywhere';
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        const contenu = await contentOf(source, file);
        const linked = await messageOrigin(origin);
        if (button.isConnected === false) return;
        if (!contenu.trim()) throw new Error('Cette source est vide.');
        await ctx.openLivrable({
          ...linked, titre: title, format: file ? formatOf(file.name) : 'markdown', contenu,
          ...(file ? { attachmentId: file.id } : {}),
          ...(decision ? { decision: true } : {}),
        });
      } catch (err) {
        ctx.notify(err.message || 'Impossible d’ouvrir ce livrable.', 'err');
      } finally {
        button.disabled = false;
      }
    });
    host.append(button);
    host.hidden = false;
  };
  // Les anciennes réponses en texte seul restent utilisables. Ne jamais interpréter des titres
  // ou des séparateurs tapés par l'IA comme les métadonnées d'un fichier.
  const answer = text.slice(0, item.answerEnd);
  if (answer.trim() && answer !== '(réponse vide)' &&
      (!item.status || ['success', 'partial'].includes(item.status) || item.partial || item.reason === 'partial' ||
       (item.reason === 'quota' && answer.trim().length >= 200))) {
    add();
    add(null, true);
  }
  for (const file of item.artifacts || []) {
    if (file.id && file.name && Number.isSafeInteger(file.start) && Number.isSafeInteger(file.end) &&
        file.start >= item.answerEnd && file.end > file.start) add(file);
  }
}

export function showRunLivrables(host, ctx, run, index = 0) {
  showActions(host, ctx, runSource(run, index));
}

export function showMessageLivrables(host, ctx, thread, message) {
  const ai = ['a', 'b'].includes(message.author) && thread.participants[message.author]?.agent !== 'pilot';
  showActions(host, ctx, ai && finished(message) ? {
    origin: {
      projectId: thread.projectId || '', threadId: thread.id, messageId: message.id,
      runId: message.runId || '', slot: message.author.toUpperCase(),
    },
    title: thread.title, item: message, text: message.text || '',
  } : null);
}

export function highlightSource(target) {
  if (target.tabIndex < 0) target.tabIndex = -1;
  target.style.outline = '2px solid var(--cyan)';
  target.style.outlineOffset = '-2px';
  target.style.scrollMarginTop = '7rem';
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: 'start', inline: 'nearest' });
}
