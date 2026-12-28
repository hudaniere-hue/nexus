// Une zone se rapporte à l’image entière (même zoomée), ou à la fenêtre du
// visuel HTML. La page isolée reste opaque, y compris son défilement interne.
const actifs = new WeakMap();
const borner = n => Math.min(1, Math.max(0, n));
const pourcent = n => `${+(100 * n).toFixed(5)}%`;

export function zoneValide(zone) {
  if (!zone) return false;
  const { x, y, w, h } = zone;
  return [x, y, w, h].every(Number.isFinite) && x >= 0 && y >= 0 && w > 0 && h > 0
    && x + w <= 1.000001 && y + h <= 1.000001;
}

export function styleZone({ x, y, w, h }) {
  return `left:${pourcent(x)};top:${pourcent(y)};width:${pourcent(w)};height:${pourcent(h)}`;
}

export function rectangle(a, b) {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x, b.x) - x, h: Math.max(a.y, b.y) - y };
}

function installer(stage, zone, callback) {
  actifs.get(stage)?.();
  const cible = stage.querySelector('img.ap-media-img, iframe.ap-iframe');
  if (!cible || (!callback && !zoneValide(zone))) {
    callback?.(null);
    return () => {};
  }
  const media = cible.closest('[data-ap-media-stage]');
  const avant = document.activeElement;
  const vie = new AbortController();
  const { signal } = vie;
  const relatif = getComputedStyle(stage).position === 'static';
  if (relatif) stage.classList.add('lr-repere');
  const calque = document.createElement('div');
  calque.className = 'lr-calque';
  calque.innerHTML = '<div class="lr-fenetre"><div class="lr-surface"><div class="lr-zone"></div></div></div>';
  const fenetre = calque.querySelector('.lr-fenetre');
  const surface = calque.querySelector('.lr-surface');
  const selection = calque.querySelector('.lr-zone');
  stage.append(calque);
  let pointeur = null, origine, statut;

  function dessiner() {
    selection.style.cssText = styleZone(zone);
    if (statut && pointeur === null) {
      statut.textContent = `Gauche ${pourcent(zone.x)}, haut ${pourcent(zone.y)}, largeur ${pourcent(zone.w)}, hauteur ${pourcent(zone.h)}.`;
    }
  }

  function situer() {
    const cadre = calque.getBoundingClientRect();
    const vue = (media || cible).getBoundingClientRect();
    const r = cible.getBoundingClientRect();
    Object.assign(fenetre.style, {
      left: `${vue.left - cadre.left}px`, top: `${vue.top - cadre.top}px`,
      width: `${media?.clientWidth || vue.width}px`, height: `${media?.clientHeight || vue.height}px`,
    });
    Object.assign(surface.style, {
      left: `${r.left - vue.left}px`, top: `${r.top - vue.top}px`, width: `${r.width}px`, height: `${r.height}px`,
    });
    if (!zone) {
      zone = { x: .35, y: .4, w: .3, h: .2 };
      if (media && r.width && r.height) {
        zone.w *= Math.min(1, vue.width / r.width);
        zone.h *= Math.min(1, vue.height / r.height);
        zone.x = Math.min(1 - zone.w, borner((vue.left + vue.width / 2 - r.left) / r.width - zone.w / 2));
        zone.y = Math.min(1 - zone.h, borner((vue.top + vue.height / 2 - r.top) / r.height - zone.h / 2));
      }
    }
    dessiner();
  }

  function recentrer() {
    if (!media) return;
    const vue = media.getBoundingClientRect(), r = cible.getBoundingClientRect();
    const x = r.left + (zone.x + zone.w / 2) * r.width;
    const y = r.top + (zone.y + zone.h / 2) * r.height;
    if (x < vue.left || x > vue.right) media.scrollLeft += x - vue.left - vue.width / 2;
    if (y < vue.top || y > vue.bottom) media.scrollTop += y - vue.top - vue.height / 2;
    situer();
  }

  const observation = new ResizeObserver(situer);
  for (const element of [stage, cible, media].filter(Boolean)) observation.observe(element);
  media?.addEventListener('scroll', situer, { signal, passive: true });
  cible.addEventListener('load', () => { situer(); recentrer(); }, { signal });
  situer();

  function terminer(resultat) {
    if (signal.aborted) return;
    const rendreFocus = calque.contains(document.activeElement);
    vie.abort();
    observation.disconnect();
    calque.remove();
    if (relatif) stage.classList.remove('lr-repere');
    actifs.delete(stage);
    if (rendreFocus && avant?.isConnected) avant.focus({ preventScroll: true });
    callback?.(resultat);
  }
  const annuler = () => terminer(null);
  actifs.set(stage, annuler);
  if (!callback) {
    calque.setAttribute('role', 'img');
    calque.setAttribute('aria-label', 'Zone annotée');
    recentrer();
    return annuler;
  }

  const aide = 'Trace une zone ou déplace-la avec les flèches. Maj + flèches pour redimensionner. Entrée pour valider, Échap pour annuler.';
  calque.classList.add('lr-selection');
  surface.tabIndex = 0;
  surface.setAttribute('role', 'application');
  surface.setAttribute('aria-label', aide);
  calque.insertAdjacentHTML('beforeend', `<div class="lr-aide"><span>${aide}</span><button type="button" class="ap-icon-btn">Annuler</button></div><output class="lr-lecteur"></output>`);
  statut = calque.querySelector('output');
  calque.querySelector('button').addEventListener('click', annuler, { signal });
  dessiner();
  surface.focus({ preventScroll: true });

  const point = e => {
    const r = cible.getBoundingClientRect();
    return { x: borner((e.clientX - r.left) / r.width), y: borner((e.clientY - r.top) / r.height) };
  };
  surface.addEventListener('pointerdown', e => {
    if (pointeur !== null || e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    surface.focus({ preventScroll: true });
    surface.setPointerCapture(e.pointerId);
    pointeur = e.pointerId;
    origine = point(e);
    zone = rectangle(origine, origine);
    calque.classList.add('lr-trace');
    dessiner();
  }, { signal });
  surface.addEventListener('pointermove', e => {
    if (pointeur !== e.pointerId) return;
    zone = rectangle(origine, point(e));
    dessiner();
  }, { signal });
  surface.addEventListener('pointerup', e => {
    if (pointeur !== e.pointerId) return;
    pointeur = null;
    const choix = rectangle(origine, point(e));
    const r = cible.getBoundingClientRect();
    terminer(zoneValide(choix) && choix.w * r.width >= 2 && choix.h * r.height >= 2 ? choix : null);
  }, { signal });
  for (const evenement of ['pointercancel', 'lostpointercapture']) {
    surface.addEventListener(evenement, e => { if (pointeur === e.pointerId) annuler(); }, { signal });
  }
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      annuler();
    }
  }, { signal, capture: true });
  surface.addEventListener('keydown', e => {
    if (pointeur !== null || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      terminer(zone);
      return;
    }
    const sens = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!sens) return;
    e.preventDefault();
    e.stopPropagation();
    const [dx, dy] = sens.map(n => n * .01);
    if (e.shiftKey) {
      zone.w = Math.min(1 - zone.x, Math.max(.01, zone.w + dx));
      zone.h = Math.min(1 - zone.y, Math.max(.01, zone.h + dy));
    } else {
      zone.x = Math.min(1 - zone.w, borner(zone.x + dx));
      zone.y = Math.min(1 - zone.h, borner(zone.y + dy));
    }
    dessiner();
    recentrer();
  }, { signal });
  return annuler;
}

export function activerZone(stage, callback) {
  return installer(stage, null, callback);
}

export function montrerZone(stage, zone) {
  return installer(stage, zone);
}
