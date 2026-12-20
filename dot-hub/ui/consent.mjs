// Chromium interdit window.confirm dans un cadre d'une autre origine.
export async function ask(message) {
  if (window === window.top) return window.confirm(message);
  const dialog = document.createElement('dialog');
  dialog.className = 'dialog-body';
  const text = document.createElement('p');
  text.textContent = message;
  dialog.setAttribute('aria-label', 'Confirmation');
  dialog.append(text);
  for (const [label, value] of [
    ['Annuler', 'no'],
    ['Confirmer', 'yes'],
  ]) {
    const button = document.createElement('button');
    button.textContent = label;
    button.onclick = () => dialog.close(value);
    dialog.append(button);
  }
  document.body.append(dialog);
  try {
    const answer = new Promise((resolve) => {
      dialog.onclose = () => resolve(dialog.returnValue === 'yes');
    });
    dialog.showModal();
    return await answer;
  } finally {
    dialog.remove();
  }
}
