import { check, fail, field, hash, iso, modelSpec, MODELS, online, timeOf, userError } from './core.mjs';
import { Store, newChat, forgetScope, memoryScope } from './store.mjs';
import { engines } from './providers/index.mjs';
import { Consents } from './sharing.mjs';
import { sourceHub, bindSource, resolveScope } from './sources/index.mjs';
import { decodeImport } from './sources/connectors.mjs';
import { addReminder, taskSignals, watchResult, validDeadline } from './commitments.mjs';
import { getChat, begin, confirm, runProvider } from './conversation.mjs';
import { published, scanSignals, baseline, candidate, asInitiative } from './observation.mjs';
import { vocabulary, suggestWords } from './dictation.mjs';
import { privateInbox } from './sources/inbox.mjs';
import { googleSession } from './sources/google.mjs';
import { demoSource } from './demo.mjs';

export class Dot {
  constructor({
    clock = Date.now,
    store,
    providers = engines,
    sources,
    inbox = privateInbox(),
    google = googleSession({ clock }),
    demo = false,
  } = {}) {
    this.clock = clock;
    this.demo = demo ? demoSource(clock) : null;
    this.store = store || new Store({ volatile: !!demo, clock });
    this.sources = sources || sourceHub({ clock, demo: this.demo });
    this.engines = providers;
    this.inbox = inbox;
    this.google = google;
    this.consents = new Consents(clock);
    this.active = null;
    this.generation = 0;
    this.nextScan = 0;
    this.error = '';
    this.clearLive();
    if (this.demo)
      this.store.change((d) => {
        d.config.grants = this.demo.grants;
        d.config.observe = 'local';
        d.chats[0].scope = this.demo.grants.map((g) => g.key);
        d.chats[0].title = 'Bilan de démonstration';
      });
  }
  clearLive() {
    this.live = { signals: [], items: [], at: '', warnings: [] };
    this.sources.clear?.();
    this.consents.clear();
    this.generation++;
  }
  state() {
    const d = this.store.data,
      now = this.clock();
    const silenced = d.config.paused || d.config.silence;
    const reminders = taskSignals(d.tasks, [], now);
    const live = this.live.signals.filter(
      (x) => x.kind !== 'due' && (!x.task || d.tasks.some((t) => t.id === x.task)),
    );
    const combined = [...reminders.filter((x) => !live.some((y) => y.id === x.id)), ...live];
    const proposals = d.config.paused ? [] : published(combined, this.live.items, d, now);
    return {
      demo: !!this.demo,
      step: this.demo?.step,
      models: MODELS,
      config: d.config,
      revision: this.store.rev,
      chats: d.chats.map(({ messages, ...c }) => ({ ...c, count: messages.length })),
      memories: d.memories,
      tasks: d.tasks,
      departure: d.departure,
      usage: this.store.usage(),
      imports: Object.fromEntries(
        Object.entries(d.imports || {}).map(([k, v]) => [
          k,
          { count: v.items.length, at: v.at, ignored: v.ignored },
        ]),
      ),
      observation: {
        at: this.live.at,
        warnings: this.live.warnings,
        problem: this.error,
        proposals,
        notice: silenced ? null : proposals[0] || null,
      },
      activity: this.active?.text || '',
      now: iso(now),
    };
  }
  async read(scope, options) {
    return this.sources.read(this.store.data, scope, options);
  }
  progress(text) {
    if (this.active) this.active.text = text;
  }
  cancel() {
    this.google.clear();
    this.active?.controller.abort(new DOMException('Interrompu', 'AbortError'));
    this.consents.clear();
  }
  async exclusive(text, fn, { allowPaused = false, background = false } = {}) {
    check(!this.active, 'Une autre opération est en cours. Tu peux l’interrompre.', 409);
    if (!allowPaused) check(!this.store.data.config.paused, 'Dot est en pause.', 409);
    const controller = new AbortController();
    this.active = { controller, text, background };
    try {
      return await fn(controller.signal);
    } finally {
      this.active = null;
    }
  }
  reconfigure(change) {
    this.cancel();
    this.store.change(change);
    this.clearLive();
    this.error = '';
    this.nextScan = 0;
  }
  async setSource(b, signal) {
    check(typeof b.key === 'string', 'Choisis une source.');
    const { list } = await this.sources.catalog(signal);
    const row = check(
      list.find((x) => x.key === b.key),
      'Source indisponible.',
      403,
    );
    if (row.kind === 'project') check(row.binding === b.binding, 'Le dossier du projet a changé.', 409);
    const grant = bindSource(row, b);
    check(!this.demo || !grant.share, 'Partage interdit en démonstration.', 403);
    signal.throwIfAborted();
    const prior = this.store.data.config.grants.find((x) => x.key === grant.key);
    if (prior && hash(prior) === hash(grant)) return {};
    const restrict =
      prior &&
      (prior.binding !== grant.binding ||
        ['share', 'docs', 'sessions', 'git'].some((x) => prior[x] && !grant[x]));
    if (restrict)
      check(
        b.confirm === true,
        'Confirme la suppression des discussions et données associées à ces droits.',
        409,
      );
    this.reconfigure((d) => {
      if (restrict) forgetScope(d, prior.key, this.clock);
      if (d.config.backgroundSource === grant.key) disableAI(d.config);
      d.config.grants = [...d.config.grants.filter((g) => g.key !== grant.key), grant];
      check(d.config.grants.length <= 12, 'Maximum de douze sources.');
      if (d.chats.length === 1 && !d.chats[0].messages.length && !d.chats[0].scope.length)
        d.chats[0].scope = [grant.key];
    });
    return { grant };
  }
  settings(b) {
    const allowed = ['online', 'web', 'qwen', 'keep', 'memory', 'silence', 'desktop'];
    check(allowed.includes(b.key) && typeof b.value === 'boolean', 'Réglage inconnu.');
    check(
      !this.demo || !['online', 'web', 'qwen', 'desktop'].includes(b.key),
      'Démonstration hors ligne.',
      403,
    );
    this.reconfigure((d) => {
      const c = d.config;
      c[b.key] = b.value;
      if (!c.online) c.web = false;
      if (b.key === 'web' && b.value) check(c.online, 'Active d’abord les modèles en ligne.');
      if ((!c.online && ['helium', 'luna'].includes(c.observe)) || (!c.qwen && c.observe === 'qwen'))
        disableAI(c);
      if (b.key === 'desktop' && !b.value) d.attention = [];
      if (b.key === 'keep' && !b.value) d.chats = [newChat(this.clock())];
      if (b.key === 'memory' && !b.value)
        for (const chat of d.chats) for (const m of chat.messages) m.shareable = false;
    });
  }
  watchMode(b) {
    const mode = b.mode;
    check(['off', 'local', 'luna', 'helium', 'qwen'].includes(mode), 'Veille inconnue.');
    this.reconfigure((d) => {
      const c = d.config;
      disableAI(c);
      c.observe = mode;
      if (['luna', 'helium', 'qwen'].includes(mode)) {
        check(
          !this.demo && b.confirm === true && b.budget >= 1 && b.budget <= 3 && Number.isInteger(b.budget),
          'Accord explicite et plafond de 1 à 3 analyses nécessaires.',
          403,
        );
        const [g] = resolveScope(d, [b.key]);
        check(['project', 'github'].includes(g.kind), 'Analyse de cette source interdite.', 403);
        check(
          mode !== 'qwen' ? c.online && g.share : c.qwen,
          'Vérifie les autorisations du modèle et de la source.',
          403,
        );
        c.backgroundSource = g.key;
        c.budget = b.budget;
        c.backgroundProfile = this.engines.profile?.(mode)?.id || '';
        c.backgroundConsent = hash([mode, g, b.budget, c.backgroundProfile]);
        delete d.seen[g.key];
      }
    });
  }
  async scan({ background = false, force = false } = {}) {
    return this.exclusive(
      'Lecture des changements',
      async (signal) => {
        const d = this.store.data,
          config = d.config,
          now = this.clock();
        this.nextScan = now + 120000;
        const watchOnly = background && config.observe === 'off';
        const tracks = d.tasks.filter((t) => t.type === 'watch' && !t.observed);
        const scope = config.grants
          .filter((g) => !watchOnly || tracks.some((t) => t.scope.includes(g.key)))
          .map((g) => g.key);
        const snapshot = await this.read(scope, {
          signal,
          background: true,
          force,
          watchOnly,
          tracking: tracks.filter((t) => t.runKey).map((t) => t.scope[0]),
        });
        signal.throwIfAborted();
        if (watchOnly)
          snapshot.items = snapshot.items.filter((x) =>
            tracks.some((t) => t.target === x.id && t.agent === x.agent),
          );
        const { items, ok } = snapshot;
        for (const task of tracks)
          if (!items.some((x) => x.id === task.target && x.agent === task.agent) && ok.includes(task.scope[0]))
            snapshot.warnings.push(
              'Suivi de ' + task.agent + ' · Tour non visible dans le dernier relevé. Fin non confirmée.',
            );
        for (const task of tracks)
          if (task.runKey && items.some((x) => x.id === task.target && x.agent === task.agent && !x.runKey))
            snapshot.warnings.push(
              'Suivi de ' + task.agent + ' · Identité du tour non vérifiable. Fin non confirmée.',
            );
        const observed = new Map(
          tracks.map((task) => [task.id, watchResult(task, items)]).filter(([, result]) => result),
        );
        const local = watchOnly ? taskSignals(d.tasks, items, now) : scanSignals(items, d, now);
        const old = this.live.signals.filter(
          (s) =>
            ['complete', 'idea', 'commit'].includes(s.kind) &&
            !local.some((x) => x.id === s.id) &&
            s.evidence.every((id) =>
              items.some(
                (x) => x.id === id && this.live.items.some((y) => y.id === id && y.version === x.version),
              ),
            ),
        );
        const notices = [...local, ...old];
        const suggestion = background
          ? candidate({ config, data: d, now, automatic: this.store.usage().automatic, local, ...snapshot })
          : null;
        if (!watchOnly || observed.size)
          this.store.change((draft) => {
            for (const task of draft.tasks) if (observed.has(task.id)) task.observed = observed.get(task.id);
            if (watchOnly) return;
            for (const key of ok)
              draft.seen[key] = baseline(
                items.filter((x) => x.key === key),
                now,
                suggestion?.grants[0]?.key === key ? now : draft.seen[key]?.analysis || 0,
              );
          });
        this.live = { signals: notices, items, at: snapshot.at, warnings: snapshot.warnings };
        this.error = '';
        if (suggestion) {
          try {
            const answer = await runProvider(this, suggestion, signal, true);
            signal.throwIfAborted();
            const initiative = asInitiative(answer, suggestion.packet.refs);
            if (initiative) this.live.signals.push(initiative);
          } catch (e) {
            if (!signal.aborted) this.error = userError(e);
          }
        }
        signal.throwIfAborted();
        return { at: snapshot.at, count: items.length, warnings: snapshot.warnings };
      },
      { background },
    );
  }
  async tick() {
    if (
      this.active ||
      this.consents.pending?.expires > this.clock() ||
      this.store.data.config.paused ||
      (this.store.data.config.observe === 'off' &&
        !this.store.data.tasks.some((t) => t.type === 'watch' && !t.observed)) ||
      this.clock() < this.nextScan
    )
      return;
    try {
      await this.scan({ background: true });
    } catch (e) {
      if (!this.store.data.config.paused && e.name !== 'AbortError') this.error = userError(e);
    }
  }
  claimNotice() {
    const d = this.store.data,
      now = this.clock();
    if (this.demo || d.config.paused || d.config.silence || !d.config.desktop) return { active: false };
    const recent = d.attention.some((x) => now - timeOf(x.at) < 30 * 60000);
    // Un même signal ne sollicite qu'un seul onglet. Un report explicite
    // réarme la notification à son expiration. Aucun titre n’est renvoyé.
    const next = this.state().observation.proposals.find(
      (x) => (x.task || (!recent && x.priority >= 60)) && !d.attention.some((y) => y.id === x.id),
    );
    if (!next) return { active: true };
    this.store.change((draft) => draft.attention.unshift({ id: next.id, scope: next.scope, at: iso(now) }));
    return {
      active: true,
      category: next.kind === 'due' ? 'reminder' : next.kind === 'watch' ? 'watch' : 'notice',
    };
  }
  async redeem(code) {
    check(!this.demo && !this.store.data.config.paused, 'Partage non disponible.', 403);
    const { text, grants } = this.consents.redeem(code);
    const gen = this.generation;
    await this.sources.verify(grants, { send: true });
    check(gen === this.generation && !this.store.data.config.paused, 'Partage annulé.', 403);
    return { text };
  }
  async action(op, b = {}) {
    check(b && typeof b === 'object' && !Array.isArray(b), 'Objet JSON attendu.');
    if (op === 'attention') return this.claimNotice();
    if (op === 'stop') {
      this.cancel();
      return {};
    }
    if (op === 'discard') {
      if (this.consents.pending?.token === b.token) this.consents.pending = null;
      return {};
    }
    if (op === 'pause') {
      check(typeof b.value === 'boolean', 'Pause invalide.');
      this.reconfigure((d) => {
        d.config.paused = b.value;
      });
      return {};
    }
    if (op === 'revoke') {
      check(b.confirm === true, 'Confirme le retrait et l’oubli des données associées.');
      resolveScope(this.store.data, [b.key]);
      this.reconfigure((d) => {
        d.config.grants = d.config.grants.filter((g) => g.key !== b.key);
        forgetScope(d, b.key, this.clock);
      });
      return {};
    }
    if (op === 'settings') {
      this.settings(b);
      return {};
    }
    if (op === 'watchMode') {
      this.watchMode(b);
      return {};
    }
    if (op === 'revokeCode') {
      this.consents.clear();
      return {};
    }
    if (op === 'googleDisconnect') {
      this.cancel();
      return {};
    }
    check(!this.active, 'Opération en cours. Tu peux l’interrompre.', 409);
    const d = this.store.data,
      now = this.clock();
    if (op === 'forgetMemory') {
      check(
        d.memories.some((x) => x.id === b.id),
        'Souvenir introuvable.',
        404,
      );
      this.reconfigure((d) => {
        d.memories = d.memories.filter((m) => m.id !== b.id);
        for (const chat of d.chats) for (const m of chat.messages) m.shareable = false;
      });
      return {};
    }
    if (op === 'deleteChat') {
      check(b.confirm && getChat(d, b.chat), 'Confirme la suppression.');
      this.reconfigure((d) => {
        d.chats = d.chats.filter((c) => c.id !== b.chat);
        if (!d.chats.length) d.chats.push(newChat(now));
      });
      return {};
    }
    if (op === 'removeTask') {
      this.store.change((x) => {
        x.tasks = x.tasks.filter((t) => t.id !== b.id);
      });
      return {};
    }
    check(!d.config.paused, 'Dot est en pause.', 409);
    if (op === 'confirm') return this.exclusive('Contrôle des accès', (s) => confirm(this, b, s));
    if (op === 'catalog') return this.exclusive('Liste des sources', (s) => this.sources.catalog(s));
    if (op === 'quota') {
      check(!this.demo && d.config.online, 'Modèles distants désactivés.', 403);
      return this.exclusive('Lecture du quota', (s) => this.engines.quota(b.provider, s));
    }
    if (op === 'scan') return this.scan({ force: true });
    this.consents.pending = null;
    if (op === 'googleStatus') {
      check(!this.demo, 'Diagnostic indisponible en démonstration.', 403);
      return this.exclusive('Diagnostic des connecteurs', (signal) => this.google.status(signal));
    }
    if (op === 'googleRead') {
      check(!this.demo && b.explicit === true, 'Lecture Google sur accord uniquement.', 403);
      return this.exclusive('Lecture Google en cours', (signal) => this.google.load(b.key, signal));
    }
    if (op === 'briefSelection') {
      check(!this.demo, 'Partage indisponible en démonstration.', 403);
      const chat = getChat(d, b.chat);
      let text;
      if (b.source === 'google') text = this.google.select(b.id, b.indexes);
      else {
        const m = chat.messages.find((x) => x.id === b.id);
        check(
          b.source === 'web' && m?.web && m.steps?.length && d.config.web,
          'Recherche Web non vérifiée.',
          403,
        );
        text = [
          'Recherche Web du ' + m.at,
          m.text.slice(0, 3200),
          ...m.links.slice(0, 4).map((l) => l.url),
          ...m.warnings,
        ].join('\n');
      }
      return this.consents.prepare(
        {
          type: 'transfer',
          revision: this.generation,
          chatId: chat.id,
          model: chat.model,
          effort: chat.effort,
          grants: [],
          packet: { input: text },
        },
        {
          type: 'transfer',
          label: 'Bilan ponctuel pour Antigravity',
          text,
          note: 'Vérifie chaque ligne. Le code donne accès une fois à cet extrait, sans historique. Dans Dot Live, son utilisation remet le texte au client Google.',
          stats: { chars: text.length, memory: 0, history: 0 },
        },
      );
    }
    if (op === 'grant') return this.exclusive('Autorisation de la source', (s) => this.setSource(b, s));
    if (op === 'send') return this.exclusive('Recherche de preuves', (s) => begin(this, b, s));
    if (op === 'demoStep') {
      check(this.demo, 'Cette action existe uniquement dans la démonstration.', 403);
      this.demo.advance();
      return this.scan();
    }
    if (op === 'chat') {
      const scope = b.scope || [];
      resolveScope(d, scope);
      const model = b.model || 'local',
        effort = b.effort || 'low';
      modelSpec(model, effort);
      check(!this.demo || model === 'local', 'Démonstration sans IA.', 403);
      check(d.chats.length < 40, 'Supprime une discussion pour en ouvrir une autre.');
      const chat = newChat(now, scope, model, effort);
      this.store.change((x) => {
        x.chats.unshift(chat);
      });
      return { chat: chat.id };
    }
    if (op === 'select') {
      modelSpec(b.model, b.effort);
      check(!this.demo || b.model === 'local', 'Démonstration sans IA.', 403);
      this.store.change((x) => {
        const c = getChat(x, b.chat);
        c.model = b.model;
        c.effort = b.effort;
      });
      return {};
    }
    if (op === 'remember') {
      const prior = b.id
        ? check(
            d.memories.find((x) => x.id === b.id),
            'Souvenir introuvable.',
            404,
          )
        : null;
      let scope = prior ? memoryScope(prior) : b.key ? [b.key] : [];
      const quote = !!(prior?.quote || b.quote);
      if (b.quote) {
        check(!prior, 'Un extrait mémorisé ne remplace pas un autre souvenir.', 409);
        const chat = getChat(d, b.chat);
        check(
          chat.messages.some((m) => m.id === b.quote),
          'Réponse introuvable.',
          404,
        );
        // Une réponse peut combiner un tour précédent et plusieurs preuves.
        // La rattacher à toute la discussion évite qu'elle sorte de ce périmètre.
        scope = chat.scope;
      }
      const grants = resolveScope(d, scope);
      if (b.share)
        check(!this.demo && !quote && grants.every((g) => g.share), 'Partage de souvenir non autorisé.', 403);
      this.consents.clear();
      const item = this.store.saveMemory(field(b.text, 550), scope, b.share === true, b.id || null, quote);
      return { item };
    }
    if (op === 'addTask') {
      return { text: this.store.change((x) => addReminder(x, field(b.title, 200), field(b.due, 48), now)) };
    }
    if (op === 'deferTask') {
      this.store.change((x) => {
        const t = check(
          x.tasks.find((r) => r.id === b.id && r.type === 'reminder'),
          'Rappel absent.',
        );
        t.due = validDeadline(Date.parse(b.due), now);
        x.attention = x.attention.filter((s) => s.id !== 'task-' + t.id);
        x.signals = x.signals.filter((s) => s.id !== 'task-' + t.id);
      });
      return {};
    }
    if (op === 'hide') {
      const x = check(
        this.state().observation.proposals.find((p) => p.id === b.id),
        'Signal expiré.',
      );
      check([0, 60, 1440].includes(b.minutes), 'Durée invalide.');
      this.store.change((draft) => {
        if (b.minutes) draft.attention = draft.attention.filter((t) => t.id !== x.id);
        draft.signals = [
          { id: x.id, scope: x.scope, until: b.minutes ? iso(now + b.minutes * 60000) : '' },
          ...draft.signals.filter((r) => r.id !== x.id),
        ];
        if (!b.minutes && x.task) draft.tasks = draft.tasks.filter((t) => t.id !== x.task);
      });
      return {};
    }
    if (op === 'import') {
      check(
        !this.demo && b.confirm === true && ['agenda', 'courrier'].includes(b.key),
        'Import non autorisé.',
        403,
      );
      resolveScope(d, [b.key]);
      return this.exclusive('Lecture sur le PC', async (s) => {
        const parsed = await decodeImport(b.key, b.files, this.clock);
        s.throwIfAborted();
        this.reconfigure((draft) => {
          forgetScope(draft, b.key, this.clock);
          draft.imports[b.key] = parsed;
        });
        return { count: parsed.items.length, ignored: parsed.ignored };
      });
    }
    if (op === 'locate') {
      const matches = (x) => x.id === b.ref && x.version === b.version;
      const item =
        this.live.items.find(matches) ||
        d.chats
          .flatMap((c) => c.messages)
          .flatMap((m) => m.refs || [])
          .find(matches);
      check(item && !this.demo, 'Preuve inconnue ou périmée.', 404);
      return this.exclusive('Vérification de la source', async (s) => {
        const link = await this.sources.locate(d, item, s);
        s.throwIfAborted();
        return link;
      });
    }
    if (op === 'inboxModes' || op === 'inbox') {
      check(!this.demo, 'Démonstration hors ligne.', 403);
      if (op === 'inboxModes') return this.inbox.modes();
      check(b.explicit === true, 'Confirme la consultation locale.', 403);
      return this.exclusive('Lecture ponctuelle dans NEXUS', (s) => this.inbox.read(b.kind, b.mode, s));
    }
    if (op === 'vocabulary') {
      const rules = vocabulary(b.text);
      if (b.sample) return suggestWords(field(b.sample, 1100), rules);
      check(b.confirm === true, 'Confirme la mise à jour du vocabulaire local.');
      this.store.change((x) => {
        x.config.vocabulary = rules;
      });
      return { count: rules.length };
    }
    if (op === 'voiceStatus') {
      if (this.demo) return { ready: false };
      return this.exclusive('État du moteur vocal', (s) => this.engines.voiceStatus(s));
    }
    if (op === 'voice') {
      check(!this.demo && b.explicit === true, 'Voix indisponible.', 403);
      return this.exclusive('Moteur vocal du PC', async (s) => {
        const result = await this.engines.voice(b.op, b, { signal: s });
        s.throwIfAborted();
        return b.op === 'listen' ? suggestWords(result.text, d.config.vocabulary) : result;
      });
    }
    throw fail('Commande inconnue.', 404);
  }
  close() {
    this.cancel();
    this.store.close();
  }
}
function disableAI(config) {
  config.observe = 'local';
  config.backgroundSource = '';
  config.backgroundConsent = '';
  config.backgroundProfile = '';
}
