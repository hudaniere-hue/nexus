import { hash, iso, norm, timeOf, trim, unique } from './core.mjs';
import { judgments, signalFor, verdict } from './judgment.mjs';
import { taskSignals } from './commitments.mjs';
import { buildPacket, checkCitations } from './prompt.mjs';

export function scanSignals(items, data, now) {
  const special = taskSignals(data.tasks, items, now);
  const direct = judgments(items, now).filter(
    (s) => s.priority >= 42 && (s.priority >= 90 || !s.at || now - timeOf(s.at) < 7 * 86400000),
  );
  const recent = [];
  for (const x of items) {
    if (
      x.kind === 'commit' &&
      x.head &&
      data.seen[x.key]?.head &&
      data.seen[x.key].head !== x.id &&
      !direct.some((s) => s.key === x.key && s.kind === 'revision')
    ) {
      recent.push(
        signalFor(
          'commit',
          52,
          'Nouvelle révision locale',
          x.title + ' · ' + trim(x.text, 185),
          'Vérifie si les derniers tests couvrent cette révision. Aucun déploiement n’est déduit du commit.',
          [x],
        ),
      );
    }
    if (x.kind !== 'session' || x.status !== 'done' || !x.text || !['success', 'unknown'].includes(verdict(x)))
      continue;
    const prior = data.seen[x.key]?.sessions?.[x.id];
    if (
      ['running', 'queued'].includes(prior?.status) &&
      prior.version !== x.version &&
      !special.some((s) => s.evidence.includes(x.id))
    ) {
      recent.push(
        signalFor(
          'complete',
          57,
          'Un tour vient de se terminer',
          (x.agent || 'Un agent') + ' · ' + trim(x.text, 185),
          'Vérifie le résultat annoncé dans le fil avant de poursuivre.',
          [x],
        ),
      );
    }
  }
  return [...special, ...direct, ...recent].sort(
    (a, b) => b.priority - a.priority || timeOf(b.at) - timeOf(a.at),
  );
}
export function dismissal(data, id, now) {
  return data.signals.some((x) => x.id === id && (!x.until || timeOf(x.until) > now));
}
export function published(signals, items, data, now) {
  const valid = signals
    .filter((x) => !dismissal(data, x.id, now))
    .sort((a, b) => b.priority - a.priority || timeOf(b.at) - timeOf(a.at));
  return valid
    .map((s) => ({ ...s, refs: s.evidence.map((id) => items.find((x) => x.id === id)).filter(Boolean) }))
    .slice(0, 12);
}
export function baseline(items, now, last = 0) {
  const sessions = Object.fromEntries(
    items.filter((x) => x.kind === 'session').map((x) => [x.id, { status: x.status, version: x.version }]),
  );
  const head = items.find((x) => x.kind === 'commit' && x.head)?.id || '';
  const docs = items.filter((x) => ['state', 'next', 'journal', 'release', 'issue'].includes(x.kind));
  // Ignorer les horodatages et espaces modifiés seuls. Un changement de mise
  // en forme ne justifie pas une nouvelle analyse payée sur le forfait.
  const evidence = hash(
    docs
      .map((x) => [
        x.kind,
        x.kind === 'journal' ? '' : x.id,
        norm(x.title && x.kind !== 'journal' ? x.title : ''),
        norm(x.text),
      ])
      .sort(),
  );
  return { at: iso(now), sessions, head, evidence, analysis: last };
}

// Aucun modèle sur la première observation, une absence de changement, une
// erreur de lecture ou un constat urgent que le moteur local sait déjà formuler.
export function candidate({ config, items, ok, unavailable, warnings, data, now, automatic, local }) {
  if (
    config.silence ||
    config.paused ||
    !['luna', 'helium', 'qwen'].includes(config.observe) ||
    automatic >= config.budget
  )
    return null;
  const g = config.grants.find((g) => g.key === config.backgroundSource);
  const cloud = config.observe !== 'qwen';
  if (
    !g ||
    !ok.includes(g.key) ||
    unavailable.length ||
    warnings.some((w) => w.startsWith(g.name + ' · ')) ||
    !['project', 'github'].includes(g.kind) ||
    (cloud && (!config.online || !g.share)) ||
    (!cloud && !config.qwen)
  )
    return null;
  if (config.backgroundConsent !== hash([config.observe, g, config.budget, config.backgroundProfile]))
    return null;
  const seen = data.seen[g.key];
  const proof = items.filter(
    (x) =>
      x.key === g.key &&
      ['state', 'next', 'journal', 'release', 'issue'].includes(x.kind) &&
      (!cloud || !x.localOnly),
  );
  if (
    !seen ||
    !proof.length ||
    seen.evidence === baseline(proof, now).evidence ||
    (seen.analysis && now - seen.analysis < 2 * 3600000) ||
    local.some((x) => x.priority >= 85 && x.key === g.key)
  )
    return null;
  const packet = buildPacket({
    question: 'Relève un écart, une occasion ou une prochaine étape utile passée inaperçue.',
    initiative: true,
    items: proof,
    now,
    cloud,
  });
  if (!packet.refs.length) return null;
  return { model: config.observe, effort: 'low', grants: [g], packet, profile: config.backgroundProfile };
}
export function asInitiative(result, refs) {
  const text = result.text.trim();
  if (!text || /^silence\b/i.test(text) || checkCitations(text, refs)) return null;
  const ids = unique([...text.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])));
  if (!ids.length) return null;
  const cited = ids.map((n) => refs[n - 1]).filter((x) => x);
  if (!cited.length) return null;
  return signalFor(
    'idea',
    65,
    'Une piste à vérifier',
    trim(
      text.replace(/\[(\d+)\]/g, (_, n) => '[' + (ids.indexOf(Number(n)) + 1) + ']'),
      650,
    ),
    'Examine les extraits avant de décider. Rien n’a été modifié.',
    cited,
  );
}
