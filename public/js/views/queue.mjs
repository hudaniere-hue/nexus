import { quotaStamp } from '../dial.mjs';
import { api } from '../api.mjs';
import { escapeHtml } from '../markdown.mjs';
import { hydrateIcons } from '../icons.mjs';
import { EFFORT_SHORT } from '../models.mjs';
import { formatAgo, formatClock, formatDuration } from '../format.mjs';

/**
 * Page « File et quota » (vague 4 de l'audit, fiche A6b) : ce qu'il reste, ce qui tourne, ce qui attend.
 * Les demandes à Gemini (Antigravity) passent deux à la fois au plus, dont une seule longue ; quand le quota
 * est épuisé, la file se met en pause toute seule jusqu'à l'heure de remise à zéro.
 */

let timer = null;

function stopTimer() {
  if (timer) clearTimeout(timer);
  timer = null;
}

const agentName = (agent) => (agent === 'claude' ? 'Claude' : agent === 'agy' ? 'Gemini' : agent === 'local' ? 'IA locale' : agent || 'IA');
const who = (it) => `${agentName(it.agent)}${it.effort ? ` · ${EFFORT_SHORT[it.effort].toLowerCase()}` : ''}`;
const ordinal = (n) => (n === 1 ? '1re' : `${n}e`);

export function quotaCardHtml(q, provider = 'agy', activity) {
  const claude = provider === 'claude';
  const codex = provider === 'codex';
  const title = claude ? 'Claude Code' : codex ? 'Codex (GPT)' : 'Gemini (Antigravity)';
  const note = claude
    ? (q?.known ? `${quotaStamp(q)}. « Relire » consulte le cache local de Claude Code.` : 'Ouvre /usage dans Claude Code puis clique sur « Relire ».')
    : codex
    ? 'Quota restant du compte connecté à Codex sur ce PC. Seules les périodes communiquées par Codex sont affichées.'
    : 'Quota restant indiqué par « agy usage », partagé avec l’appli Antigravity et le portable.';
  const line = (label, part) => {
    if (!part) return '';
    const pct = Math.max(0, Math.min(100, Math.round(Number(part.remainingPct) || 0)));
    const cls = pct < 15 ? 'low' : pct < 40 ? 'mid' : 'ok';
    return `<div class="q-quota"><div class="flex-between"><span>${label}</span><strong>${pct} %</strong></div>
      <span class="gauge ${cls}"><span class="gauge-bar" style="width:100%"><span style="width:${pct}%"></span></span></span>
      ${part.resetAt ? `<span class="muted q-small">remise à zéro ${escapeHtml(formatClock(part.resetAt))}</span>` : ''}</div>`;
  };
  let body;
  if (!q) body = '<p class="muted q-small">Lecture du quota…</p>';
  else if (q.exhaustedUntil) body = `<p style="color:var(--danger);margin:0"><strong>Quota épuisé.</strong> Remise à zéro vers ${escapeHtml(formatClock(q.exhaustedUntil))}.</p>`;
  else if (q.known) body = line('Sur 5 heures', q.fiveHour) + line('Sur la semaine', q.weekly);
  else if (claude) body = '<p class="muted q-small">Quota indisponible sur ce poste.</p>';
  else body = codex
    ? '<p class="muted q-small">Quota indisponible. Vérifie que Codex est installé et connecté sur ce PC.</p>'
    : '<p class="muted q-small">Antigravity n’a pas donné le quota (« agy usage » n’a pas répondu ou son format a changé).</p>';
  return `<article class="card q-card"><div class="card-header"><h3 class="card-title">${title}</h3><button class="btn btn-ghost btn-sm" type="button" data-refresh-quotas aria-label="Relire les quotas">Relire</button></div>
    ${body}<p class="muted q-small">${note}</p>
    ${claude && activity ? `<p class="muted q-small">NEXUS aujourd’hui · ${Number(activity.count) || 0} demande${activity.count > 1 ? 's' : ''}${activity.count ? ` · ${escapeHtml(formatDuration(activity.totalMs))}` : ''}</p>` : ''}</article>`;
}

function nexusCardHtml(health) {
  if (!health) return '<article class="card q-card"><div class="card-header"><h3 class="card-title">NEXUS</h3></div><p class="muted q-small">Lecture…</p></article>';
  const seen = health.guardianSeenAt ? Date.now() - new Date(health.guardianSeenAt).getTime() : Infinity;
  const watched = seen < 90 * 1000;
  return `<article class="card q-card"><div class="card-header"><h3 class="card-title">NEXUS</h3><span class="badge badge-muted">version ${escapeHtml(health.version || '')}</span></div>
    <p style="margin:0">Serveur en marche depuis ${escapeHtml(formatDuration((Number(health.uptime) || 0) * 1000))}</p>
    <p style="margin:0;color:var(${watched ? '--ok' : '--amber'})">${watched ? 'Surveillance active : relance automatique' : 'Sans surveillance : si NEXUS s’arrête, il ne sera pas relancé tout seul'}</p>
    <p class="muted q-small">La file d’attente est en mémoire : si NEXUS redémarre, les demandes en attente sont marquées « interrompues » et sont à relancer.</p></article>`;
}

function rowHtml(it, names, state) {
  const title = `${escapeHtml(it.title)}${it.slot && it.kind === 'duel' ? ` <span class="muted">(${escapeHtml(it.slot)})</span>` : ''}`;
  const by = it.by === 'claude-code' ? ' <span class="badge badge-violet">lancé par Claude Code</span>' : '';
  let status;
  let actions;
  if (state === 'running') {
    status = `<span class="badge badge-amber">en cours</span> <span class="muted q-small">depuis ${escapeHtml(formatAgo(it.startedAt).replace('il y a ', '').replace('à l’instant', 'un instant'))}</span>`;
    actions = `<button class="btn btn-ghost btn-sm" type="button" data-q-stop="${escapeHtml(it.runId)}" data-q-thread="${escapeHtml(it.threadId || '')}">Arrêter</button>`;
  } else {
    status = `<span class="badge badge-muted">attend son tour (${ordinal(it.position)})</span>`;
    actions = `${it.position > 1 ? `<button class="btn btn-ghost btn-sm" type="button" data-q-first="${escapeHtml(it.runId)}">Passer devant</button>` : ''}
      <button class="btn btn-ghost btn-sm" type="button" data-q-remove="${escapeHtml(it.runId)}">Retirer</button>`;
  }
  return `
    <div class="list-row q-row">
      <button class="list-row-main home-open" type="button" data-q-open-thread="${escapeHtml(it.threadId || '')}" data-q-open-run="${escapeHtml(it.runId)}">
        <span class="list-row-title">${title}${by}</span>
        <span class="list-row-sub">${escapeHtml([names[it.projectId], who(it), it.lane === 'long' ? 'longue' : 'courte'].filter(Boolean).join(' · '))}</span>
      </button>
      <span class="q-status">${status}</span>
      <span class="row-actions">${actions}</span>
    </div>`;
}

function resultLabel(it) {
  if (it.status === 'success') return ['réponse complète', 'badge-ok'];
  if (it.reason === 'partial') return ['réponse coupée (délai atteint)', 'badge-amber'];
  if (it.reason === 'timeout') return ['délai atteint, sans réponse', 'badge-danger'];
  if (it.reason === 'quota') return ['quota épuisé', 'badge-danger'];
  if (it.reason === 'restart') return ['interrompue par un redémarrage', 'badge-muted'];
  if (it.status === 'cancelled') return ['arrêtée', 'badge-muted'];
  return ['échec', 'badge-danger'];
}

function limitsFormHtml(limits) {
  const select = (id, value, max) => `<select id="${id}" style="width:auto">${Array.from({ length: max }, (_, i) => i + 1).map((n) => `<option value="${n}" ${n === value ? 'selected' : ''}>${n}</option>`).join('')}</select>`;
  return `
    <div class="q-limits" id="q-limits-form">
      <label>Gemini à la fois ${select('q-l-agy', limits.agy, 4)}</label>
      <label>dont longues (effort profond ou plus) ${select('q-l-long', limits.agyLong, 4)}</label>
      <label>Claude à la fois ${select('q-l-claude', limits.claude, 4)}</label>
      <button class="btn btn-primary btn-sm" type="button" id="q-limits-save">Enregistrer</button>
      <button class="btn btn-ghost btn-sm" type="button" id="q-limits-cancel">Annuler</button>
      <span class="muted q-small" style="flex-basis:100%">Par Antigravity le quota part vite : ton choix du 09/12 est deux à la fois au plus, dont une seule longue.</span>
    </div>`;
}

const FOND_STATUS = { fini: ['terminé', 'badge-ok'], echec: ['échec', 'badge-danger'], arrete: ['arrêté', 'badge-muted'], interrompu: ['interrompu', 'badge-amber'], 'delai-depasse': ['délai dépassé', 'badge-amber'] };

/** Version 1.11.0 (fiche B5) : les travaux de fond (en cours et 10 derniers), hors de la file des IA. */
function fondsHtml(view, names) {
  const f = view.fonds || { enCours: [], derniers: [] };
  if (!f.enCours.length && !f.derniers.length) return '';
  const row = (x, live) => {
    const [label, cls] = live ? ['en cours', 'badge-cyan'] : FOND_STATUS[x.status] || [x.status, 'badge-muted'];
    const sub = [names[x.projectId] || x.projectId, live ? `depuis ${formatAgo(x.startedAt).replace('il y a ', '').replace('à l’instant', 'un instant')}` : formatClock(x.finishedAt || x.startedAt), x.carte ? 'carte graphique' : ''].filter(Boolean).join(' · ');
    return `
      <div class="list-row q-row">
        <button class="list-row-main home-open" type="button" data-q-fond-project="${escapeHtml(x.projectId)}">
          <span class="list-row-title">${escapeHtml(x.label)}</span>
          <span class="list-row-sub">${escapeHtml(sub)}</span>
        </button>
        <span class="q-status"><span class="badge ${cls}">${escapeHtml(label)}</span></span>
        <span class="q-status muted q-small">${live ? '' : escapeHtml(formatDuration(x.dureeMs))}</span>
      </div>`;
  };
  return `
      <section class="card" id="q-fonds">
        <div class="card-header"><h2 class="card-title">Travaux de fond</h2></div>
        <p class="muted q-small">Les longs travaux lancés d’une fiche de projet (« travail de fond ») : ils tournent hors de NEXUS et ne passent pas par la file des IA. Un seul à la fois sur la carte graphique.</p>
        <div class="list-stack">${f.enCours.map((x) => row(x, true)).join('')}${f.derniers.map((x) => row(x, false)).join('')}</div>
      </section>`;
}

export function renderQueue(container, ctx) {
  stopTimer();
  const { ui } = ctx;
  if (!container.querySelector('#q-page')) container.innerHTML = ui.queueView ? '' : '<div class="card muted">Chargement…</div>';
  if (ui.queueView && !container.querySelector('#q-page')) draw(container, ctx, ui.queueView);
  load(container, ctx);
}

async function load(container, ctx) {
  const { ui } = ctx;
  const view = await api.getQueue().catch((err) => ({ error: err.message }));
  if (!container.isConnected || ctx.activeView?.() !== 'queue') return;
  if (view.error) {
    if (!container.querySelector('#q-page')) container.innerHTML = `<div class="card">${escapeHtml(view.error)}</div>`;
  } else {
    const key = (v) => JSON.stringify({ ...v, at: '' }) + JSON.stringify([ctx.quota, ctx.codexQuota, ctx.claudeQuota]) + (ctx.health?.guardianSeenAt ? '1' : '0');
    const same = ui.queueView && ui.queueKey === key(view);
    ui.queueView = view;
    ui.queueKey = key(view);
    // Le formulaire « Changer » ouvert n'est pas refermé par une relecture.
    if ((!same || !container.querySelector('#q-page')) && !container.querySelector('#q-limits-form')) draw(container, ctx, view);
  }
  const busy = !view.error && (Object.values(view.lanes).some((l) => l.running.length || l.waiting.length || l.pausedUntil) || view.fonds?.enCours?.length);
  timer = setTimeout(() => load(container, ctx), busy ? 5000 : 20000);
}

function draw(container, ctx, view) {
  const { ui, notify } = ctx;
  const names = view.nomsProjets || {};
  const agy = view.lanes.agy;
  const claude = view.lanes.claude;
  const local = view.lanes.local || { running: [], waiting: [] };
  const running = [...agy.running, ...claude.running, ...local.running];
  const waiting = [...agy.waiting, ...claude.waiting, ...local.waiting];
  const l = view.limits;
  const rule = `Gemini par Antigravity : ${l.agy} à la fois au plus, dont ${l.agyLong === 1 ? 'une seule longue' : `${l.agyLong} longues`} (effort profond ou plus). Claude : ${l.claude} à la fois. IA locale : une à la fois (la carte graphique).`;

  container.innerHTML = `
    <div id="q-page" class="home-page">
      <section class="q-quotas">${quotaCardHtml(ctx.quota)}${quotaCardHtml(ctx.codexQuota, 'codex')}${quotaCardHtml(ctx.claudeQuota, 'claude', view.claude)}${nexusCardHtml(ctx.health)}</section>

      ${agy.pausedUntil ? `
      <section class="card q-pause" id="q-pause">
        <div>
          <strong>${agy.pauseReason === 'quota' ? 'Quota Gemini épuisé.' : 'File Gemini en pause.'} La file Gemini est en pause jusqu’à ${escapeHtml(formatClock(agy.pausedUntil))}.</strong>
          <p>${agy.waiting.length ? `${agy.waiting.length} demande${agy.waiting.length > 1 ? 's attendent et repartiront toutes seules' : ' attend et repartira toute seule'}.` : 'Aucune demande n’attend.'}
          Ce qui tournait déjà continue. La demande qui a buté sur le quota n’est pas relancée toute seule : rouvre-la pour la relancer ou la continuer. Pour ne pas attendre, envoie ta demande à Claude.</p>
        </div>
        <button class="btn btn-amber" type="button" id="q-resume">Réessayer maintenant</button>
      </section>` : ''}

      <section class="card">
        <div class="card-header"><h2 class="card-title">En cours et en attente</h2></div>
        <p class="muted q-small" id="q-rule">${escapeHtml(rule)} <button class="btn-link" type="button" id="q-limits-open">Changer</button></p>
        ${ui.queueLimitsOpen ? limitsFormHtml(l) : ''}
        ${running.length || waiting.length ? `<div class="list-stack" id="q-list">${running.map((it) => rowHtml(it, names, 'running')).join('')}${waiting.map((it) => rowHtml(it, names, 'waiting')).join('')}</div>`
          : '<div class="empty-state" id="q-list">Rien ne tourne et rien n’attend.</div>'}
        <p class="muted q-small">Une demande courte (effort rapide ou équilibré) peut partir pendant qu’une longue tourne. Le temps laissé à l’IA ne compte pas l’attente. Gemini dans Google Drive et les images ne passent pas par cette file.</p>
      </section>

      <section class="card">
        <div class="card-header"><h2 class="card-title">Terminées aujourd’hui</h2><button class="btn btn-ghost btn-sm" type="button" id="q-history">Tout l’historique</button></div>
        ${view.today.length ? `<div class="list-stack" id="q-today">${view.today.map((it) => {
          const [label, cls] = resultLabel(it);
          return `
          <div class="list-row q-row">
            <button class="list-row-main home-open" type="button" data-q-open-thread="${escapeHtml(it.threadId || '')}" data-q-open-run="${escapeHtml(it.runId)}">
              <span class="list-row-title">${escapeHtml(it.title)}${it.by === 'claude-code' ? ' <span class="badge badge-violet">lancé par Claude Code</span>' : ''}</span>
              <span class="list-row-sub">${escapeHtml([names[it.projectId], who(it), formatClock(it.finishedAt)].filter(Boolean).join(' · '))}</span>
            </button>
            <span class="q-status"><span class="badge ${cls}">${label}</span></span>
            <span class="q-status muted q-small">${escapeHtml(formatDuration(it.durationMs))}${it.waitedMs > 1000 ? ` · a attendu ${escapeHtml(formatDuration(it.waitedMs))}` : ''}</span>
          </div>`;
        }).join('')}</div>` : '<div class="empty-state" id="q-today">Aucune demande terminée aujourd’hui.</div>'}
      </section>

      ${fondsHtml(view, names)}
    </div>`;
  hydrateIcons(container);

  const reload = () => { stopTimer(); return load(container, ctx); };
  const act = async (btn, fn, okMessage) => {
    btn.disabled = true;
    try {
      await fn();
      if (okMessage) notify(okMessage, 'info');
    } catch (err) {
      notify(err.message, 'err');
    }
    await reload();
  };
  const refreshButtons = container.querySelectorAll('[data-refresh-quotas]');
  refreshButtons.forEach((b) => b.addEventListener('click', async () => {
    refreshButtons.forEach((btn) => { btn.disabled = true; });
    await ctx.refreshQuota?.(true);
    refreshButtons.forEach((btn) => { btn.disabled = false; });
    ui.queueKey = '';
    reload();
  }));
  container.querySelector('#q-resume')?.addEventListener('click', (e) => act(e.currentTarget, () => api.resumeQueue(), 'File relancée.'));
  container.querySelector('#q-history').addEventListener('click', () => ctx.navigate('library'));
  container.querySelectorAll('[data-q-fond-project]').forEach((b) => b.addEventListener('click', () => {
    ui.selectedProjectId = b.getAttribute('data-q-fond-project');
    ctx.navigate('projects');
  }));
  container.querySelectorAll('.home-open').forEach((b) => b.addEventListener('click', () => {
    const threadId = b.getAttribute('data-q-open-thread');
    if (threadId) ctx.openThread(threadId);
    else ctx.openRunInHistory(b.getAttribute('data-q-open-run'));
  }));
  container.querySelectorAll('[data-q-first]').forEach((b) => b.addEventListener('click', () => act(b, () => api.queueFirst(b.getAttribute('data-q-first')))));
  container.querySelectorAll('[data-q-remove]').forEach((b) => b.addEventListener('click', () => act(b, () => api.queueRemove(b.getAttribute('data-q-remove')), 'Demande retirée de la file : aucune IA n’a été appelée.')));
  container.querySelectorAll('[data-q-stop]').forEach((b) => b.addEventListener('click', () => {
    // Deux clics : arrêter perd ce que l'IA était en train d'écrire.
    if (b.dataset.armed !== '1') {
      b.dataset.armed = '1';
      b.textContent = 'Confirmer l’arrêt';
      setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = 'Arrêter'; } }, 6000);
      return;
    }
    const threadId = b.getAttribute('data-q-thread');
    act(b, () => (threadId ? api.stopThread(threadId) : api.cancelRun(b.getAttribute('data-q-stop'))), 'Arrêt demandé.');
  }));
  container.querySelector('#q-limits-open').addEventListener('click', () => { ui.queueLimitsOpen = !ui.queueLimitsOpen; draw(container, ctx, view); });
  container.querySelector('#q-limits-cancel')?.addEventListener('click', () => { ui.queueLimitsOpen = false; draw(container, ctx, view); });
  container.querySelector('#q-limits-save')?.addEventListener('click', async (e) => {
    const value = (id) => Number(container.querySelector(id).value);
    const queue = { agy: value('#q-l-agy'), agyLong: Math.min(value('#q-l-agy'), value('#q-l-long')), claude: value('#q-l-claude') };
    e.currentTarget.disabled = true;
    try {
      await api.updateSettings({ queue });
      ui.queueLimitsOpen = false;
      notify('Réglage de la file enregistré.', 'ok');
    } catch (err) {
      notify(err.message, 'err');
    }
    container.querySelector('#q-limits-form')?.remove();
    reload();
  });
}
