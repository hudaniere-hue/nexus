import { base, readPrivacy } from './nexus.mjs';
import { check, fail, trim, iso, timeOf, getJSON, boundedText } from '../core.mjs';

// Le connecteur existant appartient à V5. Ses éléments ne deviennent pas
// des preuves de conversation. Il n'est jamais consulté par une veille.
export function privateInbox({ privacy = readPrivacy, fetcher = fetch } = {}) {
  const modes = () => {
    const p = privacy();
    if (p.locked) return {};
    return { ...p.inbox };
  };
  async function checkSource(kind, mode, signal) {
    check(
      ['agenda', 'courrier'].includes(kind) && ['files', 'outlook'].includes(mode) && modes()[kind] === mode,
      'Cet accès n’est plus autorisé par NEXUS.',
      403,
    );
    const status = await getJSON(base + '/api/dot/status', {
      signal,
      fetcher,
      headers: { 'X-Nexus-Client': 'dot-v6' },
    });
    check(
      status.configured &&
        status.enabled &&
        status.allowed &&
        !status.remote &&
        !status.paused &&
        modes()[kind] === mode,
      'Lecture indisponible. Vérifie la pause et les sources de Dot dans NEXUS.',
      403,
    );
  }
  async function read(kind, mode, signal) {
    await checkSource(kind, mode, signal);
    signal.throwIfAborted();
    const res = await fetcher(base + '/api/dot/inbox', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Nexus-Client': 'dot-v6' },
      body: JSON.stringify({ kind }),
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.any([signal, AbortSignal.timeout(21000)]),
    });
    if (!res.ok)
      throw fail(
        'Lecture impossible via NEXUS. Pour Outlook classique, l’application doit déjà être ouverte.',
        503,
      );
    const data = JSON.parse(await boundedText(res, 230000));
    check(data.kind === kind && Array.isArray(data.items), 'Réponse de source inattendue.', 502);
    await checkSource(kind, mode, signal);
    signal.throwIfAborted();
    const rows = data.items
      .filter((x) => timeOf(x.at))
      .slice(0, 50)
      .map((x) => ({
        title: trim(x.title || 'Sans titre', 220),
        at: iso(x.at),
        ...(kind === 'agenda'
          ? { allDay: x.allDay === true }
          : { from: trim(x.from, 130), unread: x.unread === true }),
      }));
    return { rows, kind, mode, ignored: Number.isSafeInteger(data.ignored) ? data.ignored : 0 };
  }
  return { modes, read };
}
