import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { projects, sourceReader } from '../dot-hub/integration/nexus/personal.mjs';

const state = { projects: [{ id: 'gene', name: 'Archives' }] };
const reader = (reply, seen = []) =>
  projects({
    fetcher: async (url) => Response.json(url.endsWith('/quota') ? reply : state),
    sources: async (args) => {
      seen.push(args);
      return reply;
    },
  });

test('Dot · recherche dans tous les projets, origine et fraîcheur gardées, extraits filtrés', async () => {
  const seen = [];
  const r = reader(
    {
      generated: '2026-12-22T10:00:00Z',
      more: true,
      results: [
        {
          id: '0123456789ab',
          project: 'gene',
          title: 'Pierre EXEMPLE',
          kind: 'Personnes',
          proof: 'acte_lu',
          status: 'modifie',
          source: 'actes.json · l. 4',
          excerpt: 'Baptisé le 1er mars 1684. scan.jpg token=abcdef123456 a@b.fr',
        },
      ],
    },
    seen,
  );
  const x = await r.search({ recherche: '--tous Exemple' });
  assert.deepEqual(seen[0].slice(0, 4), ['chercher', '--mot', 'tous Exemple', '--tous']);
  assert.equal(x.resultats[0].projet, 'Archives');
  assert.equal(x.resultats[0].aJour, false);
  assert.match(x.resultats[0].extrait, /1er mars 1684/);
  assert.doesNotMatch(x.resultats[0].extrait, /scan\.jpg|abcdef123456|a@b\.fr/);
  await r.search({ recherche: 'Exemple', projet: 'gene' });
  assert.deepEqual(seen[1].slice(3, 5), ['--projet', 'gene']);
  await assert.rejects(r.search({ recherche: ' -- ' }), /Précise/);
  await r.source({ id: '0123456789ab', autour: '-baptême' });
  assert.deepEqual(seen[2].slice(0, 5), ['lire', '0123456789ab', '--tous', '--autour', 'baptême']);
  await assert.rejects(r.source({ id: '0123456789ab', autour: 'a', rubrique: 'b' }), /pas les deux/);
});

test('Dot · la commande reçoit la question telle quelle et ses refus sont expliqués', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dot-sources-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'outils'));
  writeFileSync(
    join(root, 'outils', 'nexus.mjs'),
    "if (process.argv[4] === 'rubrique') { console.error('[NEXUS] Rubrique introuvable. Essaie --autour ou --plan.'); process.exit(1); }\nif (process.argv[4] === 'non') { console.error('[NEXUS] Projet non disponible.'); process.exit(1); }\nconsole.log(JSON.stringify(process.argv.slice(2)));",
  );
  const run = sourceReader(root);
  const text = '"; calc & echo $(x) %PATH%';
  assert.deepEqual(await run(['chercher', text]), ['sources', 'chercher', text, '--json']);
  await assert.rejects(run(['chercher', 'non']), { message: 'Projet non disponible.', expose: true });
  await assert.rejects(run(['lire', 'rubrique']), /Essaie avec « autour »/);
  await assert.rejects(sourceReader()(['chercher']), /pas configurée/);
  await assert.rejects(sourceReader(join(root, 'absent'))(['chercher']), /indisponible/);
});

test('Dot · quotas lisibles, épuisé et inconnu distingués de zéro', async () => {
  const x = await reader({
    agy: {
      known: true,
      fiveHour: { remainingPct: 0, resetAt: '2026-12-22T13:00:00Z' },
      weekly: { remainingPct: 68 },
    },
    codex: { known: false },
    claude: { exhaustedUntil: '2026-12-22T13:00:00Z' },
  }).quotas();
  assert.equal(x.gemini.cinqHeures.restant, '0 %');
  assert.match(x.gemini.cinqHeures.retour, /22 décembre/);
  assert.equal(x.gemini.semaine.retour, '');
  assert.deepEqual(x.codex, { etat: 'inconnu' });
  assert.ok(x.claude.epuiseJusqua);
});
