(() => {
  const parents = ['http://127.0.0.1:4242', 'http://localhost:4242'];
  if (
    self === top ||
    parent !== top ||
    location.hostname !== 'localhost' ||
    (location.pathname !== '/' && !/^\/c\/[a-f0-9-]{36}$/i.test(location.pathname)) ||
    !location.port ||
    !parents.includes(location.ancestorOrigins?.[0])
  )
    return;
  let channel,
    operation = 0,
    last = 0;
  const labels = {
    start: /^Start voice mode$/i,
    end: /^(End voice mode|End voice call|End call|Hang up|Stop voice mode|Exit voice mode)$/i,
    mute: /^Mute (?:voice )?mic(?:rophone)?(?: in voice mode)?$/i,
    unmute: /^Unmute (?:voice )?mic(?:rophone)?(?: in voice mode)?$/i,
    local: /^Where the agent runs, current: This Computer$/i,
    project: /^Select project, current: No Project$/i,
    memo: /^Record voice memo$/i,
  };
  // Le volet parent peut être réduit. Examiner uniquement les contrôles du Hub.
  function enabled(el) {
    if (el.disabled || el.closest('[inert],[hidden],[aria-hidden=true],[aria-disabled=true]')) return false;
    for (let node = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
    }
    return true;
  }
  function find(key) {
    let hits = Array.from(document.querySelectorAll('button,[role="button"]')).filter((el) => {
      const name = (el.getAttribute('aria-label') || el.title || el.textContent || '')
        .trim()
        .replace(/\s*(?:\((?:Alt\s*\+\s*M|Esc)\)|Alt\s*\+\s*M)$/i, '');
      return labels[key].test(name) && enabled(el);
    });
    if (key === 'end' && !hits.length) {
      const mic = find('mute') || find('unmute');
      let bar = mic?.parentElement;
      for (let i = 0; i < 4 && bar && bar !== document.body; i++, bar = bar.parentElement) {
        hits = Array.from(bar.querySelectorAll('button')).filter(
          (el) =>
            (el.getAttribute('aria-label') || el.title || el.textContent || '').trim() === 'End' &&
            enabled(el),
        );
        if (hits.length) break;
      }
    }
    if (hits.length > 1) throw Error();
    return hits[0];
  }
  async function apply(action) {
    const conversation = / - Antigravity CLI$/i.test(document.title.trim());
    if (!conversation && !/^Antigravity\b/i.test(document.title)) return 'absent';
    if (action === 'start') {
      if (find('end')) return 'active';
      // Les sélecteurs disparaissent dans une conversation déjà ouverte.
      // Aucun changement de cible. Utiliser uniquement le bouton d'appel du compositeur.
      const selector = Array.from(document.querySelectorAll('button,[role="button"]')).some(
        (el) =>
          enabled(el) &&
          /^(Where the agent runs|Select project|Remote\b)/i.test(
            (el.getAttribute('aria-label') || el.title || el.textContent || '').trim(),
          ),
      );
      const inChat =
        conversation &&
        !selector &&
        / - Standalone - Antigravity CLI$/i.test(document.title.trim()) &&
        new URLSearchParams(location.search).get('project') === 'outside-of-project' &&
        find('memo') &&
        find('start');
      if (!inChat && (!find('local') || !find('project'))) return 'local';
      const fields = Array.from(document.querySelectorAll('[contenteditable="true"],textarea')).filter(
        enabled,
      );
      if (
        !find('start') ||
        fields.length !== 1 ||
        (fields[0].value ?? fields[0].textContent).replace(/\u200B/g, '').trim()
      )
        return 'draft';
    } else if (!find('end')) return 'inactive';
    const target = action === 'mute' && find('unmute') ? 'unmute' : action;
    const button = find(target);
    if (!button) return 'unknown';
    const current = ++operation;
    button.click();
    for (let i = 0; i < 20; i++) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      if (current !== operation) return;
      if (action === 'start' && find('end')) return 'started';
      if (action === 'end' && !find('end') && (find('start') || find('memo'))) return 'ended';
      if (target === 'mute' && find('unmute')) return 'muted';
      if (target === 'unmute' && find('mute')) return 'unmuted';
    }
    return 'unconfirmed';
  }
  addEventListener('message', (e) => {
    if (
      e.source !== parent ||
      !parents.includes(e.origin) ||
      e.data !== 'dot-voice-connect' ||
      e.ports.length !== 1 ||
      channel
    )
      return;
    channel = e.ports[0];
    channel.onmessage = async ({ data }) => {
      if (
        !['start', 'mute', 'end'].includes(data?.action) ||
        !Number.isSafeInteger(data.at) ||
        Date.now() - data.at > 1500 ||
        Date.now() < data.at
      )
        return;
      if (data.action !== 'end' && Date.now() - last < 500) return;
      last = Date.now();
      try {
        const result = await apply(data.action);
        if (result) channel.postMessage(result);
      } catch {
        channel.postMessage('unknown');
      }
    };
    channel.postMessage('connected');
  });
})();
