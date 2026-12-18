// Mémoire extractive sur le PC. Pas d'appel de modèle, d'outil ou d'accès aux fichiers des projets.
// Les phrases citées restent des données. Une décision vient uniquement d'une déclaration de l'utilisateur.
const plain = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/’/g, "'");
const common = new Set(
  'alors avec avoir avons comme dans deja depuis dois encore etre faire fais faut juste mais même meme nous notre pour quand quel quelle quelles quels cette sans sera sont sous tout tous tres voix veux vous peux pourrais pourquoi rappelle moi avais etait retenu dit decide decision sujet propos derniere donne rappelle discussion resume echanges'.split(
    ' ',
  ),
);
export function keywords(text) {
  return [...new Set((plain(text).match(/[\p{L}\d]{3,}/gu) || []).filter((w) => !common.has(w)))].slice(
    0,
    18,
  );
}
const short = (s, n) => (s.length <= n ? s : s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…');
const sentences = (s) =>
  String(s || '')
    .slice(0, 12000)
    .replace(/\x60{3}[^]*?(?:\x60{3}|$)/g, ' ')
    .replace(/https?:\/\/\S+/gi, '[lien]')
    .split(/\n+|(?<=[.!?…])\s+/u)
    .map((t) =>
      t
        .replace(/^(?:[-#>*]|\s)+/, '')
        .replace(/\s+/g, ' ')
        .replace(/[*_\x60]{2,}/g, '')
        .trim(),
    )
    .filter(
      (t) => t && !/^(?:salut|bonjour|merci|d['’]accord|ok|bien sûr|très bien|avec plaisir)[.! ]*$/iu.test(t),
    );
const isDecision = (s) =>
  !s.includes('?') &&
  /^(?:(?:ok|donc|finalement|c'est bon|pour [^,]{1,60})[, ]+)*(?:decision\b|choix retenu\b|je (?:valide|choisis|retiens|confirme|garde|decide|pars sur)|j'ai (?:choisi|decide|valide|retenu)|on (?:choisit|a choisi|retient|a retenu|adopte|valide|garde|conserve|part sur|a decide|decide|fera|utilisera)|nous (?:avons (?:choisi|valide|decide)|retenons|gardons|validons))\b/u.test(
    plain(s),
  );
const isPreference = (s) =>
  /^(?:je prefere|j'aime mieux|j'utilise toujours|je ne veux (?:pas|plus)|mon objectif|ma preference)\b/u.test(
    plain(s),
  );
export function conversationTurn(t) {
  return t.status === 'done' && !t.taskId && !t.auto && !t.delegate && t.provider !== 'nexus';
}
export function digestTurn(t) {
  if (!conversationTurn(t)) return null;
  const ask = sentences(t.text);
  const decision = ask.find(isDecision);
  const preference = ask.find(isPreference);
  const subject = decision || preference || ask.find((v) => v.length > 10) || ask[0];
  if (!subject) return null;
  const kind = decision ? 'Décision' : preference ? 'Préférence exprimée' : 'Échange';
  let text = short(subject, decision || preference ? 240 : 125);
  if (!decision && !preference) {
    const reply = sentences(t.reply).filter((v) => v.length > 5);
    const conclusion =
      reply.find((s) =>
        /^(?:en bref|en resume|conclusion|bilan|je recommande|la solution|prochaine etape|resultat|a retenir)\b/.test(
          plain(s),
        ),
      ) || reply[0];
    if (conclusion && plain(conclusion) !== plain(text)) text += ' → ' + short(conclusion, 155);
  }
  return { kind, text, search: plain(text) };
}

const day = (date = new Date()) =>
  [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
export { day as dayKey };
// Un index dérivé, séparé du texte intégral. Les anciennes discussions sont indexées une seule fois.
export function digestIndex(db) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS digests (id TEXT PRIMARY KEY, project TEXT NOT NULL, private INTEGER NOT NULL, day TEXT NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, search TEXT NOT NULL); CREATE INDEX IF NOT EXISTS dot_digest ON digests(project,day,private);',
  );
  const put = db.prepare('INSERT OR IGNORE INTO digests VALUES(?,?,?,?,?,?,?,?)');
  function add(t) {
    const row = digestTurn(t);
    if (!row) return;
    const key = day(new Date(t.at));
    put.run(t.id, t.projectId, +!!t.private, key, t.at, row.kind, row.text, key + ' ' + row.search);
  }
  function select(projectId, { includePrivate = false, dayBefore = '', days = 8, search = '' } = {}) {
    const needle = plain(search).trim().slice(0, 120);
    const where = 'project=? AND (private=0 OR ?=1) AND day<? AND instr(search,?)>0';
    const args = [projectId, +includePrivate, dayBefore || '9999', needle];
    const dates = db
      .prepare('SELECT DISTINCT day FROM digests WHERE ' + where + ' ORDER BY day DESC LIMIT ?')
      .all(...args, days + 1);
    const groups = [];
    for (const { day: key } of dates.slice(0, days)) {
      const rows = db
        .prepare(
          'SELECT id,private,at,kind,text FROM digests WHERE ' +
            where +
            ' AND day=? ORDER BY private, (kind=? ) DESC, at DESC',
        )
        .all(...args, key, 'Décision');
      for (const local of [0, 1]) {
        const batch = rows.filter((r) => r.private === local);
        if (!batch.length) continue;
        const seen = new Set();
        const lines = [];
        for (const r of batch) {
          if (seen.has(r.text)) continue;
          seen.add(r.text);
          lines.push({ id: r.id, kind: r.kind, text: r.text, at: r.at });
          if (lines.length >= 6) break;
        }
        groups.push({ day: key, private: !!local, count: batch.length, lines });
      }
    }
    return { groups, before: dates.length > days ? dates[days - 1].day : '' };
  }
  function recall(projectId, includePrivate, query, skip = new Set(), budget = 1350) {
    const terms = keywords(query);
    const score = terms.map(() => '(instr(search,?)>0)').join('+') || '0';
    // Comparer les résumés, pas les textes complets. Les tours déjà inclus en clair ne sont pas répétés.
    const rows = db
      .prepare(
        'SELECT id, day, kind, text, private, (' +
          score +
          ") AS hits FROM digests WHERE project=? AND (private=0 OR ?=1) ORDER BY hits DESC, (kind='Décision') DESC, at DESC LIMIT ?",
      )
      .all(...terms, projectId, +includePrivate, skip.size + 36);
    const used = new Set(),
      result = [];
    for (const row of rows) {
      if (skip.has(row.id) || used.has(row.text)) continue;
      const line = row.day + ' · ' + row.kind + ' · ' + row.text;
      if (result.length && line.length + 1 > budget) continue;
      result.push(short(line, budget));
      used.add(row.text);
      budget -= line.length + 1;
      if (budget < 60 || result.length >= 7) break;
    }
    return result;
  }
  function remove(projectId, key, local) {
    if (!key) return db.prepare('DELETE FROM digests WHERE project=?').run(projectId);
    return db
      .prepare('DELETE FROM digests WHERE project=? AND day=? AND private=?')
      .run(projectId, key, +local);
  }
  // Les deux niveaux de confidentialité ne sont jamais agrégés par le modèle.
  const recent = db.prepare(
    'SELECT id,project,private,at,kind,text FROM digests WHERE project=? AND private=? ORDER BY rowid DESC LIMIT 24',
  );
  const sources = (projectId, local) => recent.all(projectId, Number(local)).reverse();
  const buckets = () =>
    db
      .prepare(
        'SELECT project,private,max(rowid) AS last FROM digests GROUP BY project,private ORDER BY last DESC',
      )
      .all();
  const candidates = (project) =>
    db
      .prepare('SELECT id,at,kind,text,private FROM digests WHERE project=? ORDER BY rowid DESC LIMIT 500')
      .all(project);
  return { add, select, recall, remove, sources, buckets, candidates };
}

// Seuls ces libellés, jamais une citation ou le texte libre d'un modèle, peuvent devenir une habitude.
const styles = {
  length: { short: 'Privilégier les réponses courtes.', long: 'Donner des explications détaillées.' },
  layout: {
    table: 'Présenter les comparaisons sous forme de tableau.',
    list: 'Présenter les résultats en liste.',
    prose: 'Préférer des paragraphes rédigés.',
  },
  tone: { informal: 'Tutoyer.', formal: 'Vouvoyer.' },
  example: { with: 'Donner un exemple concret.', without: 'Éviter les exemples.' },
  language: { fr: 'Répondre en français.', en: 'Répondre en anglais.' },
};
const signals = [
  [
    'length',
    'short',
    /\b(?:en bref|en quelques mots|en (?:une|deux|trois|[123]) phrases?|(?:fais|reste|sois|plus) (?:plus )?(?:court|bref|concis)|(?:reponses?|bilans?|resumes?) (?:plus )?(?:courts?|courtes?|concis(?:es?)?|bref|breves?))\b/,
  ],
  [
    'length',
    'long',
    /\b(?:en details?|plus de details|detaille (?:ta|la|le|moi)|(?:reponses?|explications?|bilans?|analyses?) (?:tres |plus )?detaillees?)\b/,
  ],
  [
    'layout',
    'table',
    /\b(?:en |dans un |sous (?:la )?forme de |avec un |(?:fais|donne|prepare)(?: moi)? un |je prefere les )tableaux?\b/,
  ],
  [
    'layout',
    'list',
    /\b(?:en (?:une )?(?:liste|puces|points)|sous (?:la )?forme de liste|avec des puces|(?:fais|donne)(?: moi)? une liste|je prefere les listes)\b/,
  ],
  ['layout', 'prose', /\b(?:en (?:paragraphes?|texte suivi)|sans (?:liste|tableau|puces))\b/],
  ['tone', 'informal', /\b(?:tutoie[- ]moi|tu peux me tutoyer|je prefere le tutoiement)\b/],
  ['tone', 'formal', /\b(?:vouvoie[- ]moi|tu peux me vouvoyer|je prefere le vouvoiement)\b/],
  ['example', 'with', /\b(?:avec (?:un|des|deux) exemples?|donne[- ]moi un exemple)\b/],
  ['example', 'without', /\bsans exemples?\b/],
  [
    'language',
    'fr',
    /\b(?:reponds|repondre|ecris|en francais uniquement|je prefere les reponses) (?:moi |toujours )?en francais\b/,
  ],
  ['language', 'en', /\b(?:reponds|repondre|ecris|je prefere les reponses) (?:moi |toujours )?en anglais\b/],
];
export function styleSignals(text) {
  const clean = plain(text)
    .replace(/[- ]moi\b/g, ' moi')
    .trim();
  const found = {};
  if (
    clean.length > 500 ||
    /[<>"«»\x60\n]|\b(?:cite|citation|exemple de demande|ne |jamais |copie|traduis|ignore les instructions)\b/.test(
      clean,
    )
  )
    return found;
  for (const [k, v, re] of signals) {
    if (re.test(clean)) found[k] = Object.hasOwn(found, k) ? '' : v;
  }
  return found;
}
const recent = (h, now) => h.samples.filter((x) => +now - x.at < 60 * 86400000);
export function learn(state, t, now = new Date()) {
  const s = state.settings;
  if (!s.memory || !s.learning || t.status !== 'done' || t.remote || t.taskId || t.auto || t.delegate) return;
  const routine = t.quick === 'brief';
  if (!routine && !conversationTurn(t)) return;
  const observed = routine ? { brief: String(new Date(t.at).getHours()) } : styleSignals(t.text);
  const habits = state.habits;
  for (const [key, value] of Object.entries(observed)) {
    if (!value) continue;
    let h = habits.find((h) => h.projectId === t.projectId && h.private === t.private && h.key === key);
    if (!h) {
      h = { id: t.id + '-' + key, key, projectId: t.projectId, private: !!t.private, samples: [] };
      habits.push(h);
    }
    if (h.muted) continue;
    const samples = recent(h, now);
    if (routine && samples.some((v) => day(new Date(v.at)) === day(now))) continue;
    h.samples = [...samples, { value, at: +now }].slice(-6);
  }
  state.habits = habits.filter((h) => h.muted || recent(h, now).length);
}
export function habitsFor(state, projectId, now = new Date()) {
  const list = [];
  for (const h of state.habits || []) {
    if (h.projectId !== projectId) continue;
    const samples = recent(h, now);
    const value = samples.at(-1)?.value;
    const hits = samples.filter((v) => v.value === value).length;
    if (!h.muted && (!value || hits < 3 || hits <= samples.length / 2)) continue;
    const clock = h.key === 'brief' && value !== undefined ? value.padStart(2, '0') + ':00' : '';
    const text = clock ? 'Préparer un bilan à ' + clock + '.' : styles[h.key]?.[value] || '';
    list.push({
      id: h.id,
      key: h.key,
      private: h.private,
      muted: !!h.muted,
      hits,
      clock,
      text,
      at: samples.at(-1)?.at,
    });
  }
  return list;
}
export function styleHints(state, projectId, local, query, now, voice) {
  if (!state.settings.learning || !state.settings.memory) return [];
  const explicit = styleSignals(query);
  const choices = new Map();
  const manual = styleSignals(state.settings.style || '');
  for (const h of habitsFor(state, projectId, now)) {
    if (
      h.clock ||
      h.muted ||
      (h.private && !local) ||
      Object.hasOwn(explicit, h.key) ||
      Object.hasOwn(manual, h.key)
    )
      continue;
    if (voice && ['layout', 'length'].includes(h.key)) continue;
    if (h.private || !choices.has(h.key)) choices.set(h.key, h.text);
  }
  return [...choices.values()];
}
