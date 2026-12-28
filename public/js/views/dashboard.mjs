import { api } from '../api.mjs';
import { escapeHtml } from '../markdown.mjs';
import { hydrateIcons } from '../icons.mjs';
import { EFFORT_SHORT } from '../models.mjs';
import { formatAgo, formatClock, formatTypical } from '../format.mjs';
import { nodeName } from '../tag-filter.mjs';
import { dialHtml } from '../dial.mjs';

/**
 * Accueil « Reprendre » (vague 3 de l'audit, fiche A3) : ce qui t'attend, ce qui tourne, où en est chaque
 * projet. L'état des outils, les missions favorites et le coffre à idées de l'ancien « Cockpit » sont
 * gardés, repliés en bas de page.
 */

let timer = null;

function stopTimer() {
  if (timer) clearTimeout(timer);
  timer = null;
}

function agentName(agent) {
  if (agent === 'gdrive') return 'Gemini (Google Drive)';
  if (agent === 'local') return 'IA locale';
  return agent === 'claude' ? 'Claude' : 'Gemini';
}

function greeting(now = new Date()) {
  const h = now.getHours();
  return h < 5 ? 'Bonne nuit' : h < 12 ? 'Bonjour' : h < 18 ? 'Bon après-midi' : 'Bonsoir';
}

function dateLine(now = new Date()) {
  const day = now.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
  return `${day.charAt(0).toUpperCase()}${day.slice(1)}, ${String(now.getHours()).padStart(2, '0')} h ${String(now.getMinutes()).padStart(2, '0')}`;
}

const WAIT_ACTIONS = {
  t3_accord: ['Ouvrir dans l’Atelier', 'btn-amber'],
  reponse: ['Lire', 'btn-primary'],
  partielle: ['Continuer la réponse', 'btn-amber'],
  accord: ['Répondre', 'btn-amber'],
  drive: ['Ouvrir', 'btn-ghost'],
  lot: ['Voir le lot', 'btn-amber'],
  attente: ['Ouvrir', 'btn-ghost'],
};
const WAIT_TITLES = {
  t3_accord: (it) => `Atelier T3 attend ta réponse : « ${it.title} »`,
  reponse: (it) => `${agentName(it.agent)} a répondu : « ${it.title} »`,
  partielle: (it) => `Réponse coupée : « ${it.title} »`,
  accord: (it) => `Claude demande ton accord : ${it.title}`,
  drive: (it) => `À toi de lancer Gemini dans Google Drive : « ${it.title} »`,
  lot: (it) => `Lot à envoyer dans l’appli Gemini : ${it.title}`,
  attente: (it) => (/échoué/.test(it.detail || '') ? `Le dernier tour a échoué : « ${it.title} »` : `Échange IA en attente : « ${it.title} »`),
};

function waitRowHtml(it, names) {
  const [label, cls] = WAIT_ACTIONS[it.type] || ['Ouvrir', 'btn-ghost'];
  const sub = [names[it.projectId], it.type === 'reponse' || it.type === 'drive' ? '' : it.detail, it.at ? formatAgo(it.at) : ''].filter(Boolean).join(' · ');
  return `
    <div class="list-row home-row">
      <span class="icon-well ${cls === 'btn-amber' ? 'amber' : ''}"><span class="icon-slot" data-icon="${it.type === 'accord' ? 'shield' : it.type === 't3_accord' ? 'terminal' : it.type === 'lot' ? 'download' : 'messages'}"></span></span>
      <button class="list-row-main home-open" type="button" data-home-thread="${escapeHtml(it.threadId || '')}" data-home-run="${escapeHtml(it.runId || '')}" data-home-lot="${escapeHtml(it.lotId || '')}" data-home-t3-url="${escapeHtml(it.t3Page || '')}" data-home-t3-proj="${escapeHtml(it.projectId || '')}">
        <span class="list-row-title">${escapeHtml((WAIT_TITLES[it.type] || WAIT_TITLES.attente)(it))}</span>
        <span class="list-row-sub">${escapeHtml(sub)}</span>
      </button>
      <button class="btn ${cls} btn-sm" type="button" data-home-act="${it.type}" data-home-thread="${escapeHtml(it.threadId || '')}" data-home-run="${escapeHtml(it.runId || '')}" data-home-lot="${escapeHtml(it.lotId || '')}" data-home-t3-url="${escapeHtml(it.t3Page || '')}" data-home-t3-proj="${escapeHtml(it.projectId || '')}" data-home-agent="${escapeHtml(it.agent || '')}">${label}</button>
      ${(it.type === 'attente' || it.type === 'partielle') && it.threadId ? `<button class="btn btn-ghost btn-sm" type="button" data-home-ignore="${escapeHtml(it.threadId)}" title="Ne plus rappeler cet échange ici. Il reste dans « Échanges IA » et reviendra s’il bouge.">Ignorer</button>` : ''}
    </div>`;
}

function liveRowHtml(it, names) {
  if (it.kind === 't3') {
    const sub = [names[it.projectId], 'Atelier T3', it.startedAt ? formatAgo(it.startedAt) : ''].filter(Boolean).join(' · ');
    return `
      <div class="list-row home-row">
        <button class="list-row-main home-open" type="button" data-home-t3-url="${escapeHtml(it.t3Page || '')}" data-home-t3-proj="${escapeHtml(it.projectId || '')}">
          <span class="list-row-title"><span class="dot dot-warn home-pulse"></span> Atelier T3 travaille : « ${escapeHtml(it.title)} »</span>
          <span class="list-row-sub">${escapeHtml(sub)}</span>
        </button>
        <button class="btn btn-primary btn-sm" type="button" data-home-t3-url="${escapeHtml(it.t3Page || '')}" data-home-t3-proj="${escapeHtml(it.projectId || '')}" data-home-act="t3_open">Ouvrir</button>
      </div>`;
  }
  const who = `${agentName(it.agent)}${it.effort ? ` (${EFFORT_SHORT[it.effort].toLowerCase()})` : ''}`;
  const usual = it.typicalSec ? `à cet effort, une réponse prend en général ${formatTypical(it.typicalSec[0], it.typicalSec[1])}` : '';
  const since = `depuis ${formatAgo(it.startedAt).replace('il y a ', '').replace('à l’instant', 'un instant')}`;
  // File d'attente (vague 4) : la demande n'est pas encore partie.
  const waits = it.queued ? (it.ahead ? `${it.ahead} demande${it.ahead > 1 ? 's' : ''} devant elle` : 'la prochaine à partir') : '';
  const by = it.by === 'claude-code' ? 'lancé par Claude Code' : '';
  const sub = [names[it.projectId], it.queued ? `dans la file ${since}` : since, it.queued ? waits : usual, by].filter(Boolean).join(' · ');
  return `
    <div class="list-row home-row">
      <button class="list-row-main home-open" type="button" data-home-thread="${escapeHtml(it.threadId || '')}" data-home-run="${escapeHtml(it.runId || '')}" data-home-lot="${escapeHtml(it.lotId || '')}">
        <span class="list-row-title">${it.queued ? `<span class="badge badge-muted">file d’attente</span> ${escapeHtml(who)} attend son tour` : `<span class="dot dot-warn home-pulse"></span> ${escapeHtml(who)} travaille`} : « ${escapeHtml(it.title)} »</span>
        <span class="list-row-sub">${escapeHtml(sub)}</span>
      </button>
      <button class="btn btn-ghost btn-sm" type="button" data-home-stop="${escapeHtml(it.runId)}" data-home-thread="${escapeHtml(it.threadId || '')}">${it.queued ? 'Retirer' : 'Arrêter'}</button>
    </div>`;
}

/** Version 1.11.0 : un travail de fond en cours (action « fond » d'un projet). */
function fondRowHtml(f, names) {
  const sub = [names[f.projectId], `depuis ${formatAgo(f.startedAt).replace('il y a ', '').replace('à l’instant', 'un instant')}`, f.carte ? 'carte graphique réservée' : ''].filter(Boolean).join(' · ');
  return `
    <div class="list-row home-row">
      <button class="list-row-main home-open" type="button" data-home-project="${escapeHtml(f.projectId)}">
        <span class="list-row-title"><span class="dot dot-warn home-pulse"></span> Travail de fond en cours : « ${escapeHtml(f.label)} »</span>
        <span class="list-row-sub">${escapeHtml(sub)}</span>
      </button>
      <button class="btn btn-ghost btn-sm" type="button" data-home-project="${escapeHtml(f.projectId)}">Voir</button>
    </div>`;
}

function projectCardHtml(p, state, t3) {
  const local = !p.nodeId || p.nodeId === 'local';
  const atelier = local && t3?.configure && !t3.lectureSeule;
  const reprise = !atelier && p.dernierFil;
  const tags = [
    p.t3Perime ? `<span class="badge badge-amber">T3 · ${p.t3DernierReleve ? 'relevé ' + escapeHtml(formatAgo(p.t3DernierReleve)) : 'état inconnu'}</span>` : '',
    p.t3Attend ? `<span class="badge badge-amber">${p.t3Attend} T3 t’attend</span>` : '',
    p.t3Fils ? `<span class="badge badge-cyan">${p.t3Fils} fil${p.t3Fils > 1 ? 's' : ''} T3</span>` : '',
    p.filsActifs ? `<span class="badge badge-muted">${p.filsActifs} échange${p.filsActifs > 1 ? 's' : ''} IA</span>` : '',
    !local ? `<span class="badge badge-violet">sur ${escapeHtml(nodeName(state.nodes, p.nodeId))}</span>` : '',
    p.readOnly ? '<span class="badge badge-muted">lecture seule</span>' : '',
  ].filter(Boolean).join(' ');
  return `
    <article class="card home-project">
      <div class="flex-between" style="gap:0.5rem;align-items:flex-start"><span class="flex-gap" style="flex-wrap:nowrap;min-width:0"><span class="icon-well ${local ? '' : 'violet'}"><span class="icon-slot" data-icon="${local ? 'folder' : 'server'}"></span></span><h3>${escapeHtml(p.name)}</h3></span><span class="flex-gap" style="flex-wrap:wrap;justify-content:flex-end">${tags}</span></div>
      ${p.etat ? `<p><strong>Où on en est :</strong> ${escapeHtml(p.etat)}</p>` : '<p class="muted">Décris en deux lignes où en est ce projet et quelle est la prochaine étape.</p>'}
      ${p.prochaine ? `<p class="muted"><strong>Prochaine étape :</strong> ${escapeHtml(p.prochaine)}</p>` : ''}
      ${p.updatedAt ? `<p class="muted home-small">État mis à jour ${escapeHtml(formatAgo(p.updatedAt))}</p>` : ''}
      <div class="flex-gap">
        ${atelier
          ? `<button class="btn btn-primary btn-sm" type="button" data-home-t3-open="${escapeHtml(p.id)}"><span class="icon-slot" data-icon="terminal"></span> Ouvrir dans l’Atelier</button>
             <button class="btn btn-ghost btn-sm" type="button" data-home-t3-new="${escapeHtml(p.id)}" title="Démarrer un nouveau fil T3 avec le contexte NEXUS de ce projet">+ Fil avec contexte</button>`
          : reprise ? `<button class="btn btn-primary btn-sm" type="button" data-home-resume="${escapeHtml(p.dernierFil)}">Reprendre</button>` : ''}
        <button class="btn ${atelier || reprise ? 'btn-ghost' : 'btn-primary'} btn-sm" type="button" data-home-project="${escapeHtml(p.id)}" data-home-section="${p.etat ? '' : 'etat'}">${p.etat ? 'Fiche projet' : 'Écrire l’état'}</button>
        ${!atelier && !reprise && p.etat ? `<button class="btn btn-ghost btn-sm" type="button" data-home-ask="${escapeHtml(p.id)}">Nouvelle demande</button>` : ''}
      </div>
    </article>`;
}

function toolsHtml(state) {
  const { env, missions, nodes, ideas } = state;
  const others = nodes.filter((n) => n.type === 'ssh');
  return `
    <details class="card home-tools" id="home-tools">
      <summary>Outils installés, missions favorites et coffre à idées</summary>
      <div style="display:grid;gap:1rem;margin-top:0.9rem">
        <section class="grid-4">
          <div class="kpi-card"><div class="kpi-label">Gemini (Antigravity)</div><div class="kpi-value" style="color:var(--cyan)">${env.tools.agy.available ? 'Prêt' : 'Absent'}</div><div class="kpi-foot mono">${escapeHtml(env.tools.agy.version)}</div></div>
          <div class="kpi-card"><div class="kpi-label">Claude Code</div><div class="kpi-value" style="color:var(--amber)">${env.tools.claude.available ? 'Prêt' : 'Absent'}</div><div class="kpi-foot mono">${escapeHtml(env.tools.claude.version)}</div></div>
          <div class="kpi-card"><div class="kpi-label">Machines</div><div class="kpi-value" style="color:var(--violet)">${nodes.length}</div><div class="kpi-foot">${others.length ? `dont ${others.length} autre${others.length > 1 ? 's' : ''} PC` : 'ce PC seulement'}</div></div>
          <div class="kpi-card"><div class="kpi-label">Ce PC</div><div class="kpi-value">${env.cores} <span style="font-size:0.9rem;color:var(--muted)">threads</span></div><div class="kpi-foot">${env.freeMemGB} Go libres sur ${env.totalMemGB} Go</div></div>
        </section>
        <section>
          <div class="card-header"><h3 class="card-title">Missions favorites</h3><button class="btn btn-ghost btn-sm" type="button" id="home-all-missions">Toutes les missions (${missions.length})</button></div>
          <div class="mission-grid">
            ${missions.slice(0, 6).map((m) => `
              <button class="mission-card" type="button" data-home-mission="${escapeHtml(m.id)}">
                <div class="mission-card-top"><span class="badge badge-${m.accent === 'amber' ? 'amber' : m.accent === 'violet' ? 'violet' : 'cyan'}">${escapeHtml(m.category)}</span><span class="badge badge-muted">${m.recommendedAgent === 'claude' ? 'Claude' : 'Gemini'}</span></div>
                <h3>${escapeHtml(m.title)}</h3><p>${escapeHtml(m.description)}</p>
              </button>`).join('')}
          </div>
        </section>
        <section>
          <div class="card-header"><h3 class="card-title">Coffre à idées</h3><button class="btn btn-ghost btn-sm" type="button" id="home-add-idea">+ Ajouter</button></div>
          <div class="list-stack">
            ${ideas.length ? ideas.map((idea) => `
              <div class="list-row" style="align-items:flex-start">
                <div class="list-row-main" style="white-space:normal">
                  <div class="flex-gap"><span class="badge badge-amber">${escapeHtml(idea.badge || 'Idée')}</span><strong style="font-size:0.9rem">${escapeHtml(idea.title)}</strong></div>
                  <p class="muted" style="margin:0.35rem 0 0;font-size:0.8rem">${escapeHtml(idea.pitch)}</p>
                </div>
                <div class="row-actions" style="flex-direction:column;align-items:flex-end">
                  <button class="btn btn-ghost btn-sm" type="button" data-home-idea="${escapeHtml(idea.id)}">En faire une mission</button>
                  <button class="btn btn-ghost btn-sm" type="button" data-home-del-idea="${escapeHtml(idea.id)}">Retirer</button>
                </div>
              </div>`).join('') : '<div class="empty-state">Aucune idée notée.</div>'}
          </div>
        </section>
      </div>
    </details>`;
}

export function renderDashboard(container, ctx) {
  stopTimer();
  const { ui } = ctx;
  if (!container.querySelector('#home-page')) container.innerHTML = ui.home ? '' : '<div class="card muted">Chargement…</div>';
  if (ui.home && !container.querySelector('#home-page')) draw(container, ctx, ui.home);
  load(container, ctx);
}

async function load(container, ctx) {
  const { ui } = ctx;
  const home = await api.getHome().catch((err) => ({ error: err.message }));
  if (!container.isConnected || ctx.activeView?.() !== 'dashboard') return;
  if (home.error) {
    if (!container.querySelector('#home-page')) container.innerHTML = `<div class="card">${escapeHtml(home.error)}</div>`;
  } else {
    ctx.updateNavPills?.(home);
    const same = ui.home && JSON.stringify({ ...ui.home, at: '' }) === JSON.stringify({ ...home, at: '' });
    ui.home = home;
    // Redessiné seulement si quelque chose a changé (la page ne saute pas pendant que tu lis).
    if (!same || !container.querySelector('#home-page')) draw(container, ctx, home);
  }
  // Relu toutes les 8 s quand une IA travaille, toutes les 30 s sinon.
  timer = setTimeout(() => load(container, ctx), home.enCours?.length || home.fonds?.length ? 8000 : 30000);
}

export function t3RecentsHtml(t3, names) {
  if (t3?.lectureSeule || t3?.perime) {
    const anciens = (t3.anciens || []).slice(0, 4);
    const titre = t3.lectureSeule ? 'Atelier T3 en lecture seule'
      : t3.garde?.etat === 'demarrage' ? 'L’Atelier T3 démarre…' : 'Inventaire T3 incomplet';
    const avertissement = t3.lectureSeule ? t3.diagnostic : t3.garde?.detail || t3.erreur;
    return `
      <section class="home-t3-strip" role="status">
        <div>
          <strong><span class="dot dot-warn"></span> ${titre}</strong>
          <div class="muted">${escapeHtml(avertissement || 'Impossible de vérifier tous les fils pour le moment.')}</div>
          ${anciens.length ? `<details><summary>Derniers fils connus · activité à confirmer</summary>
            ${anciens.map((f) => `<div>${escapeHtml([names[f.projetId] || f.projetNom, f.titre, f.releveLe ? 'relevé ' + formatAgo(f.releveLe) : 'date inconnue'].filter(Boolean).join(' · '))}</div>`).join('')}
          </details>` : ''}
        </div>
        ${t3.lectureSeule ? '' : '<button class="btn btn-ghost btn-sm" type="button" data-home-act="t3_open">Ouvrir l’Atelier</button>'}
      </section>`;
  }
  if (!t3?.disponible) {
    const g = t3?.garde;
    if (!g?.actif) return '';
    // T3 réglé mais pas prêt : dit ici, sinon l'accueil laisserait croire que tout va bien.
    const starting = g.etat === 'demarrage' || g.etat === 'pret';
    return `
    <section class="home-t3-strip">
      <div class="flex-gap"><span class="dot ${starting ? 'dot-warn home-pulse' : 'dot-err'}"></span> <strong>${starting ? 'L’Atelier T3 démarre…' : 'L’Atelier T3 ne répond pas'}</strong></div>
      <button class="btn btn-ghost btn-sm" type="button" data-home-act="t3_open">Ouvrir l’Atelier</button>
    </section>`;
  }
  const recents = (t3.recents || []).slice(0, 4);
  return `
    <section class="home-t3-strip">
      <div style="display:grid;gap:0.15rem">
        <div class="flex-gap">
          <span class="dot dot-ok"></span>
          <strong>Atelier T3 prêt</strong>
          <span class="badge badge-cyan">${t3.total} fil${t3.total > 1 ? 's' : ''}</span>
          ${t3.enAttente ? `<span class="badge badge-amber">${t3.enAttente} en attente</span>` : ''}
          ${t3.echecs ? `<span class="badge badge-danger">${t3.echecs} en échec</span>` : ''}
          ${t3.clos ? `<span class="badge badge-muted" title="Fils rangés dans « Clos » sur T3 : ils ne sont plus rappelés ici.">${t3.clos} clos</span>` : ''}
        </div>
        <span class="muted" style="font-size:0.8rem">${recents.length ? 'Reprends directement l’un de tes fils récents ou démarre-en un avec contexte NEXUS.' : 'Aucun fil récent : choisis un projet ci-dessous pour démarrer.'}</span>
      </div>
      <div class="flex-gap">
        ${recents.map((f) => `
          <button class="btn btn-ghost btn-sm" type="button" data-home-t3-url="${escapeHtml(f.page)}" data-home-t3-proj="${escapeHtml(f.projetId || '')}" data-home-act="t3_open" title="${escapeHtml(`${names[f.projetId] || f.projetNom || ''} · ${f.titre}`)}">
            ${f.attend ? '<span class="dot dot-warn"></span>' : f.echec ? '<span class="dot dot-err" title="La dernière réponse a échoué"></span>' : ''}
            <span>${escapeHtml(f.titre.slice(0, 32))}${f.titre.length > 32 ? '…' : ''}</span>
          </button>`).join('')}
      </div>
    </section>`;
}

/** 1.21.0 : heure de retour d'un fil T3 reporté. */
export function reveilText(iso, now = Date.now()) {
  if (!iso) return 'revient quand T3 le réveillera';
  const min = Math.round((new Date(iso).getTime() - now) / 60000);
  if (!Number.isFinite(min)) return 'revient quand T3 le réveillera';
  if (min < 1) return 'réveil imminent';
  // Heure fixe plutôt que « dans N min » : l'accueil n'est redessiné que si quelque chose change.
  const clock = formatClock(iso, new Date(now));
  return clock.startsWith('le ') ? `revient ${clock}` : `revient à ${clock}`;
}

/**
 * 1.21.0 : fils T3 « Reportés », sous ce qui t'attend et ce qui tourne. Absente s'il n'y en a pas ;
 * repliée au-delà de 3 fils (sauf si tu l'as ouverte). Les fils « Clos » ne sont que comptés dans le bandeau T3.
 */
export function reportesHtml(reportes, names, { open = null } = {}) {
  if (!reportes?.length) return '';
  const isOpen = open === null ? reportes.length <= 3 : open;
  return `
    <details class="card home-interia home-reportes" id="home-reportes" ${isOpen ? 'open' : ''}>
      <summary>
        <span class="flex-gap"><span class="icon-slot" data-icon="terminal"></span> Fils T3 reportés</span>
        <span class="badge badge-muted">${reportes.length}</span>
      </summary>
      <div class="list-stack" style="margin-top:0.75rem">${reportes.map((f) => {
        const sub = [names[f.projetId] || f.projetNom, reveilText(f.reveil)].filter(Boolean).join(' · ');
        return `
        <div class="list-row home-row">
          <button class="list-row-main home-open" type="button" data-home-t3-url="${escapeHtml(f.page || '')}" data-home-t3-proj="${escapeHtml(f.projetId || '')}">
            <span class="list-row-title">${f.enCours ? '<span class="dot dot-warn home-pulse" title="Une IA y travaille encore"></span> ' : ''}« ${escapeHtml(f.titre)} »${f.enCours ? ' <span class="badge badge-amber">travaille</span>' : ''}</span>
            <span class="list-row-sub">${escapeHtml(sub)}</span>
          </button>
          <button class="btn btn-ghost btn-sm" type="button" data-home-t3-url="${escapeHtml(f.page || '')}" data-home-t3-proj="${escapeHtml(f.projetId || '')}" data-home-act="t3_open">Ouvrir</button>
        </div>`;
      }).join('')}</div>
    </details>`;
}

/** Jauge du quota : redessinée seule quand le quota arrive (la page ne saute pas). */
let quotaCtx = null;
function drawDial(ctx) {
  quotaCtx = ctx;
  const box = document.getElementById('home-quota');
  if (!box) return;
  const cards = [
    ['Gemini', ctx.quota, 'quotaPeriode'],
    ['Codex', ctx.codexQuota, 'codexPeriode'],
    ['Claude', ctx.claudeQuota, 'claudePeriode'],
  ].filter(([, q]) => q?.known);
  box.hidden = !cards.length;
  box.parentElement.classList.toggle('sans-quota', !cards.length);
  box.parentElement.classList.toggle('deux-quotas', cards.length === 2);
  box.parentElement.classList.toggle('trois-quotas', cards.length === 3);
  box.innerHTML = cards.map(([name, q, key]) =>
    `<section class="card home-quota">${dialHtml(q, ctx.ui[key], name)}</section>`).join('');
  cards.forEach(([, , key], i) => {
    box.children[i].querySelectorAll('[data-dial]').forEach((b) => b.addEventListener('click', () => {
      ctx.ui[key] = b.dataset.dial;
      drawDial(ctx);
    }));
  });
}
if (typeof document !== 'undefined') document.addEventListener('nexus:quota', () => { if (quotaCtx) drawDial(quotaCtx); });

function draw(container, ctx, home) {
  const { state, ui, notify } = ctx;
  const names = home.nomsProjets || {};
  const toolsOpen = container.querySelector('#home-tools')?.open || false;
  const interIaOpen = container.querySelector('#home-interia')?.open || false;
  const reportesEl = container.querySelector('#home-reportes');
  const reportesOpen = reportesEl ? reportesEl.open : null;

  // Sépare ce qui te concerne directement (Atelier T3, accords, lots, Drive) des échanges automatiques entre IA.
  const directAttend = (home.attend || []).filter((it) => !it.threadId || it.type === 'accord' || it.type === 'drive');
  const interIaAttend = (home.attend || []).filter((it) => it.threadId && it.type !== 'accord' && it.type !== 'drive');
  const hasLive = home.enCours.length > 0 || (home.fonds || []).length > 0;
  const allQuiet = directAttend.length === 0 && !hasLive && !home.t3?.echecs && !home.t3?.perime && !home.t3?.lectureSeule;

  container.innerHTML = `
    <div id="home-page" class="home-page">
      <div class="home-head">
        <div><h2 class="home-hello">${greeting()}. Voici où tu en es.</h2><p class="muted">${escapeHtml(dateLine())}</p></div>
        ${!home.t3?.configure ? '<div class="ux-atelier-absent"><span class="muted">Atelier T3 non configuré</span> <button class="btn btn-ghost btn-sm" type="button" data-home-act="t3_open">Configurer l’Atelier</button></div>' : home.t3.lectureSeule ? '' : '<button class="btn btn-ghost" type="button" id="home-new-t3"><span class="icon-slot" data-icon="plus"></span> Fil T3 avec contexte</button>'}
      </div>

      <div class="home-bento sans-quota"><div class="home-now">
      ${t3RecentsHtml(home.t3, names)}

      ${allQuiet ? `
        <div class="home-quiet-bar" id="home-attend">
          <span class="flex-gap"><span class="dot dot-ok"></span> Tout est calme — rien ne t’attend, aucune IA ne tourne en arrière-plan.</span>
          <button class="btn btn-ghost btn-sm" type="button" id="home-queue">File et quota</button>
        </div>
      ` : `
        ${directAttend.length ? `
          <section class="card" aria-labelledby="home-t-attend">
            <div class="card-header"><h2 class="card-title" id="home-t-attend">Ce qui t’attend</h2><span class="badge badge-danger" id="home-attend-count">${directAttend.length}</span></div>
            <div class="list-stack" id="home-attend">${directAttend.map((it) => waitRowHtml(it, names)).join('')}</div>
          </section>
        ` : ''}
        ${hasLive ? `
          <section class="card" aria-labelledby="home-t-cours">
            <div class="card-header"><h2 class="card-title" id="home-t-cours">En cours</h2><button class="btn btn-ghost btn-sm" type="button" id="home-queue">File et quota</button></div>
            ${home.enCours.length ? `<div class="list-stack" id="home-live">${home.enCours.map((it) => liveRowHtml(it, names)).join('')}</div>` : ''}
            ${(home.fonds || []).length ? `<div class="list-stack" id="home-fonds" style="margin-top:0.5rem">${home.fonds.map((f) => fondRowHtml(f, names)).join('')}</div>` : ''}
          </section>
        ` : ''}
      `}
      ${reportesHtml(home.t3?.reportes, names, { open: reportesOpen })}
      </div><div class="home-quotas" id="home-quota" hidden></div></div>

      <div class="card-header" style="margin:0.15rem 0 0"><h2 class="card-title">Tes projets</h2><button class="btn btn-ghost btn-sm" type="button" id="home-projects">Tous les projets</button></div>
      <div class="grid-2" id="home-projets">${home.projets.map((p) => projectCardHtml(p, state, home.t3)).join('')}</div>

      ${interIaAttend.length ? `
        <details class="card home-interia" id="home-interia" ${interIaOpen ? 'open' : ''}>
          <summary>
            <span class="flex-gap"><span class="icon-slot" data-icon="messages"></span> Échanges entre IA à consulter</span>
            <span class="badge badge-muted">${interIaAttend.length}</span>
          </summary>
          <div class="list-stack" style="margin-top:0.75rem">${interIaAttend.slice(0, 8).map((it) => waitRowHtml(it, names)).join('')}</div>
          ${interIaAttend.length > 8 ? `<p class="muted" style="margin:0.6rem 0 0;font-size:0.8rem">… et ${interIaAttend.length - 8} autres dans « Échanges IA ».</p>` : ''}
        </details>
      ` : ''}

      ${toolsHtml(state)}
    </div>`;
  if (toolsOpen) container.querySelector('#home-tools').open = true;
  drawDial(ctx);
  hydrateIcons(container);

  const openLot = (lotId) => { ui.lotId = lotId; ctx.navigate('lots'); };
  const open = (threadId, runId, lotId = '', t3Url = '', t3Proj = '') => (
    t3Url ? ctx.openT3({ projectId: t3Proj, threadUrl: t3Url })
      : lotId ? openLot(lotId)
        : threadId ? ctx.openThread(threadId)
          : runId ? ctx.openRunInHistory(runId) : null
  );
  container.querySelector('#home-new-t3')?.addEventListener('click', () => ctx.openT3({ compose: true }));
  container.querySelector('#home-projects')?.addEventListener('click', () => ctx.navigate('projects'));
  container.querySelector('#home-queue')?.addEventListener('click', () => ctx.navigate('queue'));
  container.querySelectorAll('.home-open:not([data-home-project])').forEach((b) => b.addEventListener('click', () => open(
    b.getAttribute('data-home-thread'),
    b.getAttribute('data-home-run'),
    b.getAttribute('data-home-lot'),
    b.getAttribute('data-home-t3-url'),
    b.getAttribute('data-home-t3-proj'),
  )));
  container.querySelectorAll('[data-home-act]').forEach((b) => b.addEventListener('click', async () => {
    const act = b.getAttribute('data-home-act');
    if (act === 't3_accord' || act === 't3_open') {
      ctx.openT3({ projectId: b.getAttribute('data-home-t3-proj') || '', threadUrl: b.getAttribute('data-home-t3-url') || '' });
      return;
    }
    const threadId = b.getAttribute('data-home-thread');
    if (act === 'partielle' && threadId) {
      // « Continuer la réponse » : la même IA reprend où elle s'est arrêtée, puis on ouvre la conversation.
      if (!ctx.quotaGate(b, b.getAttribute('data-home-agent') === 'agy')) return;
      b.disabled = true;
      try {
        await api.threadTurn(threadId, { continuePartial: true });
        ui.threadScrollEnd = true;
      } catch (err) {
        notify(err.message, 'err');
        b.disabled = false;
        return;
      }
    }
    open(threadId, b.getAttribute('data-home-run'), b.getAttribute('data-home-lot'));
  }));
  container.querySelectorAll('[data-home-ignore]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try {
      await api.ignoreThread(b.getAttribute('data-home-ignore'));
      notify('Retiré de l’accueil. Il reste dans « Échanges IA » et reviendra ici s’il bouge.', 'ok');
      load(container, ctx);
    } catch (err) {
      notify(err.message, 'err');
      b.disabled = false;
    }
  }));
  container.querySelectorAll('[data-home-stop]').forEach((b) => b.addEventListener('click', async () => {
    // Deux clics : arrêter un tour perd ce que l'IA était en train d'écrire.
    if (b.dataset.armed !== '1') {
      b.dataset.armed = '1';
      b.textContent = 'Confirmer l’arrêt';
      b.classList.add('btn-danger');
      const label = b.textContent;
      setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = label; b.classList.remove('btn-danger'); } }, 6000);
      return;
    }
    b.disabled = true;
    const threadId = b.getAttribute('data-home-thread');
    try {
      if (threadId) await api.stopThread(threadId);
      else await api.cancelRun(b.getAttribute('data-home-stop'));
      notify('Arrêt demandé.', 'info');
    } catch (err) {
      notify(err.message, 'err');
    }
    stopTimer();
    load(container, ctx);
  }));
  container.querySelectorAll('[data-home-t3-open]').forEach((b) => b.addEventListener('click', () => ctx.openT3({ projectId: b.getAttribute('data-home-t3-open') })));
  container.querySelectorAll('[data-home-t3-new]').forEach((b) => b.addEventListener('click', () => ctx.openT3({ projectId: b.getAttribute('data-home-t3-new'), compose: true })));
  container.querySelectorAll('[data-home-resume]').forEach((b) => b.addEventListener('click', () => ctx.openThread(b.dataset.homeResume)));
  container.querySelectorAll('[data-home-ask]').forEach((b) => b.addEventListener('click', () => ctx.openDemande(b.getAttribute('data-home-ask'))));
  container.querySelectorAll('[data-home-project]').forEach((b) => b.addEventListener('click', () => {
    ctx.openProject(b.dataset.homeProject, b.dataset.homeSection ?? 'actions');
  }));
  container.querySelector('#home-all-missions')?.addEventListener('click', () => ctx.navigate('missions'));
  container.querySelector('#home-add-idea')?.addEventListener('click', () => ctx.openNewIdeaModal());
  container.querySelectorAll('[data-home-mission]').forEach((b) => b.addEventListener('click', () => ctx.launchMissionById(b.getAttribute('data-home-mission'))));
  container.querySelectorAll('[data-home-idea]').forEach((b) => b.addEventListener('click', () => ctx.sendIdeaToMission(b.getAttribute('data-home-idea'))));
  container.querySelectorAll('[data-home-del-idea]').forEach((b) => b.addEventListener('click', () => ctx.removeIdea(b.getAttribute('data-home-del-idea'))));
}
