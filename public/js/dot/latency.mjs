// Délais uniquement sur cet appareil. Ni texte, ni identifiant, ni heure d’appel.
const key = 'nexus.dot.delais';
const parts = ['pause', 'transcription', 'debut', 'phrase', 'son'];
const kinds = ['direct', 'local', 'distant'];
function read() {
  try {
    const rows = JSON.parse(localStorage.getItem(key) || '[]');
    return rows
      .filter(
        (r) =>
          kinds.includes(r?.kind) &&
          parts.every((k) => Number.isSafeInteger(r[k]) && r[k] >= 0 && r[k] <= 300000),
      )
      .slice(-40)
      .map((r) => ({ kind: r.kind, ...Object.fromEntries(parts.map((k) => [k, r[k]])) }));
  } catch {
    return [];
  }
}
export function clearLatency() {
  try {
    localStorage.removeItem(key);
  } catch {}
}
export function startLatency(pause, clock = () => performance.now()) {
  const end = clock();
  let asked,
    first,
    prepared,
    done = false,
    kind = 'direct';
  return {
    asked() {
      asked ??= clock();
    },
    first(provider) {
      if (first !== undefined) return;
      first = clock();
      kind =
        provider === 'nexus' || !provider
          ? 'direct'
          : ['cpu', 'local'].includes(provider)
            ? 'local'
            : 'distant';
    },
    prepared() {
      prepared ??= clock();
    },
    playing() {
      if (done || [asked, first, prepared].some((v) => v === undefined)) return;
      done = true;
      const ticks = [end - pause, end, asked, first, prepared, clock()];
      const row = { kind };
      for (const [i, k] of parts.entries()) {
        const v = Math.round(ticks[i + 1] - ticks[i]);
        if (!Number.isFinite(v) || v < 0 || v > 300000) return;
        row[k] = v;
      }
      try {
        localStorage.setItem(key, JSON.stringify([...read().slice(-39), row]));
      } catch {}
      return row;
    },
  };
}
export function latencySummary() {
  const rows = read();
  const totals = (r) => parts.reduce((sum, k) => sum + r[k], 0);
  return kinds
    .map((kind) => {
      const same = rows.filter((r) => r.kind === kind);
      if (!same.length) return null;
      const values = same.map(totals).sort((a, b) => a - b);
      const n = same.length;
      return {
        kind,
        n,
        median: Math.round((values[(n - 1) >> 1] + values[n >> 1]) / 2),
        p90: values[Math.ceil(0.9 * n) - 1],
        last: { ...same.at(-1), total: totals(same.at(-1)) },
      };
    })
    .filter(Boolean);
}
export function latencyPanel() {
  const labels = { direct: 'Réponse directe', local: 'Modèle local', distant: 'Modèle en ligne' };
  const ms = (v) =>
    v < 1000 ? v + ' ms' : (v / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 2 }) + ' s';
  const stats = latencySummary();
  return (
    '<section class="dn-card dn-stack" data-latency><h3>Délai avant la voix</h3>' +
    (stats.length
      ? stats
          .map(
            ({ kind, n, last, median, p90 }) =>
              '<div><strong>' +
              labels[kind] +
              ' · ' +
              ms(last.total) +
              '</strong><p>Dernière réponse · silence ' +
              ms(last.pause) +
              ' · transcription restante ' +
              ms(last.transcription) +
              ' · premier texte ' +
              ms(last.debut) +
              ' · fin de phrase ' +
              ms(last.phrase) +
              ' · synthèse et décodage ' +
              ms(last.son) +
              '</p>' +
              '<small>' +
              n +
              ' mesure' +
              (n > 1 ? 's' : '') +
              ' · médiane ' +
              ms(median) +
              (n >= 10 ? ' · 90 % en moins de ' + ms(p90) : '') +
              '</small></div>',
          )
          .join('')
      : '<p>Appelle Dot, pose une question, puis reviens ici pour voir le délai.</p>') +
    '<small>De la fin de parole détectée au lancement du son par le navigateur, hors délai des haut-parleurs. En appui manuel, le chronomètre part au relâchement. Les 40 dernières mesures de cet appareil restent ici, sans texte ni audio.</small>' +
    (stats.length
      ? '<div><button class="dn-btn dn-text" type="button" data-cmd="clear-latency">Effacer les mesures</button></div>'
      : '') +
    '</section>'
  );
}
