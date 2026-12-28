/**
 * Page « Images » (audit du 09/12/2026, fiche B4a ; refaite le 10/12 avec le moteur du Studio Images Local) :
 * interface du générateur d'images local. Un lot = une ou plusieurs descriptions (séparées par « || »), le modèle
 * n'est chargé qu'une fois, la progression suit chaque étape, et la galerie est le dossier commun avec le Studio.
 * Tout se passe sur ce PC, par la carte graphique : pas de quota, rien ne sort de la machine
 * (sauf « Améliorer ma description » avec Gemini ou Claude, qui envoie la description à l'IA choisie, comme une
 * mission ; avec « IA locale », un modèle d'Ollama la réécrit sur ce PC et rien ne sort).
 */
import { api } from '../api.mjs';
import { hydrateIcons } from '../icons.mjs';
import { escapeHtml } from '../markdown.mjs';
import { EFFORT_LABELS, EFFORT_ORDER } from '../models.mjs';
import { formatDuration, statusInfo } from '../format.mjs';
import { nodeHasAgent } from '../node-agents.mjs';
import { projectNodeId } from '../tag-filter.mjs';

const COUNTS = [1, 2, 3, 4];
const FALLBACK_FORMATS = { carre: { label: 'Carré', largeur: 1024, hauteur: 1024 }, paysage: { label: 'Paysage', largeur: 1280, hauteur: 768 }, portrait: { label: 'Portrait', largeur: 768, hauteur: 1280 }, 'quatre-tiers': { label: '4:3', largeur: 1152, hauteur: 896 }, rapide: { label: 'Rapide', largeur: 768, hauteur: 768 } };
/** Les descriptions d'un lot : « || » les sépare (le modèle n'est chargé qu'une fois pour toutes). */
const splitPrompts = (text) => String(text || '').split(/\|\|+/).map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
/** Durée d'un lot : chargement du modèle une fois, puis chaque image. */
/** Version 1.13.0 : moteur choisi (Z-Image ou recette ComfyUI) et sa durée par image. */
const selectedEngine = (st) => (st.data?.moteurs || []).find((m) => m.id === st.draft?.moteur) || null;
const isComfyEngine = (st) => Boolean(selectedEngine(st) && selectedEngine(st).id !== 'zimage');
/** Version 1.15.0 : mémoire de la carte que demande le moteur choisi. */
const needOf = (st) => { const e = selectedEngine(st); return e && e.memoireGo ? { titre: e.titre, go: e.memoireGo } : null; };
const secondsPerImageOf = (st) => (isComfyEngine(st) ? selectedEngine(st).estimationSec : (st.data?.config.secondsPerImage || 20));
// 1.17.3 (audit E1.6) : Z-Image déjà prêt (gardé en mémoire) : pas de chargement à compter.
const jobSeconds = (st, total) => (!isComfyEngine(st) && st.data?.pret?.actif && st.data?.pret?.pret ? 3 : (st.data?.config.secondsToLoad || 40)) + total * secondsPerImageOf(st);
const IMPROVE_PROMPT = 'Réécris cette description en une consigne détaillée en anglais pour un générateur d’images réaliste '
  + '(sujet, décor, époque, lumière, cadrage, style photographique). Rends seulement la consigne, sans guillemets ni commentaire.';

let pollTimer = null;

function stopPolling() {
  clearTimeout(pollTimer);
  pollTimer = null;
}

function draftOf(ui) {
  ui.images ||= { draft: { prompt: '', format: 'carre', largeur: 1024, hauteur: 1024, nombre: 1, graine: '', etapes: 9, prive: true, moteur: 'zimage', reecrire: true }, data: null, gpu: null, improve: null, busyReasons: null };
  return ui.images;
}

/** Version 1.15.0 (idée 7) : menu Style de Krea 2 (pastilles avec aperçu), à part des LoRA à soi. */
function styleRowHtml(d, styles, refEngine) {
  if (!styles.length && !refEngine) return '';
  const chosen = styles.find((l) => l.fichier === d.style);
  const force = Number.isFinite(Number(d.styleForce)) ? Number(d.styleForce) : 1;
  const chip = (l) => {
    const on = (l ? l.fichier : '') === (chosen ? chosen.fichier : '');
    const stem = l ? l.fichier.replace(/\.safetensors$/, '') : '';
    return `<button class="img-style ${on ? 'selected' : ''}" type="button" role="radio" aria-checked="${on}" data-img-style="${l ? escapeHtml(l.fichier) : ''}" title="${l ? escapeHtml(l.aide || l.titre) : 'Pas de style imposé : rendu naturel de Krea 2'}">
      ${l ? `<img src="/img/styles/${escapeHtml(stem)}.jpg" alt="" loading="lazy" onerror="this.remove()">` : '<span class="img-style-none" aria-hidden="true">—</span>'}
      <span>${l ? escapeHtml(l.titre) : 'Aucun'}</span></button>`;
  };
  return `
          <div style="display:grid;gap:0.35rem" id="img-style-row">
            <div class="flex-gap" style="align-items:center;gap:0.5rem;flex-wrap:wrap"><label style="margin:0">Style</label>
              ${chosen ? `<label for="img-style-force" style="margin:0;font-weight:400;font-size:0.8rem">force</label><input type="range" id="img-style-force" min="0.3" max="1.5" step="0.05" value="${force}" style="width:110px;flex:none"><span id="img-style-force-val" style="min-width:2.5rem;font-size:0.8rem">${force.toFixed(2).replace('.', ',')}</span>` : ''}</div>
            <div class="img-styles" role="radiogroup" aria-label="Style">${[null, ...styles].map(chip).join('')}${refEngine ? `<button class="img-style" type="button" data-img-style-ref="${escapeHtml(refEngine.id)}" title="Krea 2 reprend le style (couleurs, matière, trait) d’une image de ta galerie"><span class="img-style-none" aria-hidden="true">🖼</span><span>D’après une de mes images…</span></button>` : ''}</div>
            <span class="muted" style="font-size:0.74rem">${chosen ? `${escapeHtml(chosen.aide)} Sa phrase (« ${escapeHtml(chosen.declencheur)} ») est ajoutée toute seule. Décris le sujet, pas le style.` : 'Un style officiel de Krea 2 : il s’applique à tout ce que tu décris.'}</span>
          </div>`;
}

/** Version 1.15.0 (idée 6) : comparer avec un second moteur (option discrète, fermée par défaut). */
/** Version 1.16.0 : « Garder Z-Image prêt » (éteint par défaut). */
function warmRowHtml(st) {
  const p = st.data?.pret;
  if (!p) return '';
  const minutes = [5, 10, 20, 30, 60];
  const status = !p.actif ? '' : p.occupe ? 'en train de dessiner' : p.pret ? `prêt${p.libreDansSec !== null ? ` · se libère dans ${Math.max(1, Math.round(p.libreDansSec / 60))} min` : ''}` : p.charge ? 'chargement (≈ 20 s, une seule fois)' : 'se chargera à la prochaine image';
  return `<div class="img-warm" id="img-warm-row">
    <label class="flex-gap" style="cursor:pointer;font-weight:500;font-size:0.86rem;flex-wrap:nowrap"><input type="checkbox" id="img-warm" ${p.actif ? 'checked' : ''} style="width:auto;flex:none"> <span>Garder Z-Image prêt</span></label>
    ${p.actif ? `<select id="img-warm-min" aria-label="Se libère après" style="width:auto">${minutes.map((m) => `<option value="${m}" ${m === p.minutes ? 'selected' : ''}>${m} min sans image</option>`).join('')}</select>
    <span class="img-warm-state ${p.pret ? 'on' : ''}">${escapeHtml(status)}</span>
    ${p.charge && !p.occupe ? '<button class="btn btn-ghost btn-sm" type="button" id="img-warm-free">Libérer maintenant</button>' : ''}` : ''}
    <span class="muted" style="font-size:0.74rem;flex-basis:100%;line-height:1.45">Les images suivantes partent en ≈ 15 s au lieu de ≈ 40 s. Les modèles attendent dans la <strong>mémoire du PC</strong> (≈ 14 Go), pas sur la carte : la carte reste libre pour tes jeux entre deux images. Il se libère tout seul après le délai choisi, avant tout autre outil (retouches, Krea…) et au redémarrage de NEXUS.</span>
  </div>`;
}

/**
 * 1.17.3 (audit E1.1) : moins de boutons « Moteur ». Une recette « → 4K » devient une case sous son moteur de base, et
 * « style d'une de mes images » reste dans le menu Style de Krea 2. Rend l'id du bouton à montrer comme choisi.
 */
function engineBase(engines, id) {
  const m = engines.find((x) => x.id === id);
  if (!m) return id;
  if (/-4k$/.test(id) && engines.some((x) => x.id === id.replace(/-4k$/, ''))) return id.replace(/-4k$/, '');
  if (m.styleImage) {
    const k = engines.find((x) => !x.styleImage && !/-4k$/.test(x.id) && (x.famille || '') === (m.famille || '') && x.lora);
    if (k) return k.id;
  }
  return id;
}
function engineButtons(engines) {
  return engines.filter((m) => engineBase(engines, m.id) === m.id);
}
function fourKRowHtml(d, engines) {
  const base = engineBase(engines, d.moteur);
  const twin = engines.find((x) => x.id === `${base}-4k`);
  if (!twin || engines.find((x) => x.id === d.moteur)?.styleImage) return '';
  const extra = Math.max(0, (twin.estimationSec || 0) - (engines.find((x) => x.id === base)?.estimationSec || 0));
  const on = d.moteur === twin.id;
  return `<label class="flex-gap" style="cursor:pointer;font-weight:400;font-size:0.85rem;flex-wrap:nowrap" title="${escapeHtml(twin.description || '')}"><input type="checkbox" id="img-4k" ${on ? 'checked' : ''} style="width:auto;flex:none"> <span style="flex:1;min-width:0">Agrandir chaque image en <strong>4K</strong> (SeedVR2 ×2, sur ce PC)${extra ? ` : environ ${Math.round(extra)} s de plus par image` : ''}</span></label>`;
}

function compareHtml(d, engines, engine) {
  const others = engines.filter((m) => m.id !== d.moteur && !m.styleImage);
  if (!others.length || engine?.styleImage) return '';
  if (!d.comparer || !others.some((m) => m.id === d.comparer)) {
    d.comparer = '';
    return '<button class="img-linkbtn" type="button" id="img-cmp-open" title="Même description, même graine : chaque moteur dessine l’image, pour voir lequel te plaît le plus">Comparer avec un autre moteur…</button>';
  }
  return `
          <div class="img-cmp" id="img-cmp-row">
            <label for="img-cmp" style="margin:0;font-weight:400;font-size:0.84rem">Comparer avec</label>
            <select id="img-cmp" style="width:auto">${others.map((m) => `<option value="${escapeHtml(m.id)}" ${d.comparer === m.id ? 'selected' : ''}>${escapeHtml(m.titre)}</option>`).join('')}</select>
            <button class="btn btn-ghost btn-sm" type="button" id="img-cmp-close" title="Ne plus comparer" aria-label="Ne plus comparer">✕</button>
            <span class="muted" style="font-size:0.74rem;flex-basis:100%">Même description et même graine ; le second moteur part tout seul quand le premier a fini. 4 images au plus. Les deux résultats se retrouvent côte à côte dans la galerie.</span>
          </div>`;
}

/** Version 1.15.0 : l'image dont Krea 2 suit le style (recette « style d'une de mes images »). */
function styleImageRowHtml(d, st) {
  const all = [...(st.data?.images || []), ...(st.data?.favoris || [])];
  const img = all.find((x) => x.id === d.styleImage);
  return `
          <div class="img-styleref" id="img-styleref-row">
            ${img ? `<img src="${imgSrc(img)}" alt="Image de style choisie">` : '<span class="img-style-none" aria-hidden="true">🖼</span>'}
            <div style="display:grid;gap:0.3rem;min-width:0">
              <strong style="font-size:0.85rem">${img ? 'Style de cette image' : d.styleImage ? 'Image choisie (plus affichée ici)' : 'Choisis l’image dont il faut suivre le style'}</strong>
              <span class="muted" style="font-size:0.74rem">Couleurs, matière, trait et lumière sont repris ; le sujet vient de ta description, pas de l’image.</span>
              <span><button class="btn btn-ghost btn-sm" type="button" id="img-styleref-pick">${d.styleImage ? 'Changer d’image…' : 'Choisir dans la galerie…'}</button></span>
            </div>
          </div>`;
}

/** Choix d'une LoRA (version 1.14.0 ; 1.17.0 : filtrée par famille de moteur). */
function loraRowHtml(d, loras) {
  const chosen = loras.find((l) => l.fichier === d.lora);
  const force = Number.isFinite(Number(d.loraForce)) ? Number(d.loraForce) : 1;
  const hint = !chosen ? 'Une LoRA apprend à l’IA une personne, un objet ou un style (bouton « Entraîner une LoRA » au-dessus de la galerie). Seules les LoRA faites pour ce moteur sont proposées.'
    : chosen.declencheur ? `Le mot « ${chosen.declencheur} » est ajouté tout seul à ta description. Force : ${chosen.famille === 'zimage' ? '1,5 conseillé avec Z-Image réaliste ; ' : '1 = normal ; '}baisse-la si l’image devient raide ou figée, monte-la si la LoRA ne se voit pas.`
      : 'LoRA venue d’ailleurs : si elle demande un mot déclencheur, écris-le dans ta description.';
  return `
          <div class="flex-gap" style="flex-wrap:wrap;align-items:center;gap:0.5rem" id="img-lora-row">
            <label for="img-lora" style="margin:0">LoRA</label>
            <select id="img-lora" style="width:auto;max-width:100%"><option value="">aucune</option>${loras.map((l) => `<option value="${escapeHtml(l.fichier)}" ${d.lora === l.fichier ? 'selected' : ''}>${escapeHtml(l.titre)}</option>`).join('')}</select>
            ${chosen ? `<label for="img-lora-force" style="margin:0;font-weight:400">force</label><input type="range" id="img-lora-force" min="0" max="1.5" step="0.05" value="${force}" style="width:120px;flex:none"><span id="img-lora-force-val" style="min-width:2.5rem">${force.toFixed(2).replace('.', ',')}</span>` : ''}
          </div>
          <span class="muted" style="font-size:0.74rem" id="img-lora-hint">${escapeHtml(hint)}</span>`;
}

function approx(sec) {
  if (sec < 58) return `${Math.max(5, Math.round(sec / 5) * 5)} s`;
  const rounded = Math.round(sec / 10) * 10;
  const min = Math.floor(rounded / 60);
  const rest = rounded % 60;
  return rest ? `${min} min ${String(rest).padStart(2, '0')}` : `${min} min`;
}

const goTxt = (bytes) => (bytes / 1024 ** 3).toFixed(1).replace('.', ',');

function gpuHtml(st) {
  if (st.data && !st.data.config.ready) return '<span class="badge badge-muted">Générateur non réglé</span>';
  if (st.data?.job) return '<button type="button" class="badge badge-amber img-gpu-badge" id="img-gpu-open" aria-expanded="' + Boolean(st.gpuOpen) + '" title="Voir ce qui occupe la carte">Carte graphique : création en cours</button>';
  if (!st.gpu) return '<span class="badge badge-muted">Carte graphique : vérification…</span>';
  const free = st.gpu.libreBytes;
  const mem = free !== null && free !== undefined ? ` · ${goTxt(free)} Go libres` : st.gpu.dedicatedBytes ? ` · ${goTxt(st.gpu.dedicatedBytes)} Go de mémoire pris` : '';
  const cls = st.gpu.reasons.length ? 'badge-amber' : 'badge-ok';
  const label = st.gpu.jeu ? 'Un jeu occupe la carte' : st.gpu.reasons.length ? 'Carte graphique prise' : st.gpu.unknown ? 'Occupation non mesurée' : 'Carte graphique libre';
  return `<button type="button" class="badge ${cls} img-gpu-badge" id="img-gpu-open" aria-expanded="${Boolean(st.gpuOpen)}" title="${escapeHtml(st.gpu.reasons.join(' ') || 'Voir ce qui occupe la carte')}">${escapeHtml(label + mem)} <span aria-hidden="true">${st.gpuOpen ? '▴' : '▾'}</span></button>`;
}

/**
 * Version 1.15.0 (idée 1) : ce qui occupe la carte, programme par programme, comparé à ce que demande le moteur choisi.
 * NEXUS ne ferme jamais rien lui-même : il dit seulement quoi fermer et combien ça libère.
 */
const FAMILY_LABEL = { windows: 'Windows', amd: 'AMD', nexus: 'calcul', 'nexus-lot': 'ce lot', ollama: 'IA locale', navigateur: 'navigateur', appli: 'appli', jeu: 'jeu ?', autre: '' };
function gpuPanelHtml(st, need) {
  if (!st.gpuOpen || !st.gpu) return '';
  const g = st.gpu;
  if (g.unknown && !g.totalBytes) return `<div class="img-gpu-panel" id="img-gpu-panel"><strong>${g.unifiedBytes ? goTxt(g.unifiedBytes) + " Go de mémoire unifiée" : "Mémoire vidéo non mesurée"}</strong><p>Le système et les applications partagent la mémoire du Mac. Vérifie la pression sur la mémoire dans Moniteur d’activité avant un calcul lourd.</p></div>`;
  const total = g.totalBytes || 16 * 1024 ** 3;
  const users = g.users || [];
  const free = g.libreBytes ?? null;
  const needBytes = need ? need.go * 1024 ** 3 : 0;
  const closable = users.filter((u) => ['appli', 'jeu', 'navigateur', 'ollama'].includes(u.famille));
  const gain = closable.reduce((a, u) => a + u.go, 0);
  let verdict = '';
  if (need && free !== null && !st.data?.job) {
    if (free >= needBytes) verdict = `<div class="img-gpu-verdict ok">✓ Assez de place pour ${escapeHtml(need.titre)} : il lui faut environ ${String(need.go).replace('.', ',')} Go, ${goTxt(free)} sont libres.</div>`;
    else verdict = `<div class="img-gpu-verdict warn">${escapeHtml(need.titre)} demande environ ${String(need.go).replace('.', ',')} Go, il n’en reste que ${goTxt(free)} : le calcul débordera dans la mémoire du PC et sera plus lent (parfois 2 à 3 fois).${gain >= 0.3 ? ` Fermer ce qui est marqué ci-dessous libérerait environ ${gain.toFixed(1).replace('.', ',')} Go.` : ''}</div>`;
  }
  const rows = users.length ? users.map((u) => `
      <div class="img-gpu-row" data-gpu-famille="${escapeHtml(u.famille)}">
        <span class="img-gpu-name" title="${escapeHtml(u.programme)}">${escapeHtml(u.nom)}${FAMILY_LABEL[u.famille] ? ` <span class="muted">· ${escapeHtml(FAMILY_LABEL[u.famille])}</span>` : ''}</span>
        <span class="img-gpu-bar"><span style="width:${Math.max(1.5, Math.min(100, (u.go * 1024 ** 3 / total) * 100)).toFixed(1)}%"></span></span>
        <span class="img-gpu-go">${String(u.go).replace('.', ',')} Go</span>
        ${u.conseil ? `<span class="img-gpu-tip">${escapeHtml(u.conseil)}</span>` : ''}
      </div>`).join('') : '<div class="muted" style="font-size:0.8rem">Aucun programme ne prend plus de 0,1 Go.</div>';
  const spill = g.sharedBytes > 1.5 * 1024 ** 3 ? `<div class="img-gpu-verdict warn">La carte déborde déjà de ${goTxt(g.sharedBytes)} Go dans la mémoire du PC : c’est ce qui rend un calcul lent.</div>` : '';
  return `
    <div class="img-gpu-panel" id="img-gpu-panel">
      <div class="flex-between" style="gap:0.5rem;flex-wrap:wrap"><strong style="font-size:0.88rem">Ce qui occupe la carte (${goTxt(total)} Go en tout)</strong><span class="muted" style="font-size:0.75rem">mesuré à ${escapeHtml(new Date(g.at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }))}</span></div>
      ${rows}
      ${free !== null ? `<div class="img-gpu-row"><span class="img-gpu-name"><strong>Libre</strong></span><span class="img-gpu-bar free"><span style="width:${Math.min(100, (free / total) * 100).toFixed(1)}%"></span></span><span class="img-gpu-go"><strong>${goTxt(free)} Go</strong></span></div>` : ''}
      ${verdict}${spill}
      <div class="muted" style="font-size:0.74rem">NEXUS ne ferme rien lui-même. Garde une marge pour le système et les applications.</div>
    </div>`;
}

function jobHtml(st) {
  const job = st.data?.job;
  const last = st.data?.last;
  if (job?.kind === 'entrainement') {
    const elapsed = (Date.now() - new Date(job.startedAt).getTime()) / 1000;
    const n = job.stepNow || 0;
    // Dès 10 pas faits, l'estimation vient de la vitesse réelle.
    const remaining = n >= 10 ? (elapsed / n) * (job.stepTotal - n) : Math.max(30, (job.estimateSec || 3600) - elapsed);
    const pct = job.stepTotal ? Math.min(99, Math.round((n / job.stepTotal) * 100)) : 0;
    return `
      <div class="card" style="padding:0.8rem;display:grid;gap:0.5rem;border-left:3px solid var(--amber)" id="img-train-job">
        <div class="flex-between">
          <strong>Entraînement en cours</strong>
          <button class="btn btn-danger btn-sm" type="button" id="img-stop"><span class="icon-slot" data-icon="stop"></span> Arrêter</button>
        </div>
        <div style="overflow-wrap:anywhere">${escapeHtml(job.prompt)}</div>
        <div class="img-progress"><span style="width:${pct}%"></span></div>
        <div class="muted" style="font-size:0.8rem" id="img-job-line">${n ? `pas ${n} sur ${job.stepTotal} · ` : ''}${escapeHtml(job.step)} · encore ${escapeHtml(approx(remaining))} environ${n >= 10 ? '' : ' (estimation)'}</div>
      </div>`;
  }
  if (last?.kind === 'entrainement') {
    if (last.error) return `<div class="cmd-preview" style="color:var(--danger);white-space:pre-wrap">L’entraînement s’est arrêté : ${escapeHtml(last.error)}</div>`;
    if (last.step === 'arrêté') return '<div class="cmd-preview" style="white-space:pre-wrap">Entraînement arrêté : aucune LoRA enregistrée.</div>';
    if (last.loraFaite) return `<div class="cmd-preview" style="white-space:pre-wrap">LoRA « ${escapeHtml(last.lora?.titre || last.loraFaite)} » prête : choisis « Z-Image réaliste », puis cette LoRA sous « Moteur » (force 1,5 conseillée). Son mot « ${escapeHtml(last.lora?.declencheur || '')} » est ajouté tout seul à ta description.</div>`;
  }
  if (job?.kind === 'retouche' && job.lotAgrandir) {
    const per = job.estimateSec || 60;
    const elapsed = (Date.now() - new Date(job.startedAt).getTime()) / 1000;
    const inOne = job.imageIndex > job.done ? 0.5 : 0;
    const remaining = Math.max(5, (job.total - job.done - inOne) * per + (job.imageIndex ? 0 : Math.max(5, 30 - elapsed)));
    const pct = Math.min(99, Math.round(((job.done + inOne) / job.total) * 100));
    return `
      <div class="card" style="padding:0.8rem;display:grid;gap:0.5rem;border-left:3px solid var(--amber)" id="img-retouche-job">
        <div class="flex-between">
          <strong>Agrandissement des préférées</strong>
          <button class="btn btn-danger btn-sm" type="button" id="img-stop"><span class="icon-slot" data-icon="stop"></span> Arrêter</button>
        </div>
        <div style="overflow-wrap:anywhere">${escapeHtml(job.prompt)}</div>
        <div class="img-progress"><span style="width:${pct}%"></span></div>
        <div class="muted" style="font-size:0.8rem" id="img-job-line">${job.imageIndex ? `image ${Math.min(job.total, job.done + 1)} sur ${job.total} · ` : ''}${escapeHtml(job.step)} · encore ${escapeHtml(approx(remaining))} environ · les originales ne sont pas touchées</div>
      </div>`;
  }
  if (job?.kind === 'retouche') {
    const elapsed = (Date.now() - new Date(job.startedAt).getTime()) / 1000;
    const remaining = Math.max(3, (job.estimateSec || 60) - elapsed);
    const pct = Math.min(95, Math.round((elapsed / (job.estimateSec || 60)) * 100));
    return `
      <div class="card" style="padding:0.8rem;display:grid;gap:0.5rem;border-left:3px solid var(--amber)" id="img-retouche-job">
        <div class="flex-between">
          <strong>Retouche en cours</strong>
          <button class="btn btn-danger btn-sm" type="button" id="img-stop"><span class="icon-slot" data-icon="stop"></span> Arrêter</button>
        </div>
        <div style="overflow-wrap:anywhere">${escapeHtml(job.prompt)}</div>
        <div class="img-progress"><span style="width:${pct}%"></span></div>
        <div class="muted" style="font-size:0.8rem" id="img-job-line">${job.stepTotal ? `étape ${job.stepNow || 0} sur ${job.stepTotal} · ` : ''}${escapeHtml(job.step)} · encore ${escapeHtml(approx(remaining))} environ · l’originale n’est pas touchée</div>
      </div>`;
  }
  if (job) {
    // 1.17.4 : dès la première image finie, le temps restant suit sa durée réelle (plus l'estimation).
    const perImage = (job.done > 0 && job.lastImageSec) || job.estimateSec || st.data.config.secondsPerImage || 10;
    const loading = !job.imageIndex; // le modèle se charge : aucune image commencée
    const inImage = job.stepTotal && job.imageIndex > job.done ? Math.min(1, (job.stepNow || 0) / job.stepTotal) : 0;
    const elapsed = (Date.now() - new Date(job.startedAt).getTime()) / 1000;
    const remaining = Math.max(3, (job.total - job.done - inImage) * perImage + (loading ? Math.max(5, (st.data.config.secondsToLoad || 40) - elapsed) : 0));
    const pct = Math.min(100, Math.round(((job.done + inImage) / job.total) * 100));
    const where = loading ? '' : `image ${Math.min(job.total, job.done + 1)} sur ${job.total}${job.imageIndex > job.done && job.stepTotal ? ` · étape ${job.stepNow || 0} sur ${job.stepTotal}` : ''} · `;
    return `
      <div class="card" style="padding:0.8rem;display:grid;gap:0.5rem;border-left:3px solid var(--amber)">
        <div class="flex-between">
          <strong>${job.comparaison ? `Comparaison · moteur ${job.comparaison.etape} sur 2 : ${escapeHtml((st.data.moteurs || []).find((m) => m.id === (job.comfy ? `recette:${job.moteur}` : 'zimage'))?.titre || job.modele || 'Z-Image')}` : 'En cours'}</strong>
          <button class="btn btn-danger btn-sm" type="button" id="img-stop"><span class="icon-slot" data-icon="stop"></span> Arrêter</button>
        </div>
        <div style="overflow-wrap:anywhere">« ${escapeHtml(job.prompt.length > 160 ? `${job.prompt.slice(0, 160)}…` : job.prompt)} »</div>
        <div class="img-progress"><span style="width:${pct}%"></span></div>
        <div class="muted" style="font-size:0.8rem" id="img-job-line">${where}${escapeHtml(job.step)} · encore ${escapeHtml(approx(remaining))} environ</div>
      </div>`;
  }
  if (last?.error && last.kind === 'retouche') return `<div class="cmd-preview" style="color:var(--danger);white-space:pre-wrap">La retouche s’est arrêtée : ${escapeHtml(last.error)}</div>`;
  if (last?.error) return `<div class="cmd-preview" style="color:var(--danger);white-space:pre-wrap">La dernière création s’est arrêtée${last.done ? ` après ${last.done} image${last.done > 1 ? 's' : ''}` : ''} : ${escapeHtml(last.error)}</div>`;
  if (last?.step === 'arrêté') return `<div class="cmd-preview" style="white-space:pre-wrap">Création arrêtée : ${last.done} image${last.done > 1 ? 's' : ''} sur ${last.total} gardée${last.done > 1 ? 's' : ''}.</div>`;
  return '';
}

/**
 * Visionneuse plein écran (version 1.14.0) : molette = zoom autour du pointeur, glisser = se déplacer, deux doigts = zoom
 * (téléphone), double-clic = taille réelle / ajuster, flèches = image précédente / suivante, Échap = fermer.
 */
export function openViewer(list, index, { onFavorite } = {}) {
  if (!list.length) return;
  let i = Math.max(0, Math.min(list.length - 1, index));
  let scale = 1; let x = 0; let y = 0; let fitScale = 1; let fitMode = true;
  const ov = document.createElement('div');
  ov.id = 'img-viewer';
  ov.setAttribute('role', 'dialog');
  ov.setAttribute('aria-label', 'Visionneuse d’image');
  ov.style.cssText = 'position:fixed;inset:0;z-index:10000;background:#04070c;overflow:hidden;touch-action:none;user-select:none';
  const btn = 'background:rgba(255,255,255,0.08);color:#e8eef7;border:1px solid rgba(255,255,255,0.16);border-radius:10px;padding:0.35rem 0.7rem;cursor:pointer;font:inherit;font-size:0.85rem';
  ov.innerHTML = `
    <img id="imgv-img" alt="" draggable="false" style="position:absolute;left:0;top:0;transform-origin:0 0;max-width:none;will-change:transform;cursor:grab;image-rendering:auto">
    <div id="imgv-wait" style="position:absolute;inset:0;display:grid;place-items:center;color:#9fb0c8;pointer-events:none">Chargement…</div>
    <div id="imgv-bar" style="position:absolute;left:0;right:0;top:0;display:flex;gap:0.4rem;align-items:center;flex-wrap:wrap;padding:0.55rem 0.8rem;background:linear-gradient(rgba(4,7,12,0.9),rgba(4,7,12,0))">
      <span id="imgv-info" style="color:#cfd8e6;font-size:0.85rem;margin-right:auto"></span>
      <button type="button" data-imgv="out" style="${btn}" title="Dézoomer (−)">−</button>
      <span id="imgv-zoom" style="color:#cfd8e6;font-size:0.85rem;min-width:3.5rem;text-align:center"></span>
      <button type="button" data-imgv="in" style="${btn}" title="Zoomer (+)">+</button>
      <button type="button" data-imgv="fit" style="${btn}" title="Toute l’image à l’écran (0)">Ajuster</button>
      <button type="button" data-imgv="real" style="${btn}" title="Taille réelle, 1 pixel pour 1 pixel (1)">100 %</button>
      ${onFavorite ? `<button type="button" data-imgv="fav" style="${btn}" title="Préférée (F) : pour l’agrandir plus tard avec d’autres" aria-pressed="false">☆ Préférée</button>` : ''}
      <button type="button" data-imgv="close" style="${btn}" title="Fermer (Échap)">Fermer</button>
    </div>
    <button type="button" data-imgv="prev" aria-label="Image précédente" style="${btn};position:absolute;left:0.6rem;top:50%;transform:translateY(-50%);font-size:1.4rem;padding:0.6rem 0.8rem">‹</button>
    <button type="button" data-imgv="next" aria-label="Image suivante" style="${btn};position:absolute;right:0.6rem;top:50%;transform:translateY(-50%);font-size:1.4rem;padding:0.6rem 0.8rem">›</button>
    <div id="imgv-hint" style="position:absolute;left:0;right:0;bottom:0.5rem;text-align:center;color:#7f8ea5;font-size:0.75rem;pointer-events:none">Molette ou deux doigts : zoom · glisser : se déplacer · double-clic : taille réelle · ← → : autres images${onFavorite ? ' · F : préférée' : ''} · Échap : fermer</div>`;
  document.body.appendChild(ov);
  const prevOverflow = document.documentElement.style.overflow;
  document.documentElement.style.overflow = 'hidden'; // pas de défilement de la page dessous
  const im = ov.querySelector('#imgv-img');
  const wait = ov.querySelector('#imgv-wait');
  const setWait = (on, msg = 'Chargement…') => { wait.textContent = msg; wait.style.display = on ? 'grid' : 'none'; };
  const nw = () => im.naturalWidth || list[i].largeur || 1;
  const nh = () => im.naturalHeight || list[i].hauteur || 1;
  const apply = () => {
    im.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    ov.querySelector('#imgv-zoom').textContent = `${Math.round(scale * 100)} %`;
    im.style.imageRendering = scale >= 2 ? 'pixelated' : 'auto';
  };
  const fit = () => {
    // Toute l'image visible ENTRE la barre du haut et l'aide du bas.
    const top = ov.querySelector('#imgv-bar').offsetHeight;
    const bottom = ov.querySelector('#imgv-hint').offsetHeight + 12;
    const availH = Math.max(50, ov.clientHeight - top - bottom);
    fitScale = Math.min(ov.clientWidth / nw(), availH / nh());
    scale = fitScale; fitMode = true;
    x = (ov.clientWidth - nw() * scale) / 2; y = top + (availH - nh() * scale) / 2;
    apply();
  };
  const zoomAt = (target, cx, cy) => {
    const s = Math.max(Math.min(fitScale, 1) * 0.5, Math.min(8, target));
    x = cx - (cx - x) * (s / scale); y = cy - (cy - y) * (s / scale);
    scale = s; fitMode = false;
    apply();
  };
  const center = () => [ov.clientWidth / 2, ov.clientHeight / 2];
  const show = () => {
    const it = list[i];
    setWait(true);
    im.style.visibility = 'hidden';
    im.src = imgSrc(it);
    ov.querySelector('#imgv-info').textContent = `${list.length > 1 ? `${i + 1} / ${list.length} · ` : ''}${it.largeur} × ${it.hauteur}${it.prompt ? ` · « ${it.prompt.length > 70 ? `${it.prompt.slice(0, 70)}…` : it.prompt} »` : ''}`;
    drawFav();
    ov.querySelector('[data-imgv="prev"]').hidden = list.length < 2;
    ov.querySelector('[data-imgv="next"]').hidden = list.length < 2;
  };
  function drawFav() {
    const f = ov.querySelector('[data-imgv="fav"]');
    if (!f) return;
    const on = Boolean(list[i].favori);
    f.textContent = on ? '★ Préférée' : '☆ Préférée';
    f.style.color = on ? '#fbbf24' : '#e8eef7';
    f.setAttribute('aria-pressed', String(on));
  }
  const fav = async () => {
    if (!onFavorite) return;
    const it = list[i];
    const v = await onFavorite(it.id, !it.favori);
    if (typeof v === 'boolean') it.favori = v;
    drawFav();
  };
  im.addEventListener('load', () => { setWait(false); im.style.visibility = 'visible'; fit(); });
  im.addEventListener('error', () => setWait(true, 'Image introuvable.'));
  const go = (delta) => { if (list.length > 1) { i = (i + delta + list.length) % list.length; show(); } };
  const close = () => {
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
    document.documentElement.style.overflow = prevOverflow;
    ov.remove();
  };
  const onKey = (e) => {
    const k = e.key;
    const handled = { Escape: close, ArrowLeft: () => go(-1), ArrowRight: () => go(1), '+': () => zoomAt(scale * 1.25, ...center()), '=': () => zoomAt(scale * 1.25, ...center()), '-': () => zoomAt(scale / 1.25, ...center()), f: fav, F: fav, 0: fit, 1: () => zoomAt(1, ...center()) }[k];
    if (!handled) return;
    e.preventDefault();
    e.stopPropagation();
    handled();
  };
  const onResize = () => { if (fitMode) fit(); };
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', onResize);
  ov.addEventListener('click', (e) => {
    const b = e.target.closest('[data-imgv]');
    if (!b) return;
    ({ out: () => zoomAt(scale / 1.25, ...center()), in: () => zoomAt(scale * 1.25, ...center()), fit, real: () => zoomAt(1, ...center()), close, prev: () => go(-1), next: () => go(1), fav })[b.dataset.imgv]();
  });
  ov.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(scale * Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY); }, { passive: false });
  im.addEventListener('dblclick', (e) => { if (Math.abs(scale - 1) < 0.01) fit(); else zoomAt(1, e.clientX, e.clientY); });
  // Glisser (un pointeur) et pincer (deux pointeurs).
  const pts = new Map();
  let last = null;
  im.addEventListener('pointerdown', (e) => { im.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); im.style.cursor = 'grabbing'; last = null; });
  im.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    const prev = pts.get(e.pointerId);
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 1) { x += e.clientX - prev[0]; y += e.clientY - prev[1]; fitMode = false; apply(); return; }
    const [p1, p2] = [...pts.values()];
    const dist = Math.hypot(p1[0] - p2[0], p1[1] - p2[1]);
    if (last) zoomAt(scale * (dist / last), (p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2);
    last = dist;
  });
  const up = (e) => { pts.delete(e.pointerId); last = null; if (!pts.size) im.style.cursor = 'grab'; };
  im.addEventListener('pointerup', up);
  im.addEventListener('pointercancel', up);
  show();
  return close;
}

/** Adresse du fichier d'une image, avec son repère de version (1.13.2). */
function imgSrc(img) {
  return `/api/images/${encodeURIComponent(img.id)}/fichier${img.version ? `?v=${encodeURIComponent(img.version)}` : ''}`;
}

/**
 * Version 1.16.0 : pinceau pour peindre la zone à retoucher, par-dessus l'image (souris, stylet ou doigt).
 * Le masque est gardé à 1024 px de côté au plus (assez pour une zone ; le pont l'agrandit à la taille de l'image).
 */
function setupPainter(card, img) {
  const canvas = card.querySelector('#imgm-paint-canvas');
  if (!canvas) return { fit() {}, hasPaint: () => false, maskDataUrl: () => '' };
  const f = Math.min(1, 1024 / Math.max(img.largeur, img.hauteur));
  canvas.width = Math.max(1, Math.round(img.largeur * f));
  canvas.height = Math.max(1, Math.round(img.hauteur * f));
  const ctx = canvas.getContext('2d');
  const history = [];
  let erase = false;
  let drawing = null;
  let painted = false;
  const sizeInput = card.querySelector('#imgm-paint-size');
  const pos = (e) => {
    const r = canvas.getBoundingClientRect();
    return [(e.clientX - r.left) * (canvas.width / r.width), (e.clientY - r.top) * (canvas.height / r.height)];
  };
  const brush = () => Number(sizeInput.value) * (canvas.width / Math.max(1, canvas.getBoundingClientRect().width));
  const line = (a, b) => {
    ctx.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
    ctx.strokeStyle = '#ff3b6b';
    ctx.fillStyle = '#ff3b6b';
    ctx.lineWidth = brush();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.stroke();
  };
  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    history.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
    if (history.length > 20) history.shift();
    drawing = pos(e);
    line(drawing, [drawing[0] + 0.01, drawing[1]]);
    if (!erase) painted = true;
  });
  // 1.17.3 (audit E1.4) : cercle qui montre la taille du pinceau avant de peindre ; loupe ×2.
  const cursor = card.querySelector('#imgm-paint-cursor');
  const showCursor = (e) => {
    if (!cursor || e.pointerType === 'touch') return;
    const r = canvas.getBoundingClientRect();
    const size = Number(sizeInput.value);
    cursor.hidden = false;
    cursor.style.width = cursor.style.height = `${size}px`;
    cursor.style.left = `${e.clientX - r.left}px`;
    cursor.style.top = `${e.clientY - r.top}px`;
    cursor.classList.toggle('erase', erase);
  };
  canvas.addEventListener('pointerleave', () => { if (cursor) cursor.hidden = true; });
  const zoomBtn = card.querySelector('#imgm-paint-zoom');
  zoomBtn?.addEventListener('click', () => {
    const on = !card.querySelector('#imgm-paint').classList.contains('zoom');
    card.querySelector('#imgm-paint').classList.toggle('zoom', on);
    zoomBtn.setAttribute('aria-pressed', String(on));
    zoomBtn.classList.toggle('on', on);
  });
  canvas.addEventListener('pointermove', (e) => {
    showCursor(e);
    if (!drawing) return;
    const p = pos(e);
    line(drawing, p);
    drawing = p;
  });
  const end = () => { drawing = null; };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  const eraseBtn = card.querySelector('#imgm-paint-erase');
  eraseBtn.addEventListener('click', () => { erase = !erase; eraseBtn.setAttribute('aria-pressed', String(erase)); eraseBtn.classList.toggle('on', erase); });
  card.querySelector('#imgm-paint-undo').addEventListener('click', () => { const h = history.pop(); if (h) ctx.putImageData(h, 0, 0); });
  card.querySelector('#imgm-paint-clear').addEventListener('click', () => { history.push(ctx.getImageData(0, 0, canvas.width, canvas.height)); ctx.clearRect(0, 0, canvas.width, canvas.height); painted = false; });
  const hasPaint = () => {
    if (!painted) return false;
    const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return true;
    return false;
  };
  const maskDataUrl = () => {
    const out = document.createElement('canvas');
    out.width = canvas.width;
    out.height = canvas.height;
    const o = out.getContext('2d');
    const src = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const m = o.createImageData(canvas.width, canvas.height);
    for (let i = 0; i < src.length; i += 4) {
      const v = src[i + 3] > 40 ? 255 : 0;
      m.data[i] = v; m.data[i + 1] = v; m.data[i + 2] = v; m.data[i + 3] = 255;
    }
    o.putImageData(m, 0, 0);
    return out.toDataURL('image/png');
  };
  return { fit() {}, hasPaint, maskDataUrl };
}

/** « agrandie ×2 », « affinée », « modifiée » (version 1.12.0). */
function retoucheShort(r) {
  if (r.mode === 'agrandir') return `agrandie ×${r.facteur || 2}`;
  if (r.mode === 'affiner') return 'agrandie et affinée';
  if (r.mode === 'detourer') return { blanc: 'détourée (fond blanc)', noir: 'détourée (fond noir)', flou: 'détourée (fond flou)' }[r.reglages?.fond] || 'détourée';
  if (r.mode === 'zone') return r.reglages?.inverse ? 'refaite autour d’une zone' : 'zone retouchée';
  if (r.mode === 'cadre') return 'cadre agrandi';
  if (r.mode === 'detailler') return r.reglages?.force === 'refaire' ? 'redessinée' : 'détails repassés';
  if (r.mode === 'composer') return `même composition (${r.reglages?.controle || 'contours'})`;
  return 'modifiée';
}

/** Version 1.15.0 : barre des préférées (étoiles) au-dessus de la galerie. */
function favBarHtml(st) {
  const favs = st.data?.favoris || [];
  if (!favs.length) return st.onlyFav ? '<div class="img-favbar"><span class="muted">Aucune préférée.</span><button class="btn btn-ghost btn-sm" type="button" id="img-fav-all">Tout afficher</button></div>' : '';
  return `<div class="img-favbar" id="img-favbar">
    <span><span class="img-favbar-star" aria-hidden="true">★</span> <strong>${favs.length}</strong> préférée${favs.length > 1 ? 's' : ''}</span>
    <button class="btn btn-ghost btn-sm" type="button" id="img-fav-filter" aria-pressed="${Boolean(st.onlyFav)}">${st.onlyFav ? 'Tout afficher' : 'Voir seulement les préférées'}</button>
    <button class="btn btn-primary btn-sm" type="button" id="img-fav-upscale" ${st.data?.job ? 'disabled title="Attends la fin du travail en cours"' : ''}>Agrandir les préférées…</button>
    <button class="btn btn-ghost btn-sm" type="button" id="img-fav-clear" title="Retire l’étoile de toutes les images (les images restent)">Retirer les étoiles</button>
  </div>`;
}

/**
 * Version 1.18.0 : section « Images masquées » : une tuile neutre par image (ni aperçu, ni description), pour pouvoir
 * présenter NEXUS sans montrer ces images. Un clic ouvre l'image, encore voilée, pour l'afficher ou la remettre.
 */
function hiddenGalleryHtml(data) {
  if (!data.images.length) return `<div class="empty-state">${data.recherche ? 'Aucune image masquée ne correspond à cette recherche.' : 'Aucune image masquée. Pour en masquer une : ouvre-la, puis « Masquer l’aperçu ».'}</div>`;
  return `<div class="muted" style="font-size:0.8rem" id="img-hidden-intro">Ces images n’apparaissent nulle part ailleurs dans NEXUS (galerie, préférées, recherche). Ouvre-en une pour la voir ou la remettre dans la galerie.</div>
    <div class="img-grid" id="img-hidden-grid">${data.images.map((img) => `
      <div class="img-thumb-wrap">
        <button class="img-thumb" type="button" data-img-open="${escapeHtml(img.id)}" title="Aperçu masqué : clique pour l’ouvrir">
          <span class="img-masked-box" style="aspect-ratio:${img.largeur}/${img.hauteur}"><span class="icon-slot" data-icon="eyeoff"></span><span>Aperçu masqué</span></span>
          <span class="img-thumb-foot">${escapeHtml(new Date(img.creeLe).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }))} · ${img.largeur} × ${img.hauteur}</span>
        </button>
      </div>`).join('')}
    </div>` + (data.total > data.images.length ? `<div class="muted" style="font-size:0.78rem">${data.images.length} images affichées sur ${data.total}. <button class="btn btn-ghost btn-sm" type="button" id="img-more">Afficher les plus anciennes</button></div>` : '');
}

/** Choix du menu « Montrer seulement » ; « Images masquées » seulement s'il y en a (ou si on y est). */
function filterOptionsHtml(st) {
  const n = st.data?.masquees || 0;
  const opts = [['', 'Toutes les images'], ['creees', 'Créées'], ['retouchees', 'Retouchées'], ['importees', 'Importées'], ['lora', 'Avec une LoRA'], ['partagees', 'Partagées avec mes IA'], ['privees', 'Privées']];
  if (n || st.filtre === 'masquees') opts.push(['masquees', `Images masquées (${n})`]);
  return opts.map(([v, l]) => `<option value="${v}" ${(st.filtre || '') === v ? 'selected' : ''}>${l}</option>`).join('');
}

/** Texte à côté du filtre : « 12 sur 80 », ou le nombre d'images masquées. */
function searchCountText(st, data) {
  if (!data || !(st.q || st.filtre)) return '';
  if (st.filtre === 'masquees') return `${data.total} masquée${data.total > 1 ? 's' : ''}`;
  return `${data.total} sur ${data.totalGalerie}`;
}

function galleryHtml(st) {
  const data0 = st.data;
  if (!data0) return '<div class="empty-state">Chargement…</div>';
  if (st.filtre === 'masquees') return hiddenGalleryHtml(data0);
  const data = st.onlyFav ? { ...data0, images: data0.favoris || [], total: (data0.favoris || []).length } : data0;
  if (st.onlyFav && !data.images.length) return favBarHtml(st);
  if (!data.images.length && (st.q || st.filtre)) return favBarHtml(st) + '<div class="empty-state">Aucune image ne correspond à cette recherche.</div>';
  if (!data.images.length) return '<div class="empty-state">Aucune image pour l’instant. Décris-en une à gauche, puis « Créer ».</div>';
  // Regroupées par description (les images qui se suivent avec la même description), la plus récente en tête.
  const groups = [];
  for (const img of data.images) {
    const last = groups[groups.length - 1];
    if (last && last.prompt === img.prompt && last.partagee === img.partagee) last.items.push(img);
    else groups.push({ prompt: img.prompt, at: img.creeLe, partagee: img.partagee, items: [img] });
  }
  return favBarHtml(st) + groups.map((g) => `
    <div class="img-group">
      <div class="img-group-title"><span class="muted">${escapeHtml(new Date(g.at).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }))}</span> · « ${escapeHtml(g.prompt.length > 110 ? `${g.prompt.slice(0, 110)}…` : g.prompt)} »${[...new Set(g.items.map((x) => x.comparaison).filter(Boolean))].map((c) => ` <button class="img-linkbtn" type="button" data-img-cmp="${escapeHtml(c)}">Comparer côte à côte</button>`).join('')}${g.partagee ? ' <span class="badge" data-img-shared style="color:var(--violet)">partagée avec tes IA</span>' : ''}</div>
      <div class="img-grid">
        ${g.items.map((img) => `
          <div class="img-thumb-wrap">
            <button class="img-thumb ${img.transparent ? 'img-alpha' : ''}" type="button" data-img-open="${escapeHtml(img.id)}" title="Voir en grand${img.graine === null ? '' : ` · graine ${img.graine}`}">
              <img src="${imgSrc(img)}" alt="${escapeHtml(g.prompt.slice(0, 120))}" loading="lazy" style="aspect-ratio:${img.largeur}/${img.hauteur}">
              <span class="img-thumb-foot">${img.largeur} × ${img.hauteur}${img.retouche ? ` · <span data-img-retouche>${escapeHtml(retoucheShort(img.retouche))}</span>` : img.graine === null ? '' : ` · graine ${img.graine}`}${img.comparaison && img.modele ? ` · ${escapeHtml(img.modele.split(' (')[0])}` : ''}</span>
            </button>
            <button class="img-star ${img.favori ? 'on' : ''}" type="button" data-img-star="${escapeHtml(img.id)}" aria-pressed="${img.favori}" title="${img.favori ? 'Retirer des préférées' : 'Ajouter aux préférées (pour l’agrandir plus tard avec d’autres)'}" aria-label="${img.favori ? 'Retirer des préférées' : 'Ajouter aux préférées'}">${img.favori ? '★' : '☆'}</button>
          </div>`).join('')}
      </div>
    </div>`).join('') + (data.total > data.images.length ? `<div class="muted" style="font-size:0.78rem">${data.images.length} images affichées sur ${data.total}. <button class="btn btn-ghost btn-sm" type="button" id="img-more">Afficher les plus anciennes</button></div>` : '');
}

/** « Lancer Ollama » (version 1.8.0, fiche E1) : seulement sur ce PC ; « Arrêter » seulement l'Ollama lancé par NEXUS. */
function ollamaLineHtml(ai, st) {
  if (!ai || /\.ts\.net$/i.test(location.hostname)) return '';
  if (!ai.available && ai.canLaunch) {
    return `<div class="flex-gap" style="flex-wrap:wrap" id="img-ollama-line"><span class="muted" style="font-size:0.78rem">Ollama n’est pas lancé : NEXUS peut le démarrer pour toi (sans fenêtre). Le modèle choisi n’est chargé qu’au moment de réécrire.</span><button class="btn btn-ghost btn-sm" type="button" id="img-ollama-start" ${st.ollamaBusy ? 'disabled' : ''}>${st.ollamaBusy ? 'Démarrage d’Ollama…' : 'Lancer Ollama'}</button></div>`;
  }
  if (ai.available && ai.launchedByNexus) {
    return `<div class="flex-gap" style="flex-wrap:wrap" id="img-ollama-line"><span class="muted" style="font-size:0.78rem">Ollama a été lancé par NEXUS.</span><button class="btn btn-ghost btn-sm" type="button" id="img-ollama-stop" ${st.ollamaBusy ? 'disabled' : ''}>Arrêter Ollama</button></div>`;
  }
  return '';
}

function improveHtml(ctx, st) {
  const imp = st.improve;
  if (!imp) return '';
  const local = ctx.state.nodes.find((n) => n.id === 'local');
  const agentOpt = (agent, label) => {
    const available = nodeHasAgent(local,agent);
    return `<option value="${agent}" ${imp.agent === agent ? 'selected' : ''} ${available ? '' : 'disabled'}>${label}${available ? '' : ' · indisponible'}</option>`;
  };
  // IA locale (Ollama, ce PC) : null tant que la liste des modèles n'est pas arrivée.
  const ai = st.localAi;
  const isLocal = imp.agent === 'local';
  const locked = imp.busy || st.ollamaBusy;
  const usable = isLocal ? ai?.available && ai.rewriteModel : nodeHasAgent(local,imp.agent);
  const localOpt = `<option value="local" ${isLocal ? 'selected' : ''}>IA locale · Ce PC</option>`;
  const provider = imp.agent === 'claude' ? 'Claude' : 'Gemini';
  const availability = !ai ? 'Vérification d’Ollama…' : !ai.available ? 'IA locale indisponible' :
    !ai.rewriteModel ? 'Aucun modèle de texte disponible' : 'Modèle · ' + ai.rewriteModel;
  const second = isLocal
    ? `<span class="muted" id="img-improve-model" role="status">${escapeHtml(availability)}</span>
       <button class="btn btn-ghost btn-sm" type="button" id="img-local-check" ${locked || !ai ? 'disabled' : ''}>Revérifier</button>`
    : `<select id="img-improve-effort" aria-label="Effort" style="width:auto" ${locked ? 'disabled' : ''}>${EFFORT_ORDER.map((e) => `<option value="${e}" ${imp.effort === e ? 'selected' : ''}>${escapeHtml(EFFORT_LABELS[e] || e)}</option>`).join('')}</select>`;
  const where = isLocal
    ? 'Ollama reformule le texte sur ce PC, sans historique. Si le service est indisponible, tu peux le relancer ou choisir toi-même un service en ligne.'
    : `Avec ${provider} (${imp.agent === 'claude' ? 'Anthropic' : 'Google'}), la description quitte ce PC et apparaît dans l’historique. Seul le texte est transmis. Pour le garder sur ce PC, choisis « IA locale ».`;
  const action = isLocal ? 'Reformuler sur ce PC' : 'Envoyer la description à ' + provider;
  return `
    <div class="card" id="img-improve-panel" style="padding:0.75rem;display:grid;gap:0.5rem;border-left:3px solid var(--violet)">
      <span class="muted" style="font-size:0.78rem" id="img-improve-where">Le générateur comprend mieux l’anglais détaillé. ${where} Tu choisis ensuite de garder ou non la proposition.</span>
      <div class="flex-gap" style="flex-wrap:wrap">
        <select id="img-improve-agent" aria-label="IA de reformulation" aria-describedby="img-improve-where" style="width:auto" ${locked ? 'disabled' : ''}>${agentOpt('agy', 'Gemini (Antigravity)')}${agentOpt('claude', 'Claude Code')}${localOpt}</select>
        ${second}
        <button class="btn btn-ghost btn-sm" type="button" id="img-improve-go" ${locked || !usable ? 'disabled' : ''}>${imp.busy ? 'Reformulation en cours…' : action}</button>
        <button class="btn btn-ghost btn-sm" type="button" id="img-improve-close" ${imp.busy ? 'disabled' : ''}>Fermer</button>
      </div>
      ${ollamaLineHtml(ai, st)}
      ${imp.result ? `
        <div class="cmd-preview" id="img-improve-result" style="white-space:pre-wrap;max-height:200px;overflow-y:auto">${escapeHtml(imp.result)}</div>
        <div><button class="btn btn-primary btn-sm" type="button" id="img-improve-use">Utiliser cette consigne</button></div>` : ''}
    </div>`;
}

export function renderImages(container, ctx) {
  const { ui, notify } = ctx;
  const st = draftOf(ui);
  const d = st.draft;
  const data = st.data;
  const ready = data?.config.ready;
  const running = Boolean(data?.job);
  const formats = data?.formats || FALLBACK_FORMATS;
  const limits = data?.limits || { prompts: 20, perPrompt: 4, images: 40, promptChars: 2000, stepsMin: 1, stepsMax: 25, dimMin: 256, dimMax: 1536 };
  if (d.format !== 'libre' && !formats[d.format]) d.format = 'carre';
  const engines = data?.moteurs || [];
  if (!d.moteur || (engines.length && !engines.some((m) => m.id === d.moteur))) d.moteur = engines[0]?.id || 'zimage';
  const engine = selectedEngine(st);
  // Version 1.17.0 : une LoRA ne marche qu'avec les moteurs de sa famille (Krea 2 ou Z-Image).
  const fam = engine?.famille || '';
  const fits = (l) => !fam || !l.famille || l.famille === fam;
  const loras = (data?.loras || []).filter((l) => !l.style && fits(l));
  const styles = (data?.loras || []).filter((l) => l.style && fits(l));
  if (d.lora && !loras.some((l) => l.fichier === d.lora)) d.lora = '';
  if (d.style && !styles.some((l) => l.fichier === d.style)) d.style = '';
  const comfy = isComfyEngine(st);
  const dimMax = comfy ? (data?.comfyLimits?.dimMax || 2048) : limits.dimMax;
  // Version 1.13.0 (accord de l'utilisateur) : quand la recette fait détailler la description par Qwen3-VL au moment du
  // dessin, « Améliorer ma description » ferait une deuxième réécriture : le bouton laisse place à une explication.
  const qwenRewrites = Boolean(comfy && engine?.reecriture && d.reecrire !== false);
  if (qwenRewrites) st.improve = null;
  const rerender = () => renderImages(container, ctx);
  // Version 1.10.3 : en arrivant sur la page, la galerie est TOUJOURS relue (elle a pu changer : images renommées,
  // déplacées, créées ailleurs). Avant, elle n'était lue qu'une fois par session : « Image introuvable » à la corbeille.
  const entering = !container.querySelector('#img-page');
  stopPolling();

  container.innerHTML = `
    <section class="split-main" id="img-page">
      <div class="card" style="display:grid;gap:0.85rem">
        <div class="card-header" style="margin-bottom:0">
          <h2 class="card-title"><span class="icon-slot" data-icon="camera"></span> Nouvelle image</h2>
          <span class="flex-gap"><span id="img-gpu">${gpuHtml(st)}</span><button class="btn btn-ghost btn-sm" type="button" id="img-gpu-refresh" title="Revérifier la carte graphique"><span class="icon-slot" data-icon="refresh"></span></button></span>
        </div>
        <div id="img-gpu-panel-slot">${gpuPanelHtml(st, needOf(st))}</div>
        <p class="muted" style="margin:0;font-size:0.8rem">La création d’images utilise ta carte graphique, sur ce PC. Tes créations restent privées. Pour reformuler le texte, tu peux choisir une IA locale ou en ligne.</p>
        ${data && !ready ? `<div class="cmd-preview" style="color:var(--amber);white-space:pre-wrap">${escapeHtml(data.config.reason)}</div>` : ''}

        <div class="field">
          <label for="img-prompt">Décris l’image <span class="muted" style="font-weight:400" id="img-prompt-count"></span></label>
          <textarea id="img-prompt" style="min-height:120px" placeholder="Ex. Un village de montagne au petit matin, vers 1750, toits de bois, brume dans la vallée, lumière dorée, photographie réaliste.">${escapeHtml(d.prompt)}</textarea>
          <span class="muted" style="font-size:0.74rem">${qwenRewrites ? 'Écris simplement ce que tu veux voir, en français si tu veux.' : 'L’anglais détaillé donne les meilleurs résultats.'} Plusieurs images différentes d’un coup : sépare les descriptions par <code>||</code>, le modèle n’est chargé qu’une fois. ⌘Entrée pour lancer.</span>
          <div class="flex-gap" style="flex-wrap:wrap">
            ${qwenRewrites ? `<span class="muted" style="font-size:0.78rem" id="img-improve-qwen"><span class="icon-slot" data-icon="sparkles"></span> Avec ${escapeHtml(engine.titre)}, Qwen3-VL détaille et traduit ta description au moment du dessin (case « Laisser Qwen3-VL… » plus bas) : pas besoin de « Améliorer ma description ».</span>` : '<button class="btn btn-ghost btn-sm" type="button" id="img-improve"><span class="icon-slot" data-icon="sparkles"></span> Améliorer ma description</button>'}
            ${st.previousPrompt ? '<button class="btn btn-ghost btn-sm" type="button" id="img-improve-undo">Revenir à ma description</button>' : ''}
          </div>
        </div>
        ${improveHtml(ctx, st)}

        ${engines.length > 1 || (engines.length && engines[0].id !== 'zimage') ? `
        <div class="field">
          <label>Moteur</label>
          <div class="choice-row" role="radiogroup" aria-label="Moteur">
            ${engineButtons(engines).map((m) => `
              <button class="choice ${engineBase(engines, d.moteur) === m.id ? 'selected' : ''}" type="button" role="radio" aria-checked="${engineBase(engines, d.moteur) === m.id}" data-img-moteur="${escapeHtml(m.id)}" title="${escapeHtml(m.description || '')}">
                <strong>${escapeHtml(m.titre)}</strong><span>≈ ${escapeHtml(approx(m.estimationSec))} par image</span>
              </button>`).join('')}
          </div>
          <span class="muted" style="font-size:0.74rem" id="img-moteur-hint">${escapeHtml(engine?.description || '')}${comfy ? ' Fait par ComfyUI sur ce PC (démarré tout seul au besoin) ; la première image attend le chargement des modèles.' : ''}</span>
          ${fourKRowHtml(d, engines)}
          ${comfy && engine.styleImage ? styleImageRowHtml(d, st) : ''}
          ${comfy && engine.lora && !engine.styleImage && engine.famille !== 'zimage' ? styleRowHtml(d, styles, engines.find((m) => m.styleImage)) : ''}
          ${comfy && engine.lora && loras.length ? loraRowHtml(d, loras) : ''}
          ${compareHtml(d, engines, engine)}
          ${!comfy ? warmRowHtml(st) : ''}
          ${comfy && engine.reecriture ? `<label class="flex-gap" style="cursor:pointer;font-weight:400;font-size:0.85rem;flex-wrap:nowrap"><input type="checkbox" id="img-reecrire" ${d.reecrire !== false ? 'checked' : ''} style="width:auto;flex:none"> <span style="flex:1;min-width:0">Laisser Qwen3-VL détailler la description avant le dessin (conseillé ; traduit aussi le français)</span></label>` : ''}
        </div>` : ''}

        <div class="field">
          <label>Format</label>
          <div class="choice-row" role="radiogroup" aria-label="Format">
            ${Object.entries(formats).map(([key, f]) => `
              <button class="choice ${d.format === key ? 'selected' : ''}" type="button" role="radio" aria-checked="${d.format === key}" data-img-format="${key}">
                <strong>${escapeHtml(f.label)}</strong><span>${comfy ? `≈ ${key === 'rapide' ? 1 : String(engine.mpx).replace('.', ',')} Mpx` : `${f.largeur} × ${f.hauteur}`}</span>
              </button>`).join('')}
              <button class="choice ${d.format === 'libre' ? 'selected' : ''}" type="button" role="radio" aria-checked="${d.format === 'libre'}" data-img-format="libre">
                <strong>Sur mesure</strong><span>${d.format === 'libre' ? `${d.largeur} × ${d.hauteur}` : 'au choix'}</span>
              </button>
          </div>
          ${d.format === 'libre' ? `
          <div class="form-row" style="margin-top:0.5rem">
            <div class="field"><label for="img-width">Largeur</label><input type="number" id="img-width" min="${limits.dimMin}" max="${dimMax}" step="16" value="${escapeHtml(String(d.largeur))}"></div>
            <div class="field"><label for="img-height">Hauteur</label><input type="number" id="img-height" min="${limits.dimMin}" max="${dimMax}" step="16" value="${escapeHtml(String(d.hauteur))}"></div>
          </div>
          <span class="muted" style="font-size:0.74rem">De ${limits.dimMin} à ${dimMax}, ramené au multiple de 16 le plus proche. Plus c’est grand, plus c’est long et gourmand en mémoire.</span>` : ''}
        </div>

        <div class="field">
          <label>Combien d’images par description ?</label>
          <div class="choice-row" role="radiogroup" aria-label="Images par description">
            ${COUNTS.map((n) => `
              <button class="choice ${Number(d.nombre) === n ? 'selected' : ''}" type="button" role="radio" aria-checked="${Number(d.nombre) === n}" data-img-count="${n}">
                <strong>${n}</strong><span>≈ ${escapeHtml(approx(jobSeconds(st, n * Math.max(1, splitPrompts(d.prompt).length))))}</span>
              </button>`).join('')}
          </div>
          <span class="muted" style="font-size:0.74rem">Le modèle se charge une fois (environ 40 s), puis chaque image prend environ ${escapeHtml(approx(secondsPerImageOf(st)))}. Chaque image a sa propre graine.</span>
        </div>

        <details ${d.graine !== '' || Number(d.etapes) !== 9 ? 'open' : ''}>
          <summary class="muted" style="cursor:pointer;font-size:0.82rem">Réglages avancés</summary>
          <div class="form-row" style="margin-top:0.6rem">
            <div class="field">
              <label for="img-seed">Graine (même graine + même description = même image)</label>
              <input type="number" id="img-seed" min="0" max="2147483000" step="1" value="${escapeHtml(String(d.graine))}" placeholder="Au hasard">
            </div>
            ${comfy ? `<div class="field"><label>Nombre d’étapes</label><span class="muted" style="font-size:0.82rem">${engine.etapes}, fixé par la recette</span></div>` : `
            <div class="field">
              <label for="img-steps">Nombre d’étapes (9 = conseillé pour ce modèle)</label>
              <input type="number" id="img-steps" min="${limits.stepsMin}" max="${limits.stepsMax}" step="1" value="${escapeHtml(String(d.etapes))}">
            </div>`}
          </div>
        </details>

        ${st.busyReasons ? `
          <div class="cmd-preview" id="img-busy" style="color:var(--amber);white-space:pre-wrap">La carte graphique semble prise :\n${st.busyReasons.map((r) => `• ${escapeHtml(r)}`).join('\n')}\nLancer quand même peut tout ralentir, ou faire échouer l’image ou l’autre travail.</div>` : ''}
        <div class="field" style="margin:0">
          <label class="flex-gap" style="cursor:pointer;font-weight:400"><input type="checkbox" id="img-private" ${d.prive !== false ? 'checked' : ''} style="width:auto"> <strong>Création privée</strong></label>
          <span class="muted" style="font-size:0.74rem" id="img-private-hint">${d.prive !== false ? 'NEXUS ne montre ces images et leur description ni à Claude ni à Gemini.' : 'Ces images iront dans le dossier partagé : Claude et Gemini pourront les lire, description comprise.'}</span>
        </div>
        <div class="flex-gap" style="flex-wrap:wrap">
          <button class="btn btn-primary" type="button" id="img-create" ${!ready || running || st.improve?.busy ? 'disabled' : ''} ${st.improve?.busy ? 'title="Attends la fin de la réécriture de la description"' : ''}><span class="icon-slot" data-icon="play"></span> <span id="img-create-label"></span></button>
          ${st.busyReasons ? `<button class="btn btn-amber" type="button" id="img-create-force" ${running ? 'disabled' : ''}>Lancer quand même</button>` : ''}
        </div>
        <div id="img-job">${jobHtml(st)}</div>
      </div>

      <div class="card" style="display:grid;gap:0.85rem">
        <div class="card-header" style="margin-bottom:0">
          <h2 class="card-title"><span class="icon-slot" data-icon="layout"></span> Galerie <span class="muted" style="font-weight:400;font-size:0.85rem" id="img-total">${data ? `(${data.totalGalerie ?? data.total})` : ''}</span></h2>
          <span class="flex-gap">
            <button class="btn btn-ghost btn-sm" type="button" id="img-import" title="Ajoute une de tes images (photo, dessin…) à ta galerie privée : pour la modifier, l’agrandir ou t’en servir de référence. Tu peux aussi la glisser sur la galerie."><span class="icon-slot" data-icon="upload"></span> Importer</button>
            <button class="btn btn-ghost btn-sm" type="button" id="img-train" ${data?.entrainement?.modelePresent ? '' : 'hidden'} title="Apprendre à Z-Image une personne, un objet ou un style à partir d’images de ta galerie"><span class="icon-slot" data-icon="sparkles"></span> Entraîner une LoRA</button>
            <input type="file" id="img-import-file" accept="image/png,image/jpeg,image/webp,image/bmp,image/gif" multiple hidden>
            <button class="btn btn-ghost btn-sm" type="button" id="img-folder" title="Ouvre le dossier des images dans le Finder"><span class="icon-slot" data-icon="folder"></span> Ouvrir le dossier</button>
          </span>
        </div>
        ${data ? `<div class="muted mono" style="font-size:0.72rem;overflow-wrap:anywhere" id="img-dirs" title="Dossiers des images sur ce PC">Privé : ${escapeHtml(data.config.outDir)}${data.config.sharedDir ? `<br>Partagé avec tes IA : ${escapeHtml(data.config.sharedDir)}` : ''}</div>` : ''}
        <div class="img-search" id="img-search-row">
          <input type="search" id="img-search" placeholder="Chercher dans les descriptions…" value="${escapeHtml(st.q || '')}" aria-label="Chercher une image par sa description" style="flex:1;min-width:160px">
          <select id="img-filter" aria-label="Montrer seulement" style="width:auto">
            ${filterOptionsHtml(st)}
          </select>
          <span class="muted" style="font-size:0.78rem" id="img-search-count">${searchCountText(st, data)}</span>
        </div>
        <div id="img-gallery" style="display:grid;gap:1rem">${galleryHtml(st)}</div>
      </div>
    </section>`;
  hydrateIcons(container);

  const q = (sel) => container.querySelector(sel);
  const prompt = q('#img-prompt');
  const showCounts = () => {
    const parts = splitPrompts(prompt.value);
    const longest = parts.reduce((m, s) => Math.max(m, s.length), 0);
    const tooMany = parts.length > limits.prompts;
    q('#img-prompt-count').textContent = parts.length > 1 ? `${parts.length} descriptions${tooMany ? ` (${limits.prompts} au plus)` : ''}` : longest ? `${longest} / ${limits.promptChars} caractères` : '';
    q('#img-prompt-count').style.color = longest > limits.promptChars || tooMany ? 'var(--danger)' : '';
    const count = (Number(d.nombre) || 1) * Math.max(1, parts.length);
    q('#img-create-label').textContent = `Créer ${count} image${count > 1 ? 's' : ''}, environ ${approx(jobSeconds(st, count))}`;
  };
  showCounts();
  prompt.addEventListener('input', () => { d.prompt = prompt.value; showCounts(); });
  q('#img-seed').addEventListener('input', (e) => { d.graine = e.target.value; });
  q('#img-private').addEventListener('change', (e) => { d.prive = e.target.checked; rerender(); });
  q('#img-steps')?.addEventListener('change', (e) => { d.etapes = Math.max(limits.stepsMin, Math.min(limits.stepsMax, Math.round(Number(e.target.value)) || 9)); e.target.value = d.etapes; });
  const snap = (v) => Math.max(limits.dimMin, Math.min(dimMax, Math.round((Number(v) || 1024) / 16) * 16));
  container.querySelectorAll('[data-img-moteur]').forEach((b) => b.addEventListener('click', () => {
    // 1.17.3 : la case 4K suit le moteur choisi s'il a sa version « → 4K ».
    // Le choix « 4K » est retenu même en passant par un moteur qui n'a pas de version 4K (Z-Image du Studio).
    if (/-4k$/.test(d.moteur)) d.veut4k = true;
    const twin = `${b.dataset.imgMoteur}-4k`;
    d.moteur = d.veut4k && (data?.moteurs || []).some((x) => x.id === twin) ? twin : b.dataset.imgMoteur;
    rerender();
  }));
  container.querySelector('#img-4k')?.addEventListener('change', (e) => {
    const base = engineBase(data?.moteurs || [], d.moteur);
    d.moteur = e.target.checked ? `${base}-4k` : base;
    d.veut4k = e.target.checked;
    rerender();
  });
  q('#img-reecrire')?.addEventListener('change', (e) => { d.reecrire = e.target.checked; rerender(); });
  const setWarm = async (payload, okText) => {
    try {
      const { pret } = await api.warmImages(payload);
      if (st.data) st.data.pret = pret;
      if (okText) notify(okText, 'ok');
      rerender();
    } catch (err) { notify(err.message, 'err'); rerender(); }
  };
  q('#img-warm')?.addEventListener('change', (e) => setWarm({ actif: e.target.checked, minutes: st.data?.pret?.minutes }, e.target.checked ? 'Z-Image restera prêt : la prochaine image le charge (≈ 20 s), les suivantes partent tout de suite.' : 'Z-Image n’est plus gardé prêt : la mémoire est rendue.'));
  q('#img-warm-min')?.addEventListener('change', (e) => setWarm({ actif: true, minutes: Number(e.target.value) }));
  q('#img-warm-free')?.addEventListener('click', () => setWarm({ actif: true, liberer: true }, 'Mémoire rendue ; Z-Image se rechargera à la prochaine image.'));
  // 1.17.0 : une LoRA Z-Image (entraînée sur la base) prend mal sur BEYOND REALITY à 1 ; à 1,5 elle prend (essai du 11/12).
  q('#img-lora')?.addEventListener('change', (e) => { d.lora = e.target.value; d.loraForce = engine?.famille === 'zimage' ? 1.5 : 1; rerender(); });
  container.querySelectorAll('[data-img-style]').forEach((b) => b.addEventListener('click', () => { d.style = b.dataset.imgStyle; rerender(); }));
  q('[data-img-style-ref]')?.addEventListener('click', (e) => { d.moteur = e.currentTarget.dataset.imgStyleRef; d.style = ''; rerender(); if (!d.styleImage) pickStyleImage(); });
  q('#img-styleref-pick')?.addEventListener('click', () => pickStyleImage());
  q('#img-cmp-open')?.addEventListener('click', () => { d.comparer = engines.find((m) => m.id !== d.moteur && !m.styleImage)?.id || ''; rerender(); });
  q('#img-cmp')?.addEventListener('change', (e) => { d.comparer = e.target.value; });
  q('#img-cmp-close')?.addEventListener('click', () => { d.comparer = ''; rerender(); });
  /** Fenêtre de choix de l'image de style (images affichées + préférées). */
  function pickStyleImage() {
    const seen = new Set();
    const list = [...(st.data?.favoris || []), ...(st.data?.images || [])].filter((x) => !x.masquee && !seen.has(x.id) && seen.add(x.id));
    if (!list.length) return notify('La galerie est vide : crée ou importe d’abord une image.', 'info');
    ctx.openModal(`
      <div class="card-header"><h2 class="card-title">Quelle image donne le style ?</h2><button class="btn btn-ghost btn-sm" type="button" data-close-modal>Fermer</button></div>
      <div class="muted" style="font-size:0.82rem;margin-bottom:0.5rem">Tes préférées (★) d’abord. Une peinture, un dessin, une photo à l’ambiance marquée marchent le mieux.</div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(100px,1fr));gap:6px;max-height:60vh;overflow:auto">${list.map((x) => `<button type="button" class="ub-pick on" data-sr="${escapeHtml(x.id)}" title="${x.largeur} × ${x.hauteur}"><img src="${imgSrc(x)}" alt="" loading="lazy">${x.favori ? '<span class="ub-why" style="color:#fbbf24">★</span>' : ''}</button>`).join('')}</div>`, (card, close) => {
      card.querySelectorAll('[data-sr]').forEach((b) => b.addEventListener('click', () => { d.styleImage = b.dataset.sr; close(); rerender(); }));
    });
  }
  q('#img-style-force')?.addEventListener('input', (e) => { d.styleForce = Number(e.target.value); q('#img-style-force-val').textContent = d.styleForce.toFixed(2).replace('.', ','); });
  q('#img-lora-force')?.addEventListener('input', (e) => { d.loraForce = Number(e.target.value); q('#img-lora-force-val').textContent = d.loraForce.toFixed(2).replace('.', ','); });
  q('#img-width')?.addEventListener('change', (e) => { d.largeur = snap(e.target.value); rerender(); });
  q('#img-height')?.addEventListener('change', (e) => { d.hauteur = snap(e.target.value); rerender(); });
  prompt.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); q('#img-create').click(); } });
  // Version 1.14.0 : import (bouton ou glisser-déposer sur la galerie) ; toujours dans la galerie PRIVÉE.
  q('#img-import').addEventListener('click', () => q('#img-import-file').click());
  q('#img-import-file').addEventListener('change', async (e) => { const files = [...e.target.files]; e.target.value = ''; await importFiles(files); });
  const galleryCard = q('#img-gallery').closest('.card');
  galleryCard.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); galleryCard.style.outline = '2px dashed var(--accent, #4aa3ff)'; } });
  galleryCard.addEventListener('dragleave', (e) => { if (!galleryCard.contains(e.relatedTarget)) galleryCard.style.outline = ''; });
  galleryCard.addEventListener('drop', async (e) => { e.preventDefault(); galleryCard.style.outline = ''; await importFiles([...(e.dataTransfer?.files || [])]); });
  q('#img-train').addEventListener('click', () => (st.data?.entrainement && st.data.entrainement.actif === false ? notify('Entraînement en pause (réglage « entrainementActif » à faux).', 'info') : openTraining()));
  q('#img-folder').addEventListener('click', async () => {
    try {
      await api.openImagesFolder();
    } catch (err) {
      notify(err.message, 'err');
    }
  });
  container.querySelectorAll('[data-img-format]').forEach((b) => b.addEventListener('click', () => {
    // « Sur mesure » part de la taille du format qu'on quitte.
    if (b.dataset.imgFormat === 'libre' && formats[d.format]) { d.largeur = formats[d.format].largeur; d.hauteur = formats[d.format].hauteur; }
    d.format = b.dataset.imgFormat;
    rerender();
  }));
  container.querySelectorAll('[data-img-count]').forEach((b) => b.addEventListener('click', () => { d.nombre = Number(b.dataset.imgCount); rerender(); }));

  /* ----- Données : galerie, lot en cours, carte graphique ----- */
  const present = () => Boolean(container.querySelector('#img-page'));
  const bindDynamic = () => {
    hydrateIcons(container);
    q('#img-stop')?.addEventListener('click', async (e) => {
      e.currentTarget.disabled = true;
      await api.cancelImages().catch((err) => notify(err.message, 'err'));
      notify('Arrêt demandé : les images déjà créées sont gardées.', 'info');
    });
    container.querySelectorAll('[data-img-open]').forEach((b) => b.addEventListener('click', () => openImage(b.dataset.imgOpen)));
    q('#img-more')?.addEventListener('click', () => { st.limit = (st.limit || 60) + 120; load(); });
    // Version 1.15.0 : préférées.
    container.querySelectorAll('[data-img-star]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); toggleFavorite(b.dataset.imgStar); }));
    q('#img-fav-filter')?.addEventListener('click', () => { st.onlyFav = !st.onlyFav; redrawGallery(); });
    q('#img-fav-all')?.addEventListener('click', () => { st.onlyFav = false; redrawGallery(); });
    q('#img-fav-upscale')?.addEventListener('click', () => openUpscaleBatch());
    container.querySelectorAll('[data-img-cmp]').forEach((b) => b.addEventListener('click', () => openComparison(b.dataset.imgCmp)));
    q('#img-fav-clear')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (btn.dataset.armed !== '1') { btn.dataset.armed = '1'; btn.textContent = `Confirmer : retirer ${(st.data.favoris || []).length} étoile(s)`; return; }
      btn.disabled = true;
      for (const f of [...(st.data.favoris || [])]) await api.favoriteImage(f.id, false).catch(() => {});
      st.onlyFav = false;
      notify('Étoiles retirées (les images restent).', 'info');
      load();
    });
  };
  /** Redessine seulement la galerie (sans toucher au formulaire). */
  const redrawGallery = () => { if (!present()) return; q('#img-gallery').innerHTML = galleryHtml(st); bindDynamic(); };
  // 1.17.3 (audit O4) : recherche et filtre, faits par le serveur sur toute la galerie (la zone de recherche n'est pas
  // redessinée : le curseur reste dedans pendant la frappe).
  let searchTimer = null;
  q('#img-search')?.addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { st.q = e.target.value.trim(); st.limit = 60; load(); }, 300);
  });
  q('#img-filter')?.addEventListener('change', (e) => { st.filtre = e.target.value; st.limit = 60; load(); });
  /** Étoile : mise à jour tout de suite à l'écran, puis enregistrée (remise comme avant en cas d'échec). */
  async function toggleFavorite(id, wanted) {
    const all = [...(st.data?.images || []), ...(st.data?.favoris || [])].filter((x) => x.id === id);
    if (!all.length) return;
    const next = wanted === undefined ? !all[0].favori : wanted;
    const apply = (v) => {
      all.forEach((x) => { x.favori = v; });
      const favs = (st.data.favoris || []).filter((x) => x.id !== id);
      if (v) favs.unshift(all[0]);
      st.data.favoris = favs;
      redrawGallery();
    };
    apply(next);
    try {
      await api.favoriteImage(id, next);
    } catch (err) {
      apply(!next);
      if (!gone(err)) notify(err.message, 'err');
    }
    return next;
  }
  st.toggleFavorite = toggleFavorite;
  /** Importe des fichiers un par un ; rend les identifiants des images créées. */
  async function importFiles(files) {
    const ids = [];
    const images = files.filter((f) => /^image\//.test(f.type) || /\.(png|jpe?g|webp|bmp|gif)$/i.test(f.name));
    if (!images.length) { if (files.length) notify('Ce ne sont pas des images (PNG, JPEG ou WebP).', 'err'); return ids; }
    for (const f of images) {
      if (f.size > 40 * 1024 * 1024) { notify(`« ${f.name} » est trop lourde (40 Mo au plus).`, 'err'); continue; }
      try {
        const res = await api.importImage(f);
        ids.push(res.id);
      } catch (err) {
        notify(`« ${f.name} » : ${err.message}`, 'err');
      }
    }
    if (ids.length) {
      notify(`${ids.length} image${ids.length > 1 ? 's importées' : ' importée'} dans ta galerie privée.`, 'ok');
      await load();
    }
    return ids;
  }

  const load = async () => {
    stopPolling();
    let fresh;
    try {
      fresh = await api.getImages(st.limit || 60, st.filtre || '', st.q || '');
    } catch (err) {
      if (present()) q('#img-gallery').innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
      return;
    }
    if (!present()) return;
    const before = st.data;
    st.data = fresh;
    // Le formulaire n'est redessiné que si son état change (prêt, en cours) : la saisie n'est jamais perdue en route.
    if (!before || before.config.ready !== fresh.config.ready || Boolean(before.job) !== Boolean(fresh.job)) {
      if (before?.job && !fresh.job) {
        const last = fresh.last;
        if (last?.error) notify(`Création arrêtée : ${last.error}`, 'err');
        else if (last && last.step !== 'arrêté') notify(`${last.done} image${last.done > 1 ? 's' : ''} créée${last.done > 1 ? 's' : ''}.`, 'ok');
        loadGpu(true);
      }
      return rerender();
    }
    q('#img-job').innerHTML = jobHtml(st);
    // La galerie n'est redessinée que si elle a changé (relue toutes les 30 s quand rien ne tourne).
    const sig = (x) => `${x.total}|${x.images.map((i) => `${i.id}:${i.partagee ? 1 : 0}${i.favori ? '*' : ''}${i.masquee ? 'm' : ''}`).join(',')}|${(x.favoris || []).map((i) => i.id).join(',')}`;
    if (fresh.job || before.job || sig(before) !== sig(fresh) || !q('#img-gallery [data-img-open]')) q('#img-gallery').innerHTML = galleryHtml(st);
    q('#img-total').textContent = `(${fresh.totalGalerie ?? fresh.total})`;
    const cnt = q('#img-search-count');
    if (cnt) cnt.textContent = searchCountText(st, fresh);
    const sel = q('#img-filter');
    if (sel && (before?.masquees || 0) !== (fresh.masquees || 0)) sel.innerHTML = filterOptionsHtml(st);
    bindDynamic();
    pollTimer = setTimeout(load, fresh.job ? 1000 : 30000);
  };
  /** Une image qui n'est plus là (renommée, déplacée, supprimée ailleurs) : galerie relue, message clair. */
  const gone = (err, close) => {
    if (err?.status !== 404) return false;
    notify('Cette image a changé de place ou de nom depuis l’affichage de la galerie : la galerie est relue, réessaie.', 'info');
    close?.();
    load();
    return true;
  };
  const loadGpu = async (force = false) => {
    try {
      st.gpu = await api.getGpuStatus(force);
    } catch {
      st.gpu = null;
    }
    if (present()) { q('#img-gpu').innerHTML = gpuHtml(st); q('#img-gpu-panel-slot').innerHTML = gpuPanelHtml(st, needOf(st)); bindGpuToggle(); }
  };
  /** Le badge de la carte ouvre ou ferme le détail (version 1.15.0). */
  function bindGpuToggle() {
    q('#img-gpu-open')?.addEventListener('click', () => {
      st.gpuOpen = !st.gpuOpen;
      q('#img-gpu').innerHTML = gpuHtml(st);
      q('#img-gpu-panel-slot').innerHTML = gpuPanelHtml(st, needOf(st));
      bindGpuToggle();
      if (st.gpuOpen) loadGpu(true);
    });
  }
  bindGpuToggle();
  bindDynamic();
  if (!data || entering) load();
  else pollTimer = setTimeout(load, data.job ? 1000 : 30000);
  if (!st.gpu && !running) loadGpu();
  q('#img-gpu-refresh').addEventListener('click', () => { q('#img-gpu').innerHTML = '<span class="badge badge-muted">Carte graphique : vérification…</span>'; loadGpu(true); });

  /* ----- Créer ----- */
  const create = async (force) => {
    const parts = splitPrompts(prompt.value);
    if (!parts.length) return notify('Décris d’abord l’image à créer.', 'err');
    if (parts.length > limits.prompts) return notify(`Trop de descriptions : ${parts.length}, ${limits.prompts} au plus par lot.`, 'err');
    const long = parts.find((s) => s.length > limits.promptChars);
    if (long) return notify(`Description trop longue : ${long.length} caractères, ${limits.promptChars} au plus.`, 'err');
    if (isComfyEngine(st) && selectedEngine(st)?.styleImage && !d.styleImage) { notify('Choisis d’abord l’image dont il faut suivre le style.', 'info'); return pickStyleImage(); }
    q('#img-create').disabled = true;
    try {
      const size = d.format === 'libre' ? { largeur: d.largeur, hauteur: d.hauteur } : { format: d.format };
      const res = await api.createImages({ prompts: parts, prive: d.prive !== false, ...size, nombre: d.nombre, etapes: d.etapes, moteur: d.moteur || 'zimage', ...(isComfyEngine(st) ? { reecrire: d.reecrire !== false } : {}), ...(isComfyEngine(st) && selectedEngine(st)?.styleImage ? { styleImage: d.styleImage } : {}), ...(d.comparer && !selectedEngine(st)?.styleImage ? { comparer: d.comparer } : {}), ...(isComfyEngine(st) && selectedEngine(st)?.lora && (d.lora || (d.style && !selectedEngine(st)?.styleImage)) ? { loras: [
        ...(d.style && !selectedEngine(st)?.styleImage ? [{ fichier: d.style, force: Number.isFinite(Number(d.styleForce)) ? Number(d.styleForce) : 1 }] : []),
        ...(d.lora ? [{ fichier: d.lora, force: Number.isFinite(Number(d.loraForce)) ? Number(d.loraForce) : 1 }] : []),
      ] } : {}), ...(String(d.graine).trim() !== '' ? { graine: Number(d.graine) } : {}), force });
      st.busyReasons = null;
      st.data = { ...(st.data || {}), job: res.job, last: null };
      notify('Création lancée.', 'ok');
      rerender();
    } catch (err) {
      if (err.code === 'gpu-busy') {
        st.busyReasons = err.reasons || [err.message];
        return rerender();
      }
      notify(err.message, 'err');
      q('#img-create').disabled = false;
    }
  };
  q('#img-create').addEventListener('click', () => create(false));
  q('#img-create-force')?.addEventListener('click', () => create(true));

  /* ----- Améliorer ma description : Gemini ou Claude (une demande ordinaire), ou un modèle local (rien ne sort) ----- */
  const refreshLocal = async (imp) => {
    const request = st.modelRequest = Symbol();
    st.localAi = null;
    if (imp.agent === 'local') rerender();
    let result;
    try { result = await api.localModels(); }
    catch { result = { available:false }; }
    if (st.modelRequest !== request || st.improve !== imp) return;
    st.localAi = result;
    // Un diagnostic, même tardif, ne choisit jamais le fournisseur.
    if (!imp.busy && present() && imp.agent === 'local') rerender();
  };
  q('#img-improve')?.addEventListener('click', () => {
    if (st.improve?.busy || st.ollamaBusy) return;
    let last = '';
    try { last = localStorage.getItem('nexus.images.reformuler') || ''; } catch { /* sans importance */ }
    const agent = [last,ctx.state.settings.defaultAgent].find(v=>['local','agy','claude'].includes(v)) || 'agy';
    st.improve = st.improve ? null : { agent, effort:'low', busy:false, result:'' };
    st.localAi = null;
    rerender();
    if (st.improve) refreshLocal(st.improve);
  });
  q('#img-improve-undo')?.addEventListener('click', () => { d.prompt = st.previousPrompt; st.previousPrompt = ''; rerender(); });
  const imp = st.improve;
  if (imp) {
    q('#img-local-check')?.addEventListener('click',()=>refreshLocal(imp));
    q('#img-improve-agent').addEventListener('change', (e) => {
      if (imp.busy || st.ollamaBusy) return;
      imp.agent = e.target.value;
      imp.result = '';
      try { localStorage.setItem('nexus.images.reformuler',imp.agent); } catch { /* préférence facultative */ }
      if (imp.agent === 'local') refreshLocal(imp);
      else rerender();
      container.querySelector('#img-improve-agent')?.focus({preventScroll:true});
    });
    q('#img-improve-effort')?.addEventListener('change', (e) => { imp.effort = e.target.value; });
    q('#img-improve-close').addEventListener('click', () => { st.improve = null; rerender(); });
    q('#img-ollama-start')?.addEventListener('click', async () => {
      st.modelRequest = null;
      st.ollamaBusy = true;
      rerender();
      try {
        const res = await api.startOllama();
        st.localAi = res;
        if (res.available) {
          notify(res.deja ? 'Ollama était déjà lancé.' : 'Ollama est lancé.', 'ok');
        }
      } catch (err) {
        notify(err.message, 'err');
      }
      st.ollamaBusy = false;
      if (present()) rerender();
    });
    q('#img-ollama-stop')?.addEventListener('click', async () => {
      st.modelRequest = null;
      st.ollamaBusy = true;
      rerender();
      try {
        await api.stopOllama();
        notify('Ollama arrêté (celui que NEXUS avait lancé).', 'info');
      } catch (err) {
        notify(err.message, 'err');
      }
      try { st.localAi = await api.localModels(); } catch { st.localAi = { available:false }; }
      st.ollamaBusy = false;
      if (present()) rerender();
    });
    q('#img-improve-use')?.addEventListener('click', () => {
      st.previousPrompt = d.prompt;
      d.prompt = imp.result.replace(/\s+/g, ' ').trim().slice(0, 2000);
      st.improve = null;
      rerender();
    });
    q('#img-improve-go').addEventListener('click', async (e) => {
      const text = prompt.value.trim();
      if (!text) return notify('Écris d’abord une description, même courte.', 'err');
      const isLocal = imp.agent === 'local';
      if (st.improve !== imp || imp.busy || st.ollamaBusy || imp.agent !== q('#img-improve-agent').value) return;
      if (isLocal && (!st.localAi?.available || !st.localAi.rewriteModel)) return;
      if (!isLocal && (!nodeHasAgent(ctx.state.nodes.find(n=>n.id==='local'),imp.agent) || !ctx.quotaGate(e.currentTarget, imp.agent === 'agy'))) return;
      try {
        localStorage.setItem('nexus.images.reformuler', imp.agent);
      } catch { /* sans importance */ }
      imp.busy = true;
      imp.result = '';
      rerender();
      try {
        if (isLocal) {
          // Modèle local : une seule requête vers Ollama, sur ce PC ; rien dans l'historique.
          const res = await api.rewriteLocal({ text });
          if (st.improve !== imp) return;
          imp.result = res.text;
        } else {
          let run = await api.runMission({ title: 'Consigne d’image', prompt: `${IMPROVE_PROMPT}\n\nDescription : ${text}`, agent: imp.agent, nodeId: 'local', cwd: '', mode: 'plan', effort: imp.effort, directAnswer: true });
          while (['running', 'queued'].includes(run.status)) {
            await new Promise((resolve) => setTimeout(resolve, 2000));
            if (st.improve !== imp) return;
            run = await api.getRun(run.id);
          }
          const out = String(run.entries?.[0]?.stdout || '').trim();
          if (run.status === 'success' && out) imp.result = out;
          else notify(`Pas de proposition : ${statusInfo(run)[0]}${run.durationMs ? ` (${formatDuration(run.durationMs)})` : ''}.`, 'err');
        }
      } catch (err) {
        notify(err.message, 'err');
        if (isLocal && st.improve === imp) refreshLocal(imp);
      }
      imp.busy = false;
      if (!isLocal) ctx.refreshQuota?.();
      if (st.improve === imp && present()) rerender();
    });
  }

  /* ----- Version 1.15.0 : deux moteurs côte à côte ----- */
  function openComparison(cid) {
    const list = (st.data?.images || []).filter((x) => x.comparaison === cid).reverse();
    if (!list.length) return;
    const name = (x) => (x.modele || 'Z-Image').split(' (')[0];
    const engines = [...new Set(list.map(name))];
    ctx.openModal(`
      <div class="card-header"><h2 class="card-title">Comparaison</h2><button class="btn btn-ghost btn-sm" type="button" data-close-modal>Fermer</button></div>
      <div class="muted" style="font-size:0.82rem;margin-bottom:0.6rem">Même description, même graine${list[0].graine !== null ? ` (${list[0].graine})` : ''}. Clique une image pour l’explorer en grand (← → pour passer de l’une à l’autre), ou mets une étoile à celle que tu préfères.</div>
      <div class="img-cmp-grid" style="grid-template-columns:repeat(${Math.min(engines.length, 2)}, minmax(0, 1fr))">${engines.map((e) => `<div style="display:grid;gap:0.4rem;align-content:start"><strong style="font-size:0.88rem">${escapeHtml(e)}</strong>${list.filter((x) => name(x) === e).map((x) => `<div class="img-thumb-wrap"><button type="button" class="img-thumb" data-cmp-view="${escapeHtml(x.id)}"><img src="${imgSrc(x)}" alt="" style="aspect-ratio:${x.largeur}/${x.hauteur}"><span class="img-thumb-foot">${x.largeur} × ${x.hauteur}${x.dureeSec ? ` · ${escapeHtml(formatDuration(x.dureeSec * 1000))}` : ''}</span></button><button class="img-star ${x.favori ? 'on' : ''}" type="button" data-cmp-star="${escapeHtml(x.id)}" aria-pressed="${x.favori}" aria-label="Préférée">${x.favori ? '★' : '☆'}</button></div>`).join('')}</div>`).join('')}</div>`, (card) => {
      card.querySelectorAll('[data-cmp-view]').forEach((b) => b.addEventListener('click', () => openViewer(list, list.findIndex((x) => x.id === b.dataset.cmpView), { onFavorite: (id, v) => st.toggleFavorite(id, v) })));
      card.querySelectorAll('[data-cmp-star]').forEach((b) => b.addEventListener('click', async () => {
        const v = await st.toggleFavorite(b.dataset.cmpStar);
        if (typeof v !== 'boolean') return;
        b.classList.toggle('on', v);
        b.textContent = v ? '★' : '☆';
        b.setAttribute('aria-pressed', String(v));
      }));
    });
  }

  /* ----- Version 1.15.0 : agrandir les préférées en un seul travail ----- */
  function openUpscaleBatch() {
    const favs = st.data?.favoris || [];
    if (!favs.length) return notify('Mets d’abord une étoile sur les images à agrandir.', 'info');
    const recipes = st.data.agrandisseurs || [];
    const choices = [
      ...recipes.map((a) => ({ id: a.id, titre: a.titre, sec: a.estimationSec, maxPx: a.maxPixels, aide: a.description || a.modele })),
      { id: 'agrandir2', titre: '×2 fidèle', sec: 15, maxPx: 2048 * 2048, aide: 'Real-ESRGAN : rien n’est inventé, juste plus grand et plus net.' },
      { id: 'agrandir4', titre: '×4 fidèle', sec: 20, maxPx: 2048 * 2048, aide: 'Real-ESRGAN ×4 : très grand, rendu un peu « peint » de près.' },
    ];
    const b = st.batch && choices.some((c) => c.id === st.batch.type) ? st.batch : (st.batch = { type: choices[0].id, ids: favs.map((x) => x.id) });
    b.ids = b.ids.filter((id) => favs.some((x) => x.id === id));
    if (!b.ids.length) b.ids = favs.map((x) => x.id);
    ctx.openModal(`
      <div class="card-header">
        <h2 class="card-title">Agrandir les préférées</h2>
        <button class="btn btn-ghost btn-sm" type="button" data-close-modal>Fermer</button>
      </div>
      <div style="display:grid;gap:0.8rem" id="ub">
        <div class="muted" style="font-size:0.84rem;line-height:1.5">Toutes en <strong>un seul travail</strong> : le modèle n’est chargé qu’une fois, la carte repart à neuf. Chaque image agrandie arrive à côté de son originale, qui ne change pas.</div>
        <div class="field" style="margin:0">
          <label>Comment ?</label>
          <div class="choice-row" role="radiogroup" aria-label="Agrandissement">${choices.map((c) => `<button class="choice ${b.type === c.id ? 'selected' : ''}" type="button" role="radio" aria-checked="${b.type === c.id}" data-ub-type="${escapeHtml(c.id)}" title="${escapeHtml(c.aide)}"><strong>${escapeHtml(c.titre)}</strong><span>≈ ${escapeHtml(approx(c.sec))} par image</span></button>`).join('')}</div>
          <span class="muted" style="font-size:0.76rem" id="ub-aide"></span>
        </div>
        <div class="field" style="margin:0">
          <label>Images <span class="muted" style="font-weight:400" id="ub-count"></span></label>
          <div id="ub-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(86px,1fr));gap:6px;max-height:300px;overflow:auto">${favs.map((x) => `<button type="button" class="ub-pick" data-ub-pick="${escapeHtml(x.id)}" title="${x.largeur} × ${x.hauteur}"><img src="${imgSrc(x)}" alt="" loading="lazy"><span class="ub-check" aria-hidden="true">✓</span><span class="ub-why"></span></button>`).join('')}</div>
          <span class="muted" style="font-size:0.76rem">Clique une image pour l’enlever de ce lot (elle garde son étoile).</span>
        </div>
        <div class="flex-gap" style="flex-wrap:wrap;align-items:center">
          <button class="btn btn-primary" type="button" id="ub-go"><span class="icon-slot" data-icon="play"></span> <span id="ub-go-label"></span></button>
          <label class="flex-gap" style="font-weight:400;font-size:0.82rem;cursor:pointer"><input type="checkbox" id="ub-unstar" ${b.unstar ? 'checked' : ''} style="width:auto"> retirer leur étoile une fois lancé</label>
        </div>
      </div>`, (card, close) => {
      const $ = (s) => card.querySelector(s);
      hydrateIcons(card);
      const draw = () => {
        const c = choices.find((x) => x.id === b.type);
        const ok = (x) => x.largeur * x.hauteur <= c.maxPx;
        card.querySelectorAll('[data-ub-type]').forEach((o) => { const on = o.dataset.ubType === b.type; o.classList.toggle('selected', on); o.setAttribute('aria-checked', String(on)); });
        $('#ub-aide').textContent = c.aide;
        let n = 0;
        card.querySelectorAll('[data-ub-pick]').forEach((el) => {
          const x = favs.find((y) => y.id === el.dataset.ubPick);
          const fits = ok(x);
          const on = fits && b.ids.includes(x.id);
          if (on) n++;
          el.classList.toggle('on', on);
          el.disabled = !fits;
          el.querySelector('.ub-why').textContent = fits ? '' : 'trop grande';
        });
        $('#ub-count').textContent = `· ${n} sur ${favs.length}`;
        $('#ub-go-label').textContent = n ? `Agrandir ${n} image${n > 1 ? 's' : ''}, environ ${approx(30 + n * c.sec)}` : 'Aucune image choisie';
        $('#ub-go').disabled = !n;
      };
      card.querySelectorAll('[data-ub-type]').forEach((o) => o.addEventListener('click', () => { b.type = o.dataset.ubType; draw(); }));
      card.querySelectorAll('[data-ub-pick]').forEach((el) => el.addEventListener('click', () => { const id = el.dataset.ubPick; b.ids = b.ids.includes(id) ? b.ids.filter((y) => y !== id) : [...b.ids, id]; draw(); }));
      $('#ub-unstar').addEventListener('change', (e) => { b.unstar = e.target.checked; });
      const go = async (force) => {
        const c = choices.find((x) => x.id === b.type);
        const ids = b.ids.filter((id) => { const x = favs.find((y) => y.id === id); return x && x.largeur * x.hauteur <= c.maxPx; });
        $('#ub-go').disabled = true;
        try {
          await api.upscaleBatch({ ids, type: b.type, force });
          if (b.unstar) for (const id of ids) await api.favoriteImage(id, false).catch(() => {});
          notify(`Agrandissement de ${ids.length} image${ids.length > 1 ? 's' : ''} lancé : elles arriveront en tête de la galerie.`, 'ok');
          close();
          load();
        } catch (err) {
          $('#ub-go').disabled = false;
          if (err.code === 'gpu-busy' && !force) {
            $('#ub-go-label').textContent = 'Lancer quand même';
            $('#ub-go').classList.add('btn-amber');
            b.forceNext = true;
            notify(`La carte graphique semble prise : ${(err.reasons || [err.message]).join(' ')}`, 'info');
            return;
          }
          notify(err.message, 'err');
        }
      };
      b.forceNext = false;
      $('#ub-go').addEventListener('click', () => go(b.forceNext === true));
      draw();
    });
  }

  /* ----- Une image en grand ----- */
  /** Version 1.14.0 : entraîner une LoRA sur des images de la galerie (1.17.0 : Z-Image de base dans ComfyUI). */
  function openTraining() {
    const tr = st.data?.entrainement || { modelePresent: false, reglages: [], min: 4, max: 40 };
    const all = (st.data?.images || []).filter((x) => !x.masquee);
    const t = st.train || (st.train = { titre: '', declencheur: '', declencheurManuel: false, type: 'personne', reglage: 'normal', ids: [], legendes: {}, legendesAuto: true });
    // 1.17.3 (audit E1.5) : la dernière sélection lancée peut être reprise (par exemple « Rapide » pour voir, puis « Normal »).
    const last = st.lastTrain && !t.ids.length ? st.lastTrain : null;
    t.ids = t.ids.filter((id) => all.some((x) => x.id === id));
    const tips = {
      personne: 'Des photos variées de la MÊME personne : visage net, angles, lumières et tenues différents ; si possible seule sur la photo. 10 à 25 photos.',
      objet: 'Le même objet sous plusieurs angles, sur des fonds différents. 8 à 20 photos.',
      style: 'Des images du style voulu, aux sujets variés (sinon la LoRA apprend aussi les sujets). 15 à 30 images.',
    };
    const nexusLoras = (st.data?.loras || []).filter((l) => l.nexus);
    ctx.openModal(`
      <div class="card-header">
        <h2 class="card-title">Entraîner une LoRA</h2>
        <button class="btn btn-ghost btn-sm" type="button" data-close-modal>Fermer</button>
      </div>
      <div style="display:grid;gap:0.8rem" id="trn">
        <div class="muted" style="font-size:0.84rem;line-height:1.5">Une LoRA apprend à Z-Image <strong>une personne, un objet ou un style</strong> à partir d’images de ta galerie (importe d’abord tes photos). Ensuite, choisis-la sous « Moteur » avec « Z-Image réaliste » (ou « → 4K ») : elle s’applique à toutes tes descriptions. Tout se passe sur ce PC, en 512 px (la taille sûre pour ta carte).</div>
        ${tr.modelePresent ? '' : `<div class="cmd-preview" id="trn-missing" style="color:var(--amber);white-space:pre-wrap">Le modèle d’entraînement n’est pas encore installé : Z-Image de base int8 (${escapeHtml(tr.modele || '')}, 5,9 Go), dans comfyui\\models\\diffusion_models. Demande à Claude de l’installer.</div>`}
        <div class="field" style="margin:0"><label for="trn-titre">Nom</label><input id="trn-titre" maxlength="60" placeholder="Par exemple : Léa, Ma voiture, Aquarelle douce" value="${escapeHtml(t.titre)}"></div>
        <div class="field" style="margin:0">
          <label>C’est…</label>
          <div class="choice-row" role="radiogroup" aria-label="Type de LoRA">${[['personne', 'Une personne'], ['objet', 'Un objet'], ['style', 'Un style']].map(([k, l]) => `<button class="choice ${t.type === k ? 'selected' : ''}" type="button" role="radio" aria-checked="${t.type === k}" data-trn-type="${k}"><strong>${l}</strong></button>`).join('')}</div>
          <span class="muted" style="font-size:0.76rem" id="trn-tip">${escapeHtml(tips[t.type])}</span>
        </div>
        <div class="field" style="margin:0"><label for="trn-trig">Mot déclencheur</label><input id="trn-trig" maxlength="30" value="${escapeHtml(t.declencheur)}" style="max-width:14rem"><span class="muted" style="font-size:0.76rem">Un mot inventé, qui n’existe dans aucune langue : l’IA y attache ce qu’elle apprend. Ajouté tout seul à tes descriptions.</span></div>
        <div class="field" style="margin:0">
          <label>Réglage</label>
          <div class="choice-row" role="radiogroup" aria-label="Réglage">${tr.reglages.map((r) => `<button class="choice ${t.reglage === r.id ? 'selected' : ''}" type="button" role="radio" aria-checked="${t.reglage === r.id}" data-trn-reglage="${r.id}" title="${escapeHtml(r.aide)}"><strong>${escapeHtml(r.titre)}</strong><span>${r.etapes} pas · ≈ ${escapeHtml(approx(r.estimationSec))}</span></button>`).join('')}</div>
          <span class="muted" style="font-size:0.76rem">Durées estimées : la vraie vitesse s’affiche pendant l’entraînement. La carte graphique est prise tout ce temps.</span>
        </div>
        <div class="field" style="margin:0">
          <label>Images <span id="trn-count" class="muted" style="font-weight:400"></span></label>
          ${all.length ? `<div id="trn-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(78px,1fr));gap:6px;max-height:260px;overflow:auto">${all.map((x) => `<button type="button" data-trn-pick="${escapeHtml(x.id)}" title="${escapeHtml(x.prompt.slice(0, 100))}" style="all:unset;cursor:pointer;border-radius:8px;position:relative"><img src="${imgSrc(x)}" alt="" loading="lazy" style="width:100%;aspect-ratio:1;object-fit:cover;border-radius:8px;display:block"></button>`).join('')}</div>` : '<div class="muted">Ta galerie est vide : importe d’abord tes photos (bouton « Importer »).</div>'}
          ${st.data && st.data.total > all.length ? `<span class="muted" style="font-size:0.76rem">Seules les ${all.length} images les plus récentes sont proposées.</span>` : ''}
        </div>
        <details id="trn-legendes-box"><summary style="cursor:pointer;font-size:0.85rem">Légendes (facultatif, conseillé)</summary>
          <div class="muted" style="font-size:0.76rem;margin:0.3rem 0">Décris ce qui CHANGE d’une photo à l’autre (tenue, décor, lumière), pas ce que la LoRA doit apprendre. Exemple pour une personne : « en manteau rouge, dans une rue, la nuit ».</div>
          <div id="trn-legendes" style="display:grid;gap:0.4rem"></div>
        </details>
        <label class="flex-gap" style="font-weight:400;font-size:0.84rem;cursor:pointer;align-items:flex-start"><input type="checkbox" id="trn-auto" style="width:auto;margin-top:0.2rem" ${t.legendesAuto !== false ? 'checked' : ''}> <span>Légendes automatiques pour les photos sans légende : l’IA locale de ce PC les écrit juste avant l’entraînement (environ 5 s par photo), puis rend la carte. Rien n’est envoyé ni gardé.</span></label>
        ${last ? `<div><button class="btn btn-ghost btn-sm" type="button" id="trn-last">Reprendre ma dernière sélection (${last.ids.length} images, « ${escapeHtml(last.titre)} »)</button></div>` : ''}
        <div class="flex-gap" style="flex-wrap:wrap">
          <button class="btn btn-primary" type="button" id="trn-go"><span class="icon-slot" data-icon="play"></span> Lancer l’entraînement</button>
          <span class="muted" style="font-size:0.78rem" id="trn-why"></span>
        </div>
        ${nexusLoras.length ? `<div style="border-top:1px solid var(--border);padding-top:0.6rem;display:grid;gap:0.35rem"><strong style="font-size:0.85rem">Tes LoRA</strong>${nexusLoras.map((l) => `<div class="flex-between" style="gap:0.5rem"><span style="font-size:0.84rem">${escapeHtml(l.titre)} <span class="muted">· « ${escapeHtml(l.declencheur)} »${l.photos ? ` · ${l.photos} images` : ''}</span></span><button class="btn btn-ghost btn-sm" type="button" data-trn-del="${escapeHtml(l.fichier)}">Supprimer</button></div>`).join('')}</div>` : ''}
      </div>`, (card, close) => {
      const $ = (s) => card.querySelector(s);
      const slugTrig = (s) => `zq${s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]/g, '').slice(0, 6)}`;
      const check = () => {
        const n = t.ids.length;
        $('#trn-count').textContent = `· ${n} choisie${n > 1 ? 's' : ''} (${tr.min} au moins, ${tr.max} au plus)`;
        card.querySelectorAll('[data-trn-pick]').forEach((b) => { const k = t.ids.indexOf(b.dataset.trnPick); b.style.outline = k >= 0 ? '3px solid var(--accent, #4aa3ff)' : ''; b.style.opacity = k >= 0 || n < tr.max ? '1' : '0.45'; });
        const why = !tr.modelePresent ? 'Modèle d’entraînement absent.' : !t.titre.trim() ? 'Donne un nom.' : !/^[\p{L}\p{N}_-]{2,30}$/u.test(t.declencheur) ? 'Mot déclencheur : un seul mot, 2 lettres au moins.' : n < tr.min ? `Choisis encore ${tr.min - n} image${tr.min - n > 1 ? 's' : ''}.` : '';
        $('#trn-go').disabled = Boolean(why);
        $('#trn-why').textContent = why;
      };
      const drawLegendes = () => {
        $('#trn-legendes').innerHTML = t.ids.map((id) => { const x = all.find((y) => y.id === id); return `<div class="flex-gap" style="flex-wrap:nowrap;gap:0.5rem"><img src="${x ? imgSrc(x) : ''}" alt="" style="width:44px;height:44px;object-fit:cover;border-radius:6px;flex:none"><input data-trn-leg="${escapeHtml(id)}" maxlength="300" placeholder="ce qui change sur cette image" value="${escapeHtml(t.legendes[id] || '')}"></div>`; }).join('') || '<span class="muted" style="font-size:0.78rem">Choisis d’abord des images.</span>';
        card.querySelectorAll('[data-trn-leg]').forEach((inp) => inp.addEventListener('input', () => { t.legendes[inp.dataset.trnLeg] = inp.value; }));
      };
      $('#trn-titre').addEventListener('input', (e) => { t.titre = e.target.value; if (!t.declencheurManuel) { t.declencheur = t.titre.trim() ? slugTrig(t.titre) : ''; $('#trn-trig').value = t.declencheur; } check(); });
      $('#trn-trig').addEventListener('input', (e) => { t.declencheur = e.target.value.trim(); t.declencheurManuel = true; check(); });
      card.querySelectorAll('[data-trn-type]').forEach((b) => b.addEventListener('click', () => {
        t.type = b.dataset.trnType;
        card.querySelectorAll('[data-trn-type]').forEach((o) => { o.classList.toggle('selected', o === b); o.setAttribute('aria-checked', String(o === b)); });
        $('#trn-tip').textContent = tips[t.type];
      }));
      card.querySelectorAll('[data-trn-reglage]').forEach((b) => b.addEventListener('click', () => {
        t.reglage = b.dataset.trnReglage;
        card.querySelectorAll('[data-trn-reglage]').forEach((o) => { o.classList.toggle('selected', o === b); o.setAttribute('aria-checked', String(o === b)); });
      }));
      card.querySelectorAll('[data-trn-pick]').forEach((b) => b.addEventListener('click', () => {
        const id = b.dataset.trnPick;
        const k = t.ids.indexOf(id);
        if (k >= 0) t.ids.splice(k, 1);
        else if (t.ids.length < tr.max) t.ids.push(id);
        drawLegendes();
        check();
      }));
      card.querySelectorAll('[data-trn-del]').forEach((b) => b.addEventListener('click', async () => {
        if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Confirmer la suppression'; return; }
        try { await api.deleteLora(b.dataset.trnDel); notify('LoRA supprimée.', 'ok'); close(); await load(); } catch (err) { notify(err.message, 'err'); }
      }));
      const go = async (remplacer = false) => {
        $('#trn-go').disabled = true;
        try {
          await api.trainLora({ titre: t.titre.trim(), declencheur: t.declencheur, type: t.type, reglage: t.reglage, images: t.ids.map((id) => ({ id, legende: t.legendes[id] || '' })), legendesAuto: t.legendesAuto !== false, ...(remplacer ? { remplacer: true } : {}) });
          st.lastTrain = { ...t, ids: [...t.ids], legendes: { ...t.legendes } };
          st.train = null;
          close();
          notify('Entraînement lancé : tu peux suivre sa progression au-dessus du bouton « Créer ».', 'ok');
          await load();
        } catch (err) {
          if (err.code === 'lora-exists' && !remplacer) {
            $('#trn-why').innerHTML = `${escapeHtml(err.message)} <button class="btn btn-amber btn-sm" type="button" id="trn-replace">Remplacer</button>`;
            $('#trn-replace').addEventListener('click', () => go(true));
          } else notify(err.message, 'err');
          $('#trn-go').disabled = false;
        }
      };
      $('#trn-go').addEventListener('click', () => go(false));
      $('#trn-auto')?.addEventListener('change', (e) => { t.legendesAuto = e.target.checked; });
      $('#trn-last')?.addEventListener('click', () => { st.train = { ...last, ids: [...last.ids], legendes: { ...last.legendes } }; close(); openTraining(); });
      drawLegendes();
      check();
    });
  }

  function openImage(id) {
    // 1.17.1 (audit B11.1) : une préférée plus ancienne que les 60 dernières images s'ouvre aussi.
    const img = st.data?.images.find((x) => x.id === id) || st.data?.favoris?.find((x) => x.id === id);
    if (!img) return;
    const targets = ctx.state.projects.filter((p) => projectNodeId(p) === 'local' && p.editPolicy !== 'none');
    // Outils présents sur ce PC seulement (les modèles d'images ne sont pas fournis avec NEXUS).
    const outils = st.data?.outils;
    const tool = (id) => (!outils || outils[id] ? '' : 'hidden');
    const anyTool = !outils || Object.values(outils).some(Boolean) || (st.data.agrandisseurs || []).length > 0;
    ctx.openModal(`
      <div class="card-header">
        <h2 class="card-title">${img.importee ? 'Image importée' : `Image${img.graine === null ? '' : ` · graine ${img.graine}`}`}</h2>
        <button class="btn btn-ghost btn-sm" type="button" data-close-modal>Fermer</button>
      </div>
      ${img.masquee ? `<div class="imgm-veil" id="imgm-veil">
        <span class="icon-slot" data-icon="eyeoff" style="width:28px;height:28px"></span>
        <strong>Aperçu masqué</strong>
        <span class="muted" style="font-size:0.8rem">L’image et sa description restent cachées tant que tu ne cliques pas sur « Afficher ».</span>
        <div class="flex-gap" style="flex-wrap:wrap;justify-content:center">
          <button class="btn btn-primary btn-sm" type="button" id="imgm-reveal">Afficher</button>
          <button class="btn btn-ghost btn-sm" type="button" data-imgm-hide>Remettre dans la galerie</button>
        </div>
      </div>` : ''}
      <div style="display:${img.masquee ? 'none' : 'grid'};gap:0.7rem" id="imgm-body">
        <button type="button" id="imgm-view" class="${img.transparent ? 'img-alpha' : ''}" title="Explorer l’image en grand (zoom, déplacement)" style="all:unset;cursor:zoom-in;display:block">
          <img src="${imgSrc(img)}" alt="" style="max-width:100%;max-height:60vh;display:block;margin:0 auto;border-radius:12px">
        </button>
        ${img.importee && img.prompt === 'Image importée' ? '' : `<div style="overflow-wrap:anywhere">« ${escapeHtml(img.prompt)} »</div>`}
        ${img.promptReecrit ? `<details id="imgm-rewritten"><summary class="muted" style="cursor:pointer;font-size:0.8rem">Description détaillée par Qwen3-VL avant le dessin</summary><div style="overflow-wrap:anywhere;font-size:0.85rem;margin-top:0.3rem">${escapeHtml(img.promptReecrit)}</div></details>` : ''}
        <div class="flex-gap" style="flex-wrap:wrap;font-size:0.82rem" id="imgm-where">
          <span>${img.partagee ? '<strong style="color:var(--violet)">Partagée</strong> : Claude et Gemini peuvent la lire, description comprise.' : '<strong>Privée</strong> : ni Claude ni Gemini n’y ont accès.'}</span>
          <button class="btn btn-ghost btn-sm" type="button" id="imgm-share">${img.partagee ? 'Rendre privée' : 'Partager avec mes IA'}</button>
        </div>
        ${img.retouche ? `<div style="font-size:0.85rem" id="imgm-origin"><strong>${escapeHtml(retoucheShort(img.retouche).replace(/^./, (c) => c.toUpperCase()))}</strong>${img.retouche.consigne || img.retouche.reglages?.description ? ` : « ${escapeHtml(img.retouche.consigne || img.retouche.reglages.description)} »` : ''}${img.retouche.mode === 'detailler' && img.retouche.reglages ? ` : ${escapeHtml(img.retouche.reglages.cibleTitre || '')}${Number.isFinite(img.retouche.reglages.objets) ? `, ${img.retouche.reglages.objets} objet${img.retouche.reglages.objets > 1 ? 's' : ''} repassé${img.retouche.reglages.objets > 1 ? 's' : ''}` : ''}` : ''}${img.retouche.source ? ` · à partir de ${st.data.images.some((x) => x.id === img.retouche.source) ? `<button class="btn btn-ghost btn-sm" type="button" data-imgm-source="${escapeHtml(img.retouche.source)}">l’originale</button>` : 'une image qui n’est plus dans la galerie'}` : ''}</div>` : ''}
        <div class="muted" style="font-size:0.8rem">${img.importee ? 'Importée' : 'Créée'} le ${escapeHtml(new Date(img.creeLe).toLocaleString('fr-FR'))}${img.dureeSec ? ` en ${escapeHtml(formatDuration(img.dureeSec * 1000))}` : ''} · ${img.largeur} × ${img.hauteur}${img.retouche || img.importee ? '' : ` · ${img.etapes} étapes`}${img.retouche?.references?.length ? ` · avec ${img.retouche.references.length} image${img.retouche.references.length > 1 ? 's' : ''} de référence` : ''}${(img.loras?.length ? img.loras : img.lora ? [img.lora] : []).map((x) => { const l = (st.data.loras || []).find((y) => y.fichier === x.fichier); return ` · ${l?.style ? 'style' : 'LoRA'} « ${escapeHtml(l?.titre || x.fichier.replace(/\.safetensors$/, ''))} »${x.force !== 1 ? ` (force ${String(x.force).replace('.', ',')})` : ''}`; }).join('')}${img.modele && !img.importee ? ` · ${escapeHtml(img.modele)}` : ''}</div>
        <div class="flex-gap" style="flex-wrap:wrap">
          <button class="btn btn-ghost btn-sm img-fav-btn ${img.favori ? 'on' : ''}" type="button" id="imgm-fav" aria-pressed="${img.favori}" title="Les préférées s’agrandissent ensuite toutes ensemble (« Agrandir les préférées »)">${img.favori ? '★ Préférée' : '☆ Préférée'}</button>
          <button class="btn btn-ghost btn-sm" type="button" data-imgm-hide title="${img.masquee ? 'L’image revient dans la galerie, avec son aperçu et sa description' : 'Pour montrer NEXUS sans montrer cette image : elle quitte la galerie (et les préférées) et va dans « Images masquées ». Rien n’est effacé.'}"><span class="icon-slot" data-icon="eyeoff"></span> ${img.masquee ? 'Remettre dans la galerie' : 'Masquer l’aperçu'}</button>
          <button class="btn btn-ghost btn-sm" type="button" id="imgm-big" title="Plein écran : zoom à la molette, glisser pour se déplacer, flèches pour les autres images">Voir en grand</button>
          ${img.retouche?.source ? '<button class="btn btn-ghost btn-sm" type="button" id="imgm-before" title="Maintiens le bouton (ou clique pour basculer) : l’image d’avant la retouche s’affiche à la place">◐ Avant / après</button>' : ''}
          ${img.importee ? '' : '<button class="btn btn-ghost btn-sm" type="button" id="imgm-variants" title="Même description et même format, nouvelles graines">D’autres variantes</button>'}
          ${img.importee ? '' : '<button class="btn btn-ghost btn-sm" type="button" id="imgm-edit" title="Remet sa description et sa graine dans le formulaire (l’image n’est pas touchée) : change un détail pour voir la différence">Reprendre la description</button>'}
          <button class="btn btn-ghost btn-sm" type="button" id="imgm-compose" ${tool('composer')} aria-expanded="false" title="Une nouvelle image, autre sujet, qui reprend les contours, la profondeur ou la pose de celle-ci">Même composition…</button>
          ${(st.data.moteurs || []).some((m) => m.styleImage) ? '<button class="btn btn-ghost btn-sm" type="button" id="imgm-as-style" title="Créer une nouvelle image (autre sujet) dans le style de celle-ci, avec Krea 2">Créer dans ce style</button>' : ''}
        </div>
        <div id="imgm-compose-panel" hidden><div style="display:grid;gap:0.5rem;padding:0.7rem;border:1px solid var(--border);border-radius:12px">
          <strong style="font-size:0.9rem">Même composition : une nouvelle image, bâtie sur la structure de celle-ci</strong>
          <div class="flex-gap" style="flex-wrap:wrap" role="radiogroup" aria-label="Ce qui est repris">
            <button class="choice selected" type="button" role="radio" aria-checked="true" data-compose="contours"><strong>Contours</strong><span>très fidèle : formes, objets, cadrage</span></button>
            <button class="choice" type="button" role="radio" aria-checked="false" data-compose="profondeur"><strong>Profondeur</strong><span>plus libre : silhouettes et espace</span></button>
            <button class="choice" type="button" role="radio" aria-checked="false" data-compose="pose" ${st.data.composition?.pose ? '' : 'disabled title="Demande le modèle SDPose (1,9 Go) dans comfyui\\models\\checkpoints"'}><strong>Pose</strong><span>${st.data.composition?.pose ? 'seulement la posture des personnes' : 'modèle de pose absent'}</span></button>
          </div>
          <label for="imgm-compose-text" style="font-size:0.84rem">Décris la nouvelle image</label>
          <textarea id="imgm-compose-text" rows="2" maxlength="1000" placeholder="Par exemple : un astronaute qui boit un café dans la cuisine d’un vaisseau spatial, photo."></textarea>
          <div class="flex-gap" style="flex-wrap:wrap;gap:0.4rem 1rem;font-size:0.84rem">
            <span>Suivre la composition :</span>
            <label class="flex-gap" style="font-weight:400;cursor:pointer"><input type="radio" name="imgm-compose-force" value="souple" style="width:auto"> souplement</label>
            <label class="flex-gap" style="font-weight:400;cursor:pointer"><input type="radio" name="imgm-compose-force" value="moyen" checked style="width:auto"> normalement</label>
            <label class="flex-gap" style="font-weight:400;cursor:pointer"><input type="radio" name="imgm-compose-force" value="strict" style="width:auto"> à la lettre</label>
          </div>
          <div class="flex-gap" style="flex-wrap:wrap;align-items:center">
            <button class="btn btn-primary btn-sm" type="button" id="imgm-compose-go">Créer · ~35 s</button>
            <span class="muted" style="font-size:0.76rem;line-height:1.45">Z-Image dessine ta description en suivant la structure de cette image (environ 1 Mpx, même format). Pour garder le <em>style</em> d’une image plutôt que sa structure : « Créer dans ce style ».</span>
          </div>
        </div></div>
        <div class="flex-gap img-tools" ${anyTool ? '' : 'hidden'} role="group" aria-label="Retoucher l’image (le résultat est une nouvelle image ; l’originale reste)">
          <span class="img-tools-label">Retoucher :</span>
          <button class="btn btn-ghost btn-sm" type="button" id="imgm-upscale" ${(st.data.agrandisseurs || []).length ? '' : tool('agrandir2')} aria-expanded="false" title="Une nouvelle image plus grande ; l’originale reste">Agrandir…</button>
          <button class="btn btn-ghost btn-sm" type="button" id="imgm-detail" ${tool('detailler')} aria-expanded="false" title="Retrouver tout seul les visages, les mains, les bâtiments… et les redessiner plus finement ; le reste ne bouge pas">Repasser les détails…</button>
          <button class="btn btn-ghost btn-sm" type="button" id="imgm-retouch" ${tool('modifier')} aria-expanded="false" title="Changer quelque chose dans l’image (IA Qwen, sur ce PC) ; l’originale reste">Modifier…</button>
          <button class="btn btn-ghost btn-sm" type="button" id="imgm-zone" ${tool('zone')} aria-expanded="false" title="Peindre une zone de l’image et dire quoi y dessiner ; le reste ne bouge pas d’un pixel">Retoucher une zone…</button>
          <button class="btn btn-ghost btn-sm" type="button" id="imgm-frame" ${tool('cadre')} aria-expanded="false" title="Rendre l’image plus large ou plus haute : l’IA invente la suite du décor">Agrandir le cadre…</button>
          <button class="btn btn-ghost btn-sm" type="button" id="imgm-cut" ${tool('detourer')} aria-expanded="false" title="Enlever le fond (nouvelle image en PNG transparent ; l’originale reste)">Détourer…</button>
        </div>
        <div id="imgm-upscale-panel" hidden><div style="display:grid;gap:0.45rem;padding:0.7rem;border:1px solid var(--border);border-radius:12px">
          <strong style="font-size:0.9rem">Agrandir : une nouvelle image, l’originale reste</strong>
          <div class="flex-gap" style="flex-wrap:wrap">
            ${[...(st.data.agrandisseurs || [])].sort((x, y) => (y.id === "recette:seedvr2-x2") - (x.id === "recette:seedvr2-x2")).map((a, i) => `<button class="btn ${i === 0 && a.id === "recette:seedvr2-x2" ? 'btn-primary' : 'btn-ghost'} btn-sm" type="button" data-imgm-up="${escapeHtml(a.id)}" title="${escapeHtml(a.description || '')}" ${img.largeur * img.hauteur > a.maxPixels ? 'disabled' : ''}>${escapeHtml(a.titre)}${i === 0 && a.id === "recette:seedvr2-x2" ? " (conseillé)" : ""} · ~${escapeHtml(approx(a.estimationSec))}</button>`).join('')}
            <button class="btn btn-ghost btn-sm" type="button" data-imgm-up="agrandir2" ${tool('agrandir2')} ${img.largeur * img.hauteur > 2048 * 2048 ? 'disabled' : ''}>×2 fidèle · ~15 s</button>
            <button class="btn btn-ghost btn-sm" type="button" data-imgm-up="agrandir4" ${tool('agrandir4')} ${img.largeur * img.hauteur > 2048 * 2048 ? 'disabled' : ''}>×4 fidèle · ~20 s</button>
            <button class="btn btn-ghost btn-sm" type="button" data-imgm-up="affiner" ${tool('affiner')} ${Math.max(img.largeur, img.hauteur) > 1536 ? 'disabled' : ''}>×2 affiné · ~1 min 35</button>
          </div>
          ${(st.data.agrandisseurs || []).map((a) => `<div class="muted" style="font-size:0.78rem;line-height:1.45" data-imgm-recipe-note><strong>${escapeHtml(a.titre)}</strong> : ${escapeHtml(a.description || a.modele)}${img.largeur * img.hauteur > a.maxPixels ? ` Image trop grande pour cette recette (${String((a.maxPixels / 1e6).toFixed(1)).replace('.', ',')} Mpx au plus) : prends l’originale.` : ''}</div>`).join('')}
          <div class="muted" ${tool('agrandir2')} style="font-size:0.78rem;line-height:1.45"><strong>Fidèle</strong> : rien n’est inventé, l’image est juste plus grande et plus nette (aspect un peu « peint » de près). <strong>Affiné</strong> : Z-Image repasse sur l’image agrandie ; plus lent que SeedVR2 et la peau sort plus lisse (essai du 11/12) : à garder pour les images qui ne sont pas des photos.${img.largeur * img.hauteur > 2048 * 2048 ? ' Cette image est déjà très grande : agrandis plutôt l’originale.' : ''}</div>
        </div></div>
        <div id="imgm-cut-panel" hidden><div style="display:grid;gap:0.5rem;padding:0.7rem;border:1px solid var(--border);border-radius:12px">
          <strong style="font-size:0.9rem">Détourer : garder le sujet, enlever le fond</strong>
          <div class="flex-gap" style="flex-wrap:wrap;gap:0.4rem 1rem;font-size:0.84rem">
            <span>Fond :</span>
            <label class="flex-gap" style="font-weight:400;cursor:pointer"><input type="radio" name="imgm-cut-fond" value="transparent" checked style="width:auto"> transparent (PNG)</label>
            <label class="flex-gap" style="font-weight:400;cursor:pointer"><input type="radio" name="imgm-cut-fond" value="blanc" style="width:auto"> blanc</label>
            <label class="flex-gap" style="font-weight:400;cursor:pointer"><input type="radio" name="imgm-cut-fond" value="noir" style="width:auto"> noir</label>
            <label class="flex-gap" style="font-weight:400;cursor:pointer" title="Le fond de l’image, très flouté : le sujet ressort"><input type="radio" name="imgm-cut-fond" value="flou" style="width:auto"> flou</label>
          </div>
          <label class="flex-gap" style="font-weight:400;font-size:0.84rem;cursor:pointer"><input type="checkbox" id="imgm-cut-fin" style="width:auto"> détails fins (cheveux, feuillage, objets ajourés) : un autre modèle, à essayer si le bord est grossier</label>
          <span><button class="btn btn-primary btn-sm" type="button" id="imgm-cut-go">Détourer · ~25 s</button></span>
          <span class="muted" style="font-size:0.76rem">Fait sur ce PC par BiRefNet (ComfyUI), en pleine résolution. Le sujet est reconnu tout seul ; s’il y en a plusieurs, ils sont tous gardés.</span>
        </div></div>
        <div id="imgm-zone-panel" hidden><div style="display:grid;gap:0.5rem;padding:0.7rem;border:1px solid var(--border);border-radius:12px">
          <strong style="font-size:0.9rem">Retoucher une zone : peins-la, puis dis ce qu’il faut y dessiner</strong>
          <div class="img-paint-scroll" id="imgm-paint-scroll"><div class="img-paint" id="imgm-paint"><img src="${imgSrc(img)}" alt="" draggable="false"><canvas id="imgm-paint-canvas" aria-label="Zone à retoucher : peins avec la souris ou le doigt"></canvas><span class="img-paint-cursor" id="imgm-paint-cursor" hidden></span></div></div>
          <div class="flex-gap" style="flex-wrap:wrap;gap:0.4rem 0.8rem;font-size:0.84rem;align-items:center">
            <label class="flex-gap" style="font-weight:400">Pinceau <input type="range" id="imgm-paint-size" min="8" max="160" value="48" style="width:110px"></label>
            <button class="btn btn-ghost btn-sm" type="button" id="imgm-paint-zoom" aria-pressed="false" title="Image deux fois plus grande pour peindre un petit détail (une main, un œil) ; fais défiler pour te déplacer">Loupe ×2</button>
            <button class="btn btn-ghost btn-sm" type="button" id="imgm-paint-erase" aria-pressed="false">Gomme</button>
            <button class="btn btn-ghost btn-sm" type="button" id="imgm-paint-undo">Annuler le dernier trait</button>
            <button class="btn btn-ghost btn-sm" type="button" id="imgm-paint-clear">Tout effacer</button>
          </div>
          <label class="flex-gap" style="font-weight:400;font-size:0.84rem;cursor:pointer"><input type="checkbox" id="imgm-zone-inverse" style="width:auto"> garder la zone peinte et refaire <strong>tout le reste</strong> (changer le décor autour d’un sujet)</label>
          <textarea id="imgm-zone-text" rows="2" maxlength="1000" placeholder="Ce qu’il faut dessiner dans la zone. Par exemple : un cygne blanc sur l’eau ; un chapeau de paille ; de l’herbe (pour effacer un objet)."></textarea>
          <div class="flex-gap" style="flex-wrap:wrap;align-items:center">
            <button class="btn btn-primary btn-sm" type="button" id="imgm-zone-go">Retoucher la zone · ~40 s</button>
            <span class="muted" style="font-size:0.76rem;line-height:1.45">Z-Image redessine la zone (un peu plus large que ton trait) dans le style de l’image ; en dehors, rien ne change. Pour <strong>effacer</strong> un objet, peins-le et décris ce qu’il y a derrière. Décris en anglais pour plus de précision. Pas content ? Relance : chaque essai est différent.</span>
          </div>
        </div></div>
        <div id="imgm-detail-panel" hidden><div style="display:grid;gap:0.5rem;padding:0.7rem;border:1px solid var(--border);border-radius:12px">
          <strong style="font-size:0.9rem">Repasser les détails : l’IA retrouve ce que tu choisis et le redessine plus finement</strong>
          <div class="flex-gap" style="flex-wrap:wrap" role="radiogroup" aria-label="Quoi repasser">
            ${[['visages', 'Visages'], ['mains', 'Mains'], ['personnes', 'Personnes'], ['batiments', 'Bâtiments'], ['animaux', 'Animaux'], ['libre', 'Autre chose…']].map(([k, t], i) => `<button class="choice ${i === 0 ? 'selected' : ''}" type="button" role="radio" aria-checked="${i === 0}" data-detail-cible="${k}">${t}</button>`).join('')}
          </div>
          <input type="text" id="imgm-detail-libre" maxlength="60" placeholder="Un mot, en anglais de préférence : car, tree, window, cake…" hidden>
          <div class="flex-gap" style="flex-wrap:wrap;gap:0.4rem 1rem;font-size:0.84rem">
            <span>Force :</span>
            <label class="flex-gap" style="font-weight:400;cursor:pointer"><input type="radio" name="imgm-detail-force" value="leger" style="width:auto"> légère (garde presque tout)</label>
            <label class="flex-gap" style="font-weight:400;cursor:pointer"><input type="radio" name="imgm-detail-force" value="moyen" checked style="width:auto"> moyenne</label>
            <label class="flex-gap" style="font-weight:400;cursor:pointer"><input type="radio" name="imgm-detail-force" value="fort" style="width:auto"> forte (peut changer des détails)</label>
            <label class="flex-gap" style="font-weight:400;cursor:pointer" title="Pour une main ratée (doigts en trop ou fondus) : les autres forces gardent sa forme, celle-ci la redessine entièrement"><input type="radio" name="imgm-detail-force" value="refaire" style="width:auto"> <strong>redessiner</strong> (mains abîmées)</label>
          </div>
          <div class="flex-gap" style="flex-wrap:wrap;align-items:center">
            <button class="btn btn-primary btn-sm" type="button" id="imgm-detail-go">Repasser · ~1 min</button>
            <span class="muted" style="font-size:0.76rem;line-height:1.45">Chaque objet trouvé (8 au plus, les plus grands d’abord) est agrandi, redessiné par Z-Image puis recollé : c’est ce qui rend net un petit visage lointain ou une main ratée. Plus il y en a, plus c’est long (≈ 10 à 20 s par objet).</span>
          </div>
        </div></div>
        <div id="imgm-frame-panel" hidden><div style="display:grid;gap:0.5rem;padding:0.7rem;border:1px solid var(--border);border-radius:12px">
          <strong style="font-size:0.9rem">Agrandir le cadre : l’IA invente la suite du décor</strong>
          <div class="flex-gap" style="flex-wrap:wrap">
            <button class="btn btn-ghost btn-sm" type="button" data-frame-preset="large">Paysage 16:9</button>
            <button class="btn btn-ghost btn-sm" type="button" data-frame-preset="haut">Portrait 9:16</button>
            <button class="btn btn-ghost btn-sm" type="button" data-frame-preset="carre">Carré</button>
            <button class="btn btn-ghost btn-sm" type="button" data-frame-preset="autour">Tout autour (+25 %)</button>
          </div>
          <div class="img-frame">
            <div class="img-frame-fields">
              ${['haut', 'gauche', 'droite', 'bas'].map((k) => `<label style="grid-area:${k}"><span>${k === 'haut' ? 'En haut' : k === 'bas' ? 'En bas' : k === 'gauche' ? 'À gauche' : 'À droite'}</span><span class="img-frame-in"><input type="number" min="0" max="2048" step="16" value="0" data-frame="${k}" inputmode="numeric" aria-label="Pixels à ajouter ${k === 'haut' ? 'en haut' : k === 'bas' ? 'en bas' : k === 'gauche' ? 'à gauche' : 'à droite'}"> px</span></label>`).join('')}<span class="img-frame-mid" aria-hidden="true">▣</span>
            </div>
            <div class="img-frame-preview" id="imgm-frame-preview"><div class="img-frame-new"><img src="${imgSrc(img)}" alt=""></div></div>
          </div>
          <div class="muted" style="font-size:0.82rem" id="imgm-frame-size"></div>
          <label for="imgm-frame-text" style="font-size:0.84rem">Description de toute la scène <span class="muted">(reprise de l’image, à compléter : ce qui doit apparaître sur les côtés)</span></label>
          <textarea id="imgm-frame-text" rows="2" maxlength="1000">${escapeHtml(img.importee && img.prompt === 'Image importée' ? '' : img.prompt || '')}</textarea>
          <div class="flex-gap" style="flex-wrap:wrap;align-items:center">
            <button class="btn btn-primary btn-sm" type="button" id="imgm-frame-go">Agrandir le cadre · ~40 s</button>
            <span class="muted" style="font-size:0.76rem;line-height:1.45">L’image d’origine est gardée telle quelle au milieu ; seuls les bords sont inventés (Z-Image, sur ce PC). Jusqu’à presque doubler la largeur (ou la hauteur), ça se raccorde bien ; au-delà, mieux vaut agrandir en deux fois.</span>
          </div>
        </div></div>
        <div id="imgm-retouch-panel" hidden><div style="display:grid;gap:0.45rem;padding:0.7rem;border:1px solid var(--border);border-radius:12px">
          <label for="imgm-retouch-text"><strong style="font-size:0.9rem">Modifier : ce qu’il faut changer</strong></label>
          <textarea id="imgm-retouch-text" rows="3" maxlength="1000" placeholder="Par exemple : remplace le ciel par un coucher de soleil ; écris « FERMÉ » sur l’ardoise ; rends le chat noir."></textarea>
          <div class="flex-gap" style="flex-wrap:wrap;align-items:center">
            <button class="btn btn-primary btn-sm" type="button" id="imgm-retouch-go">Lancer la modification · ~1 min 30</button>
            <span class="muted" style="font-size:0.78rem">Le reste de l’image est gardé. Une consigne précise marche mieux ; en anglais, c’est souvent encore plus fidèle.</span>
          </div>
          <div id="imgm-refs" style="display:grid;gap:0.4rem;border-top:1px solid var(--border);padding-top:0.5rem">
            <div><strong style="font-size:0.85rem">Images de référence</strong> <span class="muted" style="font-size:0.78rem">(facultatif, 2 au plus : une personne, un objet, un style à reprendre)</span></div>
            <div class="flex-gap" id="imgm-refs-chosen" style="flex-wrap:wrap"></div>
            <div class="flex-gap" style="flex-wrap:wrap">
              <button class="btn btn-ghost btn-sm" type="button" id="imgm-refs-pick" aria-expanded="false">Choisir dans la galerie</button>
              <button class="btn btn-ghost btn-sm" type="button" id="imgm-refs-import">Importer une image…</button>
              <input type="file" id="imgm-refs-file" accept="image/png,image/jpeg,image/webp,image/bmp,image/gif" hidden>
            </div>
            <div id="imgm-refs-grid" hidden><div id="imgm-refs-thumbs" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(70px,1fr));gap:6px;max-height:230px;overflow:auto"></div></div>
            <div class="muted" style="font-size:0.76rem;line-height:1.45">Pour Qwen, <strong>l’image 1</strong> est celle-ci ; tes références sont <strong>les images 2 et 3</strong>. Exemples : « mets la personne de l’image 2 à la place de celle de l’image 1 » ; « ajoute le chapeau de l’image 2 sur sa tête ». Pour mettre la personne ou l’objet de CETTE image dans un autre décor, pas besoin de référence : décris la nouvelle scène (« la même femme, assise dans un café parisien la nuit, photo réaliste »).</div>
          </div>
        </div></div>
        <div class="flex-gap" style="flex-wrap:wrap">
          ${img.importee && img.prompt === 'Image importée' ? '' : '<button class="btn btn-ghost btn-sm" type="button" id="imgm-copy-prompt">Copier la description</button>'}
          <a class="btn btn-ghost btn-sm" href="${imgSrc(img)}" download="${escapeHtml(img.id)}.png">Télécharger</a>
          <button class="btn btn-ghost btn-sm" type="button" id="imgm-delete">Supprimer</button>
        </div>
        ${targets.length ? `
        <div class="flex-gap" style="flex-wrap:wrap">
          <select id="imgm-project" aria-label="Projet" style="width:auto;max-width:100%">${targets.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join('')}</select>
          <button class="btn btn-ghost btn-sm" type="button" id="imgm-copy" title="Copie l’image dans le sous-dossier images-nexus du projet">Envoyer dans ce projet</button>
        </div>` : ''}
      </div>`, (card, close) => {
      const reuse = (seed) => {
        d.prompt = img.prompt;
        d.format = img.format || 'libre';
        d.largeur = img.largeur;
        d.hauteur = img.hauteur;
        d.etapes = img.etapes;
        d.moteur = img.recette && (st.data.moteurs || []).some((m) => m.id === `recette:${img.recette}`) ? `recette:${img.recette}` : (st.data.moteurs?.[0]?.id || 'zimage');
        const known = (f) => (st.data.loras || []).find((l) => l.fichier === f);
        const used = (img.loras && img.loras.length ? img.loras : img.lora ? [img.lora] : []).filter((x) => known(x.fichier));
        const sty = used.find((x) => known(x.fichier).style);
        const own = used.find((x) => !known(x.fichier).style);
        d.style = sty ? sty.fichier : '';
        d.styleForce = sty?.force ?? 1;
        d.lora = own ? own.fichier : '';
        d.loraForce = own?.force ?? 1;
        d.graine = seed;
        close();
        rerender();
        container.querySelector('#img-prompt')?.focus();
      };
      card.querySelector('#imgm-variants')?.addEventListener('click', () => { d.nombre = 4; reuse(''); });
      // Version 1.12.0 : retouches.
      // Un seul panneau ouvert à la fois (Agrandir, Détourer, Modifier).
      const PANELS = [['#imgm-upscale', '#imgm-upscale-panel'], ['#imgm-cut', '#imgm-cut-panel'], ['#imgm-retouch', '#imgm-retouch-panel'], ['#imgm-zone', '#imgm-zone-panel'], ['#imgm-frame', '#imgm-frame-panel'], ['#imgm-detail', '#imgm-detail-panel'], ['#imgm-compose', '#imgm-compose-panel']];
      for (const [btnSel, panelSel] of PANELS) card.querySelector(btnSel)?.addEventListener('click', () => {
        const panel = card.querySelector(panelSel);
        const open = panel.hidden;
        for (const [b, p] of PANELS) { card.querySelector(p).hidden = true; card.querySelector(b)?.setAttribute('aria-expanded', 'false'); }
        panel.hidden = !open;
        card.querySelector(btnSel).setAttribute('aria-expanded', String(open));
        if (open && panelSel !== '#imgm-zone-panel') panel.querySelector('textarea')?.focus();
        if (open && panelSel === '#imgm-zone-panel') painter.fit();
      });
      const retouch = async (btn, payload) => {
        // Carte prise : la raison, puis un second clic pour « Lancer quand même ».
        const force = btn.dataset.force === '1';
        btn.disabled = true;
        try {
          await api.retoucheImage(img.id, { ...payload, force });
          notify('Retouche lancée : la nouvelle image arrivera en tête de la galerie ; l’originale reste.', 'ok');
          close();
          load();
        } catch (err) {
          btn.disabled = false;
          if (gone(err, close)) return;
          if (err.code === 'gpu-busy' && !force && (err.reasons || []).length && !/IA locale en cours|Travail de fond/.test((err.reasons || []).join(' '))) {
            btn.dataset.force = '1';
            btn.textContent = 'Lancer quand même';
            btn.classList.add('btn-amber');
            notify(`La carte graphique semble prise : ${(err.reasons || [err.message]).join(' ')}`, 'info');
            return;
          }
          notify(err.message, 'err');
        }
      };
      card.querySelectorAll('[data-imgm-up]').forEach((b) => b.addEventListener('click', () => retouch(b, { type: b.dataset.imgmUp })));
      // Version 1.16.0 : retoucher une zone (pinceau) et agrandir le cadre.
      const painter = setupPainter(card, img);
      card.querySelector('#imgm-zone-go')?.addEventListener('click', (e) => {
        const description = card.querySelector('#imgm-zone-text').value.trim();
        if (!painter.hasPaint()) { notify('Peins d’abord la zone à retoucher sur l’image.', 'info'); return; }
        if (!description) { notify('Écris ce qu’il faut dessiner dans la zone.', 'info'); card.querySelector('#imgm-zone-text').focus(); return; }
        retouch(e.currentTarget, { type: 'zone', masque: painter.maskDataUrl(), description, inverse: card.querySelector('#imgm-zone-inverse').checked });
      });
      let composeMode = 'contours';
      card.querySelectorAll('[data-compose]').forEach((b) => b.addEventListener('click', () => {
        composeMode = b.dataset.compose;
        card.querySelectorAll('[data-compose]').forEach((x) => { x.classList.toggle('selected', x === b); x.setAttribute('aria-checked', String(x === b)); });
      }));
      card.querySelector('#imgm-compose-go')?.addEventListener('click', (e) => {
        const description = card.querySelector('#imgm-compose-text').value.trim();
        if (!description) { notify('Décris la nouvelle image : la composition vient de celle-ci, le reste de ta description.', 'info'); card.querySelector('#imgm-compose-text').focus(); return; }
        retouch(e.currentTarget, { type: 'composer', controle: composeMode, description, intensite: card.querySelector('input[name="imgm-compose-force"]:checked')?.value || 'moyen' });
      });
      let detailCible = 'visages';
      card.querySelectorAll('[data-detail-cible]').forEach((b) => b.addEventListener('click', () => {
        detailCible = b.dataset.detailCible;
        card.querySelectorAll('[data-detail-cible]').forEach((x) => { x.classList.toggle('selected', x === b); x.setAttribute('aria-checked', String(x === b)); });
        const libre = card.querySelector('#imgm-detail-libre');
        libre.hidden = detailCible !== 'libre';
        if (!libre.hidden) libre.focus();
      }));
      card.querySelector('#imgm-detail-go')?.addEventListener('click', (e) => {
        const libre = card.querySelector('#imgm-detail-libre').value.trim();
        if (detailCible === 'libre' && !libre) { notify('Écris ce qu’il faut repasser (un mot suffit).', 'info'); card.querySelector('#imgm-detail-libre').focus(); return; }
        retouch(e.currentTarget, { type: 'detailler', ...(detailCible === 'libre' ? { cibleLibre: libre } : { cible: detailCible }), intensite: card.querySelector('input[name="imgm-detail-force"]:checked')?.value || 'moyen' });
      });
      const frame = { haut: 0, gauche: 0, droite: 0, bas: 0 };
      const frameShow = () => {
        const W = img.largeur + frame.gauche + frame.droite;
        const H = img.hauteur + frame.haut + frame.bas;
        for (const k of Object.keys(frame)) card.querySelector(`[data-frame="${k}"]`).value = frame[k];
        const inner = card.querySelector('#imgm-frame-preview .img-frame-new');
        const box = card.querySelector('#imgm-frame-preview');
        const s = Math.min(box.clientWidth / W, 150 / H) || 0;
        inner.style.width = `${Math.round(W * s)}px`;
        inner.style.height = `${Math.round(H * s)}px`;
        const pic = inner.querySelector('img');
        pic.style.left = `${Math.round(frame.gauche * s)}px`;
        pic.style.top = `${Math.round(frame.haut * s)}px`;
        pic.style.width = `${Math.round(img.largeur * s)}px`;
        pic.style.height = `${Math.round(img.hauteur * s)}px`;
        const big = W * H > 4096 * 4096;
        const far = frame.gauche + frame.droite > img.largeur * 1.05 || frame.haut + frame.bas > img.hauteur * 1.05;
        card.querySelector('#imgm-frame-size').textContent = W === img.largeur && H === img.hauteur ? 'Choisis un format ci-dessus, ou combien ajouter de chaque côté.' : `Résultat : ${W} × ${H} px (avant : ${img.largeur} × ${img.hauteur}).${big ? ' Trop grand : 16 Mpx au plus.' : far ? ' Beaucoup de décor à inventer : le résultat sera moins sûr.' : ''}`;
        card.querySelector('#imgm-frame-go').disabled = big || (W === img.largeur && H === img.hauteur);
      };
      const clampSide = (v) => Math.max(0, Math.min(2048, Math.round((Number(v) || 0) / 16) * 16));
      card.querySelectorAll('[data-frame]').forEach((inp) => inp.addEventListener('input', () => { frame[inp.dataset.frame] = clampSide(inp.value); frameShow(); }));
      card.querySelectorAll('[data-frame-preset]').forEach((b) => b.addEventListener('click', () => {
        const w = img.largeur, h = img.hauteur;
        const split = (total) => [clampSide(total / 2), clampSide(total - clampSide(total / 2))];
        Object.assign(frame, { haut: 0, gauche: 0, droite: 0, bas: 0 });
        const p = b.dataset.framePreset;
        if (p === 'autour') { const a = clampSide(w * 0.125), c = clampSide(h * 0.125); Object.assign(frame, { gauche: a, droite: a, haut: c, bas: c }); }
        const wide = (r) => { if (w / h < r) [frame.gauche, frame.droite] = split(h * r - w); else [frame.haut, frame.bas] = split(w / r - h); };
        if (p === 'large') wide(16 / 9);
        if (p === 'haut') wide(9 / 16);
        if (p === 'carre') wide(1);
        frameShow();
      }));
      card.querySelector('#imgm-frame')?.addEventListener('click', () => requestAnimationFrame(frameShow));
      card.querySelector('#imgm-frame-go')?.addEventListener('click', (e) => {
        const description = card.querySelector('#imgm-frame-text').value.trim();
        if (!description) { notify('Décris la scène : sans description, les bords restent gris.', 'info'); card.querySelector('#imgm-frame-text').focus(); return; }
        retouch(e.currentTarget, { type: 'cadre', description, ...frame });
      });
      card.querySelector('#imgm-cut-go')?.addEventListener('click', (e) => retouch(e.currentTarget, { type: 'detourer', fond: card.querySelector('input[name="imgm-cut-fond"]:checked')?.value || 'transparent', precision: card.querySelector('#imgm-cut-fin').checked ? 'fin' : 'normal' }));
      // Version 1.14.0 : visionneuse et images de référence.
      // 1.18.0 : image masquée : on l'affiche seulement sur demande, et seule (les flèches ne passent pas aux autres).
      card.querySelector('#imgm-reveal')?.addEventListener('click', () => {
        card.querySelector('#imgm-veil').remove();
        card.querySelector('#imgm-body').style.display = 'grid';
      });
      card.querySelectorAll('[data-imgm-hide]').forEach((b) => b.addEventListener('click', async () => {
        const want = !img.masquee;
        try {
          await api.hideImage(img.id, want);
          notify(want ? 'Aperçu masqué : l’image n’apparaît plus dans la galerie. Elle est dans « Images masquées » (menu à droite de la recherche).' : 'Image remise dans la galerie.', 'ok');
          close();
          load();
        } catch (err) {
          if (!gone(err, close)) notify(err.message, 'err');
        }
      }));
      const viewHere = () => {
        const list = img.masquee ? [img] : st.onlyFav ? (st.data.favoris || []) : st.data.images;
        openViewer(list, Math.max(0, list.findIndex((x) => x.id === img.id)), { onFavorite: (id, v) => st.toggleFavorite(id, v) });
      };
      card.querySelector('#imgm-view').addEventListener('click', viewHere);
      card.querySelector('#imgm-as-style')?.addEventListener('click', () => {
        const eng = (st.data.moteurs || []).find((m) => m.styleImage);
        d.moteur = eng.id;
        d.styleImage = img.id;
        d.style = '';
        if (d.format === 'libre') d.format = 'carre';
        close();
        rerender();
        notify('Décris maintenant le sujet : il sera dessiné dans le style de cette image.', 'info');
        const p = container.querySelector('#img-prompt');
        p?.focus();
        p?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
      card.querySelector('#imgm-fav').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const v = await st.toggleFavorite(img.id);
        if (typeof v !== 'boolean') return;
        btn.textContent = v ? '★ Préférée' : '☆ Préférée';
        btn.classList.toggle('on', v);
        btn.setAttribute('aria-pressed', String(v));
      });
      card.querySelector('#imgm-big').addEventListener('click', viewHere);
      // 1.17.3 (audit E1.3) : avant / après sur place : appui long = montre l'originale tant qu'on tient ; clic = bascule.
      const beforeBtn = card.querySelector('#imgm-before');
      if (beforeBtn) {
        const pic = card.querySelector('#imgm-view img');
        const afterUrl = pic.getAttribute('src');
        const beforeUrl = imgSrc({ id: img.retouche.source });
        let shown = false;
        let downAt = 0;
        const set = (on) => {
          shown = on;
          pic.setAttribute('src', on ? beforeUrl : afterUrl);
          beforeBtn.classList.toggle('on', on);
          beforeBtn.setAttribute('aria-pressed', String(on));
          beforeBtn.textContent = on ? '◑ Avant (l’originale)' : '◐ Avant / après';
        };
        pic.addEventListener('error', () => { if (shown) { set(false); notify('L’image d’avant la retouche n’est plus dans la galerie.', 'info'); } });
        beforeBtn.addEventListener('pointerdown', () => { downAt = Date.now(); set(!shown); });
        beforeBtn.addEventListener('pointerup', () => { if (downAt && Date.now() - downAt > 350) set(false); downAt = 0; });
        beforeBtn.addEventListener('pointerleave', () => { if (downAt && Date.now() - downAt > 350) set(false); downAt = 0; });
        beforeBtn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); set(!shown); } });
      }
      const chosen = [];
      const goBtn = card.querySelector('#imgm-retouch-go');
      const refGrid = card.querySelector('#imgm-refs-grid');
      const thumb = (id, size) => { const it = st.data.images.find((x) => x.id === id) || { id }; return `<img src="${imgSrc(it)}" alt="" loading="lazy" style="width:${size}px;height:${size}px;object-fit:cover;border-radius:8px;display:block">`; };
      const drawRefs = () => {
        card.querySelector('#imgm-refs-chosen').innerHTML = chosen.map((id, k) => `
          <span class="flex-gap" style="gap:0.3rem;border:1px solid var(--border);border-radius:10px;padding:0.2rem 0.35rem 0.2rem 0.2rem">${thumb(id, 46)}<span style="font-size:0.78rem">image ${k + 2}</span><button class="btn btn-ghost btn-sm" type="button" data-ref-remove="${escapeHtml(id)}" title="Retirer cette référence" aria-label="Retirer cette référence">×</button></span>`).join('') || '<span class="muted" style="font-size:0.78rem">Aucune.</span>';
        card.querySelectorAll('[data-ref-remove]').forEach((b) => b.addEventListener('click', () => { chosen.splice(chosen.indexOf(b.dataset.refRemove), 1); drawRefs(); }));
        refGrid.querySelectorAll('[data-ref-pick]').forEach((b) => { b.style.outline = chosen.includes(b.dataset.refPick) ? '3px solid var(--accent, #4aa3ff)' : ''; });
        goBtn.textContent = `Lancer la modification · ~${chosen.length ? `${2 + (chosen.length > 1 ? 1 : 0)} min` : '1 min 30'}`;
      };
      const toggleRef = (id) => {
        if (chosen.includes(id)) chosen.splice(chosen.indexOf(id), 1);
        else if (chosen.length >= 2) return notify('2 images de référence au plus : retires-en une d’abord.', 'info');
        else chosen.push(id);
        drawRefs();
      };
      card.querySelector('#imgm-refs-pick').addEventListener('click', (e) => {
        const open = refGrid.hidden;
        refGrid.hidden = !open;
        e.currentTarget.setAttribute('aria-expanded', String(open));
        if (open) {
          const others = st.data.images.filter((x) => x.id !== img.id);
          refGrid.firstElementChild.innerHTML = others.length ? others.map((x) => `<button type="button" data-ref-pick="${escapeHtml(x.id)}" title="${escapeHtml(x.prompt.slice(0, 100))}" style="all:unset;cursor:pointer;border-radius:8px">${thumb(x.id, 70)}</button>`).join('') : '<span class="muted" style="font-size:0.78rem">Pas d’autre image dans la galerie : importe-en une.</span>';
          refGrid.querySelectorAll('[data-ref-pick]').forEach((b) => b.addEventListener('click', () => toggleRef(b.dataset.refPick)));
          drawRefs();
        }
      });
      card.querySelector('#imgm-refs-import').addEventListener('click', () => card.querySelector('#imgm-refs-file').click());
      card.querySelector('#imgm-refs-file').addEventListener('change', async (e) => {
        const files = [...e.target.files];
        e.target.value = '';
        const ids = await importFiles(files);
        for (const id of ids) if (chosen.length < 2 && !chosen.includes(id)) chosen.push(id);
        drawRefs();
      });
      drawRefs();
      goBtn.addEventListener('click', (e) => {
        const text = card.querySelector('#imgm-retouch-text').value.trim();
        if (!text) {
          notify('Écris d’abord ce qu’il faut changer.', 'info');
          card.querySelector('#imgm-retouch-text').focus();
          return;
        }
        retouch(e.currentTarget, { type: 'modifier', consigne: text, ...(chosen.length ? { references: [...chosen] } : {}) });
      });
      card.querySelector('[data-imgm-source]')?.addEventListener('click', (e) => {
        const src = e.currentTarget.dataset.imgmSource;
        close();
        openImage(src);
      });
      card.querySelector('#imgm-edit')?.addEventListener('click', () => { d.nombre = 1; reuse(img.graine === null ? '' : String(img.graine)); });
      card.querySelector('#imgm-copy-prompt')?.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(img.prompt);
          notify('Description copiée.', 'ok');
        } catch {
          notify('Le navigateur a refusé de copier : sélectionne le texte à la main.', 'err');
        }
      });
      card.querySelector('#imgm-share').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        // Partager demande une confirmation ; rendre privée se fait tout de suite.
        if (!img.partagee && btn.dataset.armed !== '1') {
          btn.dataset.armed = '1';
          btn.textContent = 'Confirmer : Claude et Gemini pourront la lire';
          btn.classList.add('btn-amber');
          return;
        }
        try {
          await api.shareImage(img.id, !img.partagee);
          notify(img.partagee ? 'Image rendue privée (dossier privé).' : 'Image partagée avec tes IA (dossier partagé).', 'ok');
          close();
          load();
        } catch (err) {
          if (!gone(err, close)) notify(err.message, 'err');
        }
      });
      card.querySelector('#imgm-delete').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        if (btn.dataset.armed !== '1') {
          btn.dataset.armed = '1';
          btn.textContent = 'Confirmer : mettre à la corbeille';
          btn.classList.add('btn-danger');
          return;
        }
        try {
          await api.deleteImage(img.id);
          notify('Image déplacée dans la corbeille du dossier des images (rien n’est détruit).', 'info');
          close();
          load();
        } catch (err) {
          if (!gone(err, close)) notify(err.message, 'err');
        }
      });
      card.querySelector('#imgm-copy')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const projectId = card.querySelector('#imgm-project').value;
        const name = targets.find((p) => p.id === projectId)?.name || '';
        if (btn.dataset.armed !== projectId) {
          btn.dataset.armed = projectId;
          btn.textContent = `Confirmer la copie dans « ${name} »`;
          return;
        }
        try {
          const res = await api.copyImage(img.id, projectId);
          notify(`Copiée : ${res.path}`, 'ok');
          btn.textContent = 'Copiée';
          btn.disabled = true;
        } catch (err) {
          if (!gone(err, close)) notify(err.message, 'err');
        }
      });
    });
  }
}
