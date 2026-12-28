/**
 * Remplace les résultats dès la saisie. Seule la recherche la plus récente
 * peut les repeupler ou ouvrir une note, même après un changement de coffre.
 */
export function bindNoteSearch(input, scope, list, { read, render, remember, onError }) {
  let generation = 0;
  let timer;
  list.setAttribute('aria-live', 'polite');
  const start = (delay = 0, open = false) => {
    clearTimeout(timer);
    const pass = ++generation;
    const value = input.value;
    const dialog = input.closest('dialog');
    const current = () => input.isConnected && list.isConnected && (!dialog || dialog.open)
      && generation === pass && input.value === value;
    remember?.(value);
    list.textContent = 'Recherche en cours…';
    list.setAttribute('aria-busy', 'true');
    const run = async () => {
      if (!current()) return;
      try {
        const rows = await read(value);
        if (!current()) return;
        render(rows);
        list.removeAttribute('aria-busy');
        if (open && document.activeElement === input) list.querySelector('.nv-result')?.click();
      } catch (error) {
        if (!current()) return;
        list.textContent = error.message || 'Recherche impossible.';
        list.removeAttribute('aria-busy');
        onError?.(error);
      }
    };
    if (delay) timer = setTimeout(run, delay);
    else run();
  };
  input.oninput = () => start(130);
  scope.onchange = () => start();
  input.onkeydown = (event) => {
    if (event.key !== 'Enter' || event.isComposing || event.repeat) return;
    event.preventDefault();
    start(0, true);
  };
  start();
}
