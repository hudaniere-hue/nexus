/* Extension locale facultative de NEXUS. Aucun jeton ni texte mémorisé sur disque.
 * L’application source de la note reste Obsidian. Les commandes n’écrivent pas dans le coffre.
 */
const { Plugin, ItemView, Notice, MarkdownView, FileSystemAdapter, requestUrl } = require('obsidian');
const TYPE = 'nexus-atelier';

function el(parent, tag, text, cls) {
  const item = parent.ownerDocument.createElement(tag);
  if (cls) item.className = cls;
  if (text !== undefined) item.textContent = text;
  parent.appendChild(item);
  return item;
}
function command(parent, text, action, primary = false) {
  const btn = el(parent, 'button', text, primary ? 'mod-cta' : '');
  btn.type = 'button';
  btn.onclick = async () => {
    btn.disabled = true;
    try {
      await action();
    } catch (e) {
      new Notice(e.message);
    } finally {
      btn.disabled = false;
    }
  };
  return btn;
}
class Panel extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
  }
  getViewType() {
    return TYPE;
  }
  getDisplayText() {
    return 'NEXUS';
  }
  getIcon() {
    return 'notebook-tabs';
  }
  async onOpen() {
    this.paint();
  }
  paint() {
    const plugin = this.plugin,
      host = this.contentEl;
    host.replaceChildren();
    host.classList.add('nexus-atelier');
    el(host, 'h3', 'NEXUS');
    const active = plugin.current();
    el(
      host,
      'small',
      active ? active.folder + ' / ' + active.file : 'Ouvre une note dans un projet de ce coffre.',
    );
    if (active) {
      command(host, 'Ouvrir cette note dans NEXUS', () => plugin.visit(active, 'connaissances'));
      command(host, 'Voir le projet', () => plugin.visit(active, 'projets'));
    }
    if (!plugin.linked()) {
      el(host, 'p', 'Pour utiliser les commandes locales, crée un code dans NEXUS puis saisis-le ici.');
      const port = el(host, 'input');
      port.type = 'number';
      port.min = '1024';
      port.max = '65535';
      port.value = String(plugin.port);
      port.setAttribute('aria-label', 'Port local de NEXUS');
      const input = el(host, 'input');
      input.type = 'text';
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.maxLength = 18;
      input.placeholder = 'Code temporaire';
      input.setAttribute('aria-label', 'Code temporaire de NEXUS');
      const connect = command(host, 'Relier à NEXUS', () => plugin.pair(input.value, Number(port.value)), true);
      input.onkeydown = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          connect.click();
        }
      };
      return;
    }
    const label = el(host, 'label');
    const check = el(label, 'input');
    check.type = 'checkbox';
    check.checked = plugin.follow;
    el(label, 'span', 'Indiquer la note active dans NEXUS');
    check.onchange = async () => {
      try {
        await plugin.followNote(check.checked);
      } catch (e) {
        check.checked = false;
        new Notice(e.message);
      }
    };
    el(
      host,
      'small',
      'Le suivi indique seulement le projet et le nom du fichier. Le texte reste ici jusqu’à ta demande.',
    );
    if (active) {
      const send = command(host, 'Préparer le passage sélectionné', () => plugin.share(), true);
      // Un clic dans le volet latéral ne doit pas faire perdre la sélection source.
      send.onmousedown = (e) => {
        if (e.button === 0) e.preventDefault();
      };
      el(
        host,
        'small',
        'En mode édition, sélectionne un passage. Il ira dans « À relire », sans envoi à une IA. La commande « Proposer la sélection au brouillon T3 » est aussi disponible depuis la note.',
      );
      const card = el(host, 'section');
      command(card, 'Consulter l’état et le journal', async () => {
        const result = await plugin.action('memoire', active);
        if (!card.isConnected) return;
        details.replaceChildren();
        el(details, 'h4', result.project);
        el(details, 'p', result.etat);
        for (const entry of result.journal) {
          el(details, 'small', entry.title);
          el(details, 'p', entry.text);
        }
      });
      const details = el(card, 'div');
    }
    command(host, 'Déconnecter ce panneau', () => plugin.disconnect());
  }
}
class NexusAtelier extends Plugin {
  async onload() {
    this.token = '';
    this.until = 0;
    this.follow = false;
    this.port = 4242;
    this.projectId = '';
    this.folder = '';
    this.registerView(TYPE, (leaf) => new Panel(leaf, this));
    this.addRibbonIcon('notebook-tabs', 'Ouvrir le panneau NEXUS', () => this.show());
    this.addCommand({ id: 'ouvrir', name: 'Ouvrir le panneau', callback: () => this.show() });
    this.addCommand({
      id: 'brouillon',
      name: 'Proposer la sélection au brouillon T3',
      editorCallback: (editor, view) => this.share(editor, view.file).catch((e) => new Notice(e.message)),
    });
    this.addCommand({
      id: 'projet',
      name: 'Ouvrir le projet de cette note',
      checkCallback: (checking) => {
        const n = this.current();
        if (!n) return false;
        if (!checking) this.visit(n, 'projets');
        return true;
      },
    });
    this.registerEvent(this.app.workspace.on('file-open', () => this.fileChanged()));
    this.registerEvent(this.app.vault.on('rename', () => this.fileChanged()));
  }
  onunload() {
    this.token = '';
    this.until = 0;
    this.follow = false;
  }
  current(file = this.app.workspace.getActiveFile()) {
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) return null;
    if (!this.linked() || !file) return null;
    const parts = file.path.split('/');
    const folder = parts.shift();
    const projectId = folder === this.folder ? this.projectId : null;
    if (
      !projectId ||
      !parts.length ||
      parts.length > 9 ||
      parts.some((s) => !s || /^[.]|[\\:]/.test(s)) ||
      !/\.md$/i.test(parts.at(-1) || '')
    )
      return null;
    return { folder, projectId, file: parts.join('/') };
  }
  linked() {
    return !!this.token && Date.now() < this.until;
  }
  visit(note, view) {
    if (!note || !['connaissances', 'projets'].includes(view)) return;
    const suffix = view === 'projets' ? '' : '/' + encodeURIComponent(note.file);
    window.open(this.base + '/#/' + view + '/' + note.projectId + suffix, '_blank', 'noopener,noreferrer');
  }
  refresh() {
    for (const leaf of this.app.workspace.getLeavesOfType(TYPE)) {
      if (leaf.view instanceof Panel) leaf.view.paint();
    }
  }
  async show() {
    const ws = this.app.workspace;
    const existing = ws.getLeavesOfType(TYPE).at(0);
    const leaf = existing ?? ws.getRightLeaf(false);
    if (!leaf) {
      new Notice('Le volet droit est indisponible. Rouvre l’espace de travail puis réessaie.');
      return;
    }
    if (!existing) await leaf.setViewState({ type: TYPE, active: true });
    await ws.revealLeaf(leaf);
    this.refresh();
  }
  async post(route, data, key = '') {
    let response;
    try {
      const info = await requestUrl({ url: this.base + '/api/health', method: 'GET', throw: false });
      if (info.status !== 200 || info.json?.notes !== 1) throw Error('wrong service');
      response = await requestUrl({
        url: this.base + '/api/notes/' + route,
        method: 'POST',
        contentType: 'application/json',
        headers: key ? { Authorization: 'Bearer ' + key } : {},
        body: JSON.stringify(data),
        throw: false,
      });
    } catch {
      throw Error('NEXUS ne répond pas sur ce PC.');
    }
    if (response.status !== 200) {
      if (response.status === 403 && key) {
        this.onunload();
        this.refresh();
      }
      throw Error(response.json?.error || 'Liaison refusée. Crée un nouveau code dans NEXUS.');
    }
    return response.json;
  }
  get base() {
    return 'http://127.0.0.1:' + this.port;
  }
  async pair(text, port = this.port) {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Port local invalide.');
    this.port = port;
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) throw Error('Un coffre local est nécessaire.');
    const code = String(text).trim().toUpperCase();
    if (!/^[A-F0-9]{12}$/.test(code)) throw Error('Vérifie les 12 caractères du code.');
    const pair = await this.post('associer', { code, vault: adapter.getBasePath() });
    this.folder = pair.folder;
    this.projectId = pair.projectId;
    this.token = pair.key;
    this.until = pair.until;
    this.follow = false;
    this.refresh();
    new Notice('Panneau relié à NEXUS.');
  }
  async action(action, note, text) {
    if (!this.linked()) {
      this.refresh();
      throw Error('Crée un code dans NEXUS puis relie le panneau.');
    }
    if (!note && !['fermer', 'deconnecter'].includes(action))
      throw Error('Choisis une note dans un projet de ce coffre.');
    return this.post('extension', { action, projectId: note?.projectId, file: note?.file, text }, this.token);
  }
  async followNote(enabled) {
    this.follow = enabled;
    const note = this.current();
    try {
      await this.action(enabled && note ? 'suivre' : 'fermer', note);
    } catch (e) {
      this.follow = false;
      throw e;
    }
  }
  fileChanged() {
    this.refresh();
    if (this.follow && this.linked())
      this.followNote(true).catch((e) => {
        this.refresh();
        new Notice(e.message);
      });
  }
  async share(editor = this.app.workspace.activeEditor?.editor, file = this.app.workspace.activeEditor?.file) {
    const workspace = this.app.workspace;
    const active = workspace.getActiveFile();
    // Au clavier, le volet peut avoir le focus et activeEditor être nul. Le seul
    // repli permis est la vue Markdown récente portant encore le même fichier.
    const recent = workspace.getMostRecentLeaf?.()?.view;
    if (recent instanceof MarkdownView && recent.file?.path === active?.path) {
      if (recent.getMode() !== 'source') throw Error('Passe en mode édition pour sélectionner un passage.');
      if (!editor && !file) {
        editor = recent.editor;
        file = recent.file;
      }
    }
    if (!file || file.path !== active?.path) {
      throw Error('Sélectionne le passage dans la note affichée puis utilise la commande NEXUS de cette note.');
    }
    const note = this.current(file);
    if (!note) throw Error('Choisis une note dans un projet de ce coffre.');
    const text = editor?.getSelection()?.trim();
    if (!text) throw Error('Sélectionne un passage dans une note en mode édition.');
    if (text.length > 12000) throw Error('Choisis au maximum 12 000 caractères.');
    await this.action('passage', note, text);
    new Notice('Passage ajouté dans « À relire » sur ce PC.');
  }
  async disconnect() {
    try {
      if (this.linked()) await this.action('deconnecter');
    } finally {
      this.onunload();
      this.refresh();
    }
  }
}
module.exports = NexusAtelier;
