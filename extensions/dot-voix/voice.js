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
            (el.getAttribute('aria-label') || el.title || el.textContent || '').trim() === 'End' && enabled(el),
        );
        if (hits.length) break;
      }
    }
    if (hits.length > 1) throw Error();
    return hits[0];
  }
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const selector = (id) => '[data-testid="' + id + '"]';
  const visible = (id) => Array.from(document.querySelectorAll(selector(id))).filter(enabled);
  const fields = () =>
    Array.from(document.querySelectorAll('[contenteditable="true"],textarea')).filter(enabled);
  const value = (el) => (el.value ?? el.textContent).replace(/\u200B/g, '').trim();
  const chatPath = () => /^\/c\/[a-f0-9-]{36}$/i.test(location.pathname);
  const noProject = () =>
    new URLSearchParams(location.search).getAll('project').every((p) => !p || p === 'outside-of-project');
  // Only remember the local chat created by our own send, in this Hub frame.
  // Its title, project query and memo button may all disappear after navigation.
  let preparedPath = '';
  function destinationControls() {
    return Array.from(document.querySelectorAll('button,[role="button"]'))
      .filter(enabled)
      .map((el) => (el.getAttribute('aria-label') || el.title || el.textContent || '').trim())
      .filter((name) => /^(Where the agent runs|Select project|Remote\b)/i.test(name));
  }
  const conflict = (name) => !labels.local.test(name) && !labels.project.test(name);
  function localChat(start, editor) {
    if (!chatPath() || !noProject()) return false;
    const controls = destinationControls();
    if (controls.some(conflict)) return false;
    if (preparedPath === location.pathname) {
      return (
        start?.matches('button[data-testid="voice-start-button"]') &&
        editor.closest(selector('agent-input-box'))?.contains(start)
      );
    }
    return (
      (find('local') && find('project')) ||
      (!controls.length &&
        / - Standalone - Antigravity CLI$/i.test(document.title.trim()) &&
        new URLSearchParams(location.search).get('project') === 'outside-of-project' &&
        find('memo'))
    );
  }
  const blocked = () =>
    [
      'input-attachment',
      'attached-context-pill',
      'chat-mention-chip',
      'queued-messages-card',
      'pending-user-messages',
      'input-cancel-button',
      'send-button-loading',
      'send-button-pending',
    ].some((id) => visible(id).length);
  let autoStyle = false,
    preparing,
    sequence = 0,
    submitted = false;
  function localHome() {
    return (
      location.pathname === '/' &&
      noProject() &&
      find('local') &&
      find('project') &&
      !find('end') &&
      !visible('user-message-content').length
    );
  }
  function safeEditor(editor) {
    const inputs = fields();
    return (
      inputs.length === 1 &&
      editor === inputs[0] &&
      editor.closest(selector('agent-input-box')) &&
      !blocked() &&
      !editor.querySelector('img,video,audio,[contenteditable="false"],[data-lexical-decorator]')
    );
  }
  function cancel() {
    if (!preparing) return;
    const pending = preparing;
    preparing = null;
    pending.resolve?.('');
    channel.postMessage('cancelled');
  }
  // Only accept the six finite choices in the Dot profile. No free-form prompt channel.
  const brief =
    /^Dot, dès ta première phrase et pendant tout l’appel, (?:tutoie-moi \(tu, te, ton\)|vouvoie-moi \(vous, votre\))\. Réponds (?:en français|en anglais|dans la langue de mon message) sur un ton (?:naturel et direct|décontracté|professionnel|chaleureux|neutre)\. Format (?:court, développe sur demande|très bref|équilibré|détaillé), (?:réponse directe puis détails utiles|paragraphes|listes courtes|étape par étape)\. À l’oral, (?:phrases courtes, laisse la parole|conversation fluide|explications détaillées)\. Confirme en une phrase en utilisant ce style, sans outil\.$/u;
  async function insert(editor, text, alive) {
    if (editor instanceof HTMLTextAreaElement) {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(editor, text);
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    } else if (editor.matches('[data-lexical-editor="true"]')) {
      const sel = document.getSelection();
      if (!sel || !sel.isCollapsed) throw Error();
      if (!editor.contains(sel.anchorNode)) {
        sel.collapse(editor.querySelector('p') || editor, 0);
        await sleep(80);
        if (
          !alive() ||
          !localHome() ||
          !safeEditor(editor) ||
          value(editor) ||
          !sel.isCollapsed ||
          !editor.contains(sel.anchorNode)
        )
          throw Error();
      }
      // Paste into the empty editor only. Never read or replace the system clipboard.
      const data = new DataTransfer();
      data.setData('text/plain', text);
      editor.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    } else throw Error();
  }
  async function prepare(editor) {
    if (submitted) return 'styleBlocked';
    if (!localHome() || !safeEditor(editor)) return 'draft';
    const task = (preparing = { id: ++sequence });
    const deadline = Date.now() + 35000;
    const alive = () => preparing === task && Date.now() < deadline;
    channel.postMessage('preparing');
    try {
      const text = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(''), 4000);
        task.resolve = (s) => {
          clearTimeout(timer);
          resolve(s);
        };
        channel.postMessage({ action: 'style', id: task.id });
      });
      if (!alive()) return;
      if (typeof text !== 'string' || text.length > 600 || !brief.test(text)) return 'styleFailed';
      if (!localHome() || !safeEditor(editor) || value(editor) || !find('start')) return 'draft';
      await insert(editor, text, alive);
      for (let i = 0; i < 20; i++) {
        await sleep(60);
        if (!alive()) return;
        if (!localHome() || !safeEditor(editor)) return 'styleFailed';
        const current = value(editor);
        if (current && current !== text) return 'draft';
        const buttons = visible('send-button');
        if (buttons.length !== 1 || current !== text) continue;
        const send = buttons[0];
        if (!send.matches('button') || !editor.closest(selector('agent-input-box')).contains(send))
          return 'styleFailed';
        // A send with uncertain outcome must never be retried automatically.
        submitted = true;
        send.click();
        break;
      }
      if (!submitted) return 'styleFailed';
      let path, readyAt;
      while (alive()) {
        await sleep(150);
        if (!alive()) break;
        if (find('end')) return 'active';
        if (path && location.pathname !== path) return 'styleWait';
        if (!chatPath()) continue;
        path = location.pathname;
        submitted = false;
        if (!noProject()) return 'styleWait';
        const messages = visible('user-message-content');
        if (messages.length > 1) return 'styleWait';
        if (messages.length && value(messages[0])) {
          if (value(messages[0]).replace(/\s+/gu, ' ') !== text) return 'styleWait';
          if (destinationControls().some(conflict)) return 'local';
          // A delayed reply or cancelled start must not break the next explicit shortcut.
          preparedPath = path;
        }
        const ready =
          preparedPath === path &&
          messages.length === 1 &&
          !blocked() &&
          find('start') &&
          visible('planner-response-text').some((el) => el.textContent.trim());
        if (!ready) readyAt = null;
        else if (!readyAt) readyAt = Date.now();
        else if (Date.now() - readyAt >= 450) {
          if (!safeEditor(fields()[0])) return 'draft';
          return await apply('start', true);
        }
      }
      if (preparing === task) return 'styleWait';
    } catch {
      return submitted || chatPath() ? 'styleWait' : 'styleFailed';
    } finally {
      if (preparing === task) preparing = null;
    }
  }
  async function apply(action, prepared = false) {
    if (preparing && !prepared) {
      if (action === 'end') {
        cancel();
        if (!find('end')) return;
      } else return 'preparing';
    }
    const conversation = / - Antigravity CLI$/i.test(document.title.trim());
    if (!conversation && !/^Antigravity\b/i.test(document.title)) return 'absent';
    if (action === 'start') {
      if (find('end')) return 'active';
      const inputs = fields();
      if (inputs.length !== 1 || value(inputs[0]) || blocked()) return 'draft';
      const start = find('start');
      if (chatPath() ? !localChat(start, inputs[0]) : !localHome()) return 'local';
      if (!start) return 'draft';
      if (autoStyle && !prepared && !chatPath()) return prepare(inputs[0]);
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
  async function run(action) {
    try {
      const result = await apply(action);
      if (result) channel.postMessage(result);
    } catch {
      channel.postMessage('unknown');
    }
  }
  // A real click and a shortcut share one transaction. Ignore our synthetic clicks.
  addEventListener(
    'click',
    (e) => {
      if (!autoStyle || !e.isTrusted) return;
      const start = e.target.closest?.(selector('voice-start-button'));
      if (!start) return cancel();
      if (!preparing && (chatPath() || !localHome())) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!preparing) void run('start');
    },
    true,
  );
  for (const name of ['keydown', 'beforeinput', 'paste', 'drop']) {
    addEventListener(
      name,
      (e) => {
        if (e.isTrusted) cancel();
      },
      true,
    );
  }
  addEventListener('pagehide', cancel);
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
      if (data?.action === 't3-check') {
        if (chatPath() && !preparing && !document.prerendering)
          channel.postMessage({ action: 't3-view', q: data.q, id: location.pathname.slice(3) });
        return;
      }
      if (data?.action === 'enable-style' || data?.action === 'disable-style') {
        autoStyle = data.action === 'enable-style';
        if (!autoStyle) cancel();
        return;
      }
      if (data?.action === 'style') {
        if (preparing && preparing.id === data.id) preparing.resolve(data.text);
        return;
      }
      if (
        !['start', 'mute', 'end'].includes(data?.action) ||
        !Number.isSafeInteger(data.at) ||
        Date.now() - data.at > 1500 ||
        Date.now() < data.at
      )
        return;
      if (data.action !== 'end' && Date.now() - last < 500) return;
      last = Date.now();
      await run(data.action);
    };
    channel.postMessage('connected-style');
    channel.postMessage({ action: 'can-validate' });
  });
})();
