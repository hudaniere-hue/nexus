// Écrire à Dot depuis le téléphone : même profil, mêmes outils et même modèle que le Hub, sans l'ouvrir.
// Un seul fil à la fois. Le processus d'Antigravity reste chaud dix minutes, puis se ferme.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { check, trim } from '../../src/core.mjs';
import { runtimeRoot } from '../../src/store.mjs';
import { binary, inspect } from '../../src/providers/cli.mjs';
import { checkConfig, inAgyProfile } from '../../src/providers/helium.mjs';
import { hubVersion } from './hub.mjs';
import { readOwn, replaceOwn } from './notebook.mjs';
import { imageDirectory, prepareHub } from './policy.mjs';

export const MODEL = 'gemini-helium-medium';
const conversation = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const activity = {
  dot_bilan: 'Je regarde où en sont tes agents…',
  dot_t3_fils: 'Je regarde tes fils…',
  dot_t3_fil: 'Je lis ce fil…',
  dot_projet: 'Je lis l’état du projet…',
  dot_chercher: 'Je cherche dans tes projets…',
  dot_lire_source: 'Je lis la fiche…',
  dot_souvenirs: 'Je cherche dans mes souvenirs…',
  dot_quotas: 'Je regarde tes quotas…',
  dot_suivre: 'Je prépare le suivi…',
  dot_rappeler: 'Je note le rappel…',
};
// Loin du Mac, personne ne peut valider une commande : elles sont refusées d'office. Les refus du profil restent.
const settings = (cwd) =>
  JSON.stringify({
    useG1Credits: false,
    trustedWorkspaces: [cwd],
    permissions: {
      deny: ['command(*)', 'write_file(*)', 'execute_url(*)', 'download_url(*)', 'unsandboxed(*)'],
    },
  });
const flags = (cwd) => [
  '--no-server',
  '--model',
  MODEL,
  '--disable-slash-commands',
  '--settings',
  settings(cwd),
];

/** Démarre Antigravity dans le profil de Dot. Rend le processus prêt à recevoir des messages. */
export async function launch(id, root = join(runtimeRoot(), 'hub')) {
  prepareHub(root, await imageDirectory());
  return inAgyProfile(root, async (profile) => {
    await checkConfig();
    await checkConfig(join(profile.env.HOME, '.gemini', 'antigravity-cli', 'settings.json'));
    check(
      hubVersion(await inspect('agy', '--version', undefined, profile)),
      'Antigravity a changé de version et Dot ne la connaît pas encore.',
      503,
    );
    const args = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--print-timeout', '170s'];
    return spawn(binary('agy'), [...flags(profile.cwd), ...args, ...(id ? ['--conversation', id] : [])], {
      cwd: profile.cwd,
      env: profile.env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
  });
}
/** Fils enregistrés dans le profil de Dot, du plus récent au plus ancien. */
export function parseThreads(text) {
  return String(text)
    .split(/\r?\n/)
    .map((l) =>
      /^([0-9a-f-]{36})\s{2,}\S+ \S+\s{2,}(\d{4}-\d\d-\d\d \d\d:\d\d)\s{2,}(\S+)\s{2,}(.+?)\s*$/.exec(l),
    )
    .filter((m) => m && conversation.test(m[1]))
    .map(([, id, date, status, title]) => ({ id, date, status, titre: trim(title, 90) }))
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 12);
}
async function savedThreads(root = join(runtimeRoot(), 'hub')) {
  return inAgyProfile(root, async (profile) => {
    const child = spawn(binary('agy'), ['conversations', 'list'], {
      cwd: profile.cwd,
      env: profile.env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 20000,
    });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d) => (out += d));
    await new Promise((ok, no) => child.once('close', ok).once('error', no));
    return parseThreads(out);
  });
}

export function phoneChat({
  file = join(runtimeRoot(), 'telephone.json'),
  start = launch,
  threads = savedThreads,
  idle = 600000,
  limit = 180000,
} = {}) {
  let saved;
  let child, pending, busy, rest;
  let stopping = false,
    leaving = false;
  let status = '',
    partial = '';
  const fresh = () => ({ schema: 1, id: '', titre: '', pc: false, messages: [] });
  function load() {
    if (saved) return saved;
    try {
      const data = JSON.parse(readOwn(file) || 'null');
      saved = data?.schema === 1 && Array.isArray(data.messages) ? data : fresh();
    } catch {
      saved = fresh();
    }
    // Un arrêt pendant une réponse : ne jamais renvoyer la question tout seul.
    const last = saved.messages.at(-1);
    if (last?.de === 'moi' && !last.fini) last.fini = 'interrompu';
    return saved;
  }
  function keep(next) {
    next.messages = next.messages.slice(-80);
    // Le fil complet reste chez Antigravity. Ici, seulement de quoi l'afficher.
    while (next.messages.length > 2 && Buffer.byteLength(JSON.stringify(next)) > 150000) next.messages.shift();
    replaceOwn(file, readOwn(file), JSON.stringify(next));
    saved = next;
  }
  function release(now = false) {
    clearTimeout(rest);
    const old = child;
    child = null;
    if (!old) return;
    old.stdin.end();
    // Après une coupure, ne pas laisser deux processus écrire dans le même fil.
    if (now) old.kill();
    else setTimeout(() => old.kill(), 4000).unref();
  }
  async function ready() {
    clearTimeout(rest);
    if (child) return child;
    const c = await start(load().id);
    child = c;
    c.stdin.on('error', () => {});
    // Un processus qu'on vient de quitter se ferme plus tard : il ne doit pas couper la question suivante.
    const lost = () => pending?.c === c && pending.reject(Error());
    c.once('error', lost);
    c.once('close', () => {
      if (child === c) child = null;
      lost();
    });
    createInterface({ input: c.stdout }).on('line', (line) => {
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        return;
      }
      if (child !== c) return;
      if (conversation.test(m.conversation_id || '') && load().id !== m.conversation_id)
        keep({ ...load(), id: m.conversation_id });
      const step = m.step_update;
      if (step?.step_type === 'tool' && step.state === 'ACTIVE') {
        partial = '';
        status = activity[step.tool_info?.parameters?.ToolName] || 'Je m’en occupe…';
      }
      if (step?.text_delta) partial = (partial + step.text_delta).slice(0, 20000);
      if (m.result) pending?.resolve(m.result);
    });
    return c;
  }
  async function turn(text) {
    status = 'Dot réfléchit…';
    partial = '';
    let guard;
    try {
      const c = await ready();
      if (stopping || child !== c) throw Error();
      const answer = new Promise((resolve, reject) => (pending = { c, resolve, reject }));
      guard = setTimeout(() => pending?.reject(Error()), limit);
      c.stdin.write(JSON.stringify({ event: 'user', message: { content: text } }) + '\n');
      const r = await answer;
      const reply = typeof r.response === 'string' ? r.response.trim().slice(0, 20000) : '';
      if (!/^(success|completed|ok)$/i.test(r.status || '') || !reply) throw Error();
      done('ok', reply);
      rest = setTimeout(release, leaving ? 0 : idle);
      rest.unref?.();
    } catch (e) {
      release(true);
      // Un outil a pu agir avant la coupure : le dire plutôt que proposer de recommencer.
      done('interrompu', '', e?.expose ? e.message : '');
    } finally {
      clearTimeout(guard);
      pending = null;
      busy = null;
      stopping = leaving = false;
      status = partial = '';
    }
  }
  function done(end, reply, reason = '') {
    const next = structuredClone(load());
    const last = next.messages.findLast((m) => m.de === 'moi');
    if (last) Object.assign(last, { fini: end, ...(reason ? { raison: reason } : {}) });
    if (reply) next.messages.push({ de: 'dot', texte: reply, a: new Date().toISOString() });
    keep(next);
  }
  const free = () => check(!busy, 'Dot répond déjà. Attends la fin ou arrête sa réponse.', 409);
  return {
    // Le Mac veut ouvrir Dot : rendre le fil, tout de suite ou dès la fin de la réponse en cours.
    release: () => {
      if (busy) leaving = true;
      else release();
      return { occupe: !!busy };
    },
    state: ({ hub } = {}) => {
      const s = load();
      return {
        messages: s.messages.map(({ de, texte, a, fini, raison }) => ({ de, texte, a, fini, raison })),
        titre: s.titre,
        occupe: !!busy,
        statut: busy ? status : '',
        partiel: busy ? partial : '',
        ouvertSurPc: !!(hub && s.pc),
      };
    },
    send: ({ texte, cle, hub }) => {
      check(
        typeof texte === 'string' && texte.trim() && texte.length <= 4000,
        'Écris de 1 à 4 000 caractères.',
      );
      check(typeof cle === 'string' && /^[\w-]{8,64}$/.test(cle), 'Message non identifié. Recharge la page.');
      // Le téléphone peut renvoyer la même demande après une coupure réseau.
      if (load().messages.some((m) => m.cle === cle)) return { recu: true };
      free();
      check(
        !(hub && load().pc),
        'Ce fil est ouvert sur le Mac. Ferme Dot là-bas ou commence un nouveau fil ici.',
        409,
      );
      const next = structuredClone(load());
      next.messages.push({ de: 'moi', texte: texte.trim(), a: new Date().toISOString(), cle });
      keep(next);
      busy = turn(texte.trim());
      return { recu: true };
    },
    stop: async () => {
      const current = busy;
      if (current) {
        stopping = true;
        pending?.reject(Error());
        release(true);
        await current;
      }
      return { arrete: !!current };
    },
    fresh: () => {
      free();
      release();
      keep(fresh());
      return {};
    },
    list: async ({ hub } = {}) => {
      if (hub) return { ouvertSurPc: true, fils: [] };
      return { fils: await threads().catch(() => []) };
    },
    resume: async ({ id, hub }) => {
      free();
      check(!hub, 'Dot est ouvert sur le Mac. Ferme-le avant de reprendre un de ses fils.', 409);
      const thread = (await threads()).find((t) => t.id === id);
      check(thread, 'Ce fil n’est plus disponible.', 404);
      check(!/run/i.test(thread.status), 'Ce fil est en cours ailleurs.', 409);
      free();
      release();
      keep({ ...fresh(), id: thread.id, titre: thread.titre, pc: true });
      return { titre: thread.titre };
    },
    close: async () => {
      stopping = !!busy;
      pending?.reject(Error());
      release(true);
      await busy;
    },
    get busy() {
      return !!busy;
    },
  };
}
