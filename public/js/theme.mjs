/**
 * Thème clair ou sombre (version 1.20.0). Au premier lancement : celui de Windows ; ensuite, ton dernier choix.
 * index.html pose déjà le thème avant l'affichage (pas d'éclair blanc) ; ici : les boutons, et le message à T3.
 */
const CLE = 'nexus.theme';
const ecouteurs = new Set();

export function theme() {
  return document.documentElement.dataset.theme === 'clair' ? 'clair' : 'sombre';
}

function poser(valeur) {
  const racine = document.documentElement;
  racine.classList.add('theme-change');
  racine.dataset.theme = valeur;
  setTimeout(() => racine.classList.remove('theme-change'), 60);
  document.querySelectorAll('[data-theme-set]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.themeSet === valeur)));
  const bascule = document.getElementById('t3-theme-btn');
  if (bascule) bascule.title = valeur === 'clair' ? 'Passer en sombre (NEXUS et T3)' : 'Passer en clair (NEXUS et T3)';
  ecouteurs.forEach((f) => f(valeur));
}

export function changerTheme(valeur) {
  const v = valeur === 'clair' ? 'clair' : 'sombre';
  try { localStorage.setItem(CLE, v); } catch { /* navigation privée : le choix dure le temps de la page */ }
  poser(v);
}

/** Bouton clair ou sombre de la page détachée (apercu.html). */
export const basculerTheme = () => changerTheme(theme() === 'clair' ? 'sombre' : 'clair');

/** Prévenu à chaque changement de thème (l'Atelier T3 s'en sert). */
export function surTheme(f) {
  ecouteurs.add(f);
}

export function demarrerTheme() {
  document.querySelectorAll('[data-theme-set]').forEach((b) => b.addEventListener('click', () => changerTheme(b.dataset.themeSet)));
  document.getElementById('t3-theme-btn')?.addEventListener('click', () => changerTheme(theme() === 'clair' ? 'sombre' : 'clair'));
  // Un autre onglet NEXUS a changé de thème : celui-ci suit.
  window.addEventListener('storage', (e) => { if (e.key === CLE && e.newValue) poser(e.newValue === 'clair' ? 'clair' : 'sombre'); });
  poser(theme());
}
