import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { binary, cleanEnv } from '../providers/cli.mjs';
import { boundedText, check, fail, getJSON, iso, trim, uid } from '../core.mjs';
import { runtimeRoot } from '../store.mjs';

const services = new Map([
  ['gmail', ['Gmail', 'gmail.metadata']],
  ['calendar', ['Google Agenda', 'calendar.events.readonly']],
  ['tasks', ['Google Tasks', 'tasks.readonly']],
  ['drive', ['Google Drive', 'drive.metadata.readonly']],
]);
function service(key) {
  return check(services.get(key), 'Service Google inconnu.');
}
const random = () => randomBytes(32).toString('base64url');
const clientFile = () => join(runtimeRoot(), 'google-client.json');
export function googlePlugins(list) {
  check(Array.isArray(list), 'Catalogue de plugins illisible.');
  const known = {
    gmail: 'Gmail',
    gdrive: 'Drive',
    gcalendar: 'Agenda',
    gcal: 'Agenda',
    gtasks: 'Tasks',
    'google-calendar': 'Agenda',
    'google-drive': 'Drive',
    'google-tasks': 'Tasks',
  };
  return [
    ...new Set(
      list.filter((p) => p?.enabled === true && Object.hasOwn(known, p.name)).map((p) => known[p.name]),
    ),
  ];
}
async function plugins(signal) {
  try {
    const { stdout } = await promisify(execFile)(binary('agy'), ['--no-server', 'plugin', 'list', '--json'], {
      env: cleanEnv(),
      windowsHide: true,
      timeout: 12000,
      maxBuffer: 150000,
      signal,
    });
    return googlePlugins(JSON.parse(stdout));
  } catch {
    signal.throwIfAborted();
    return null;
  }
}
function browser(url) {
  check(new URL(url).origin === 'https://accounts.google.com', 'Adresse Google inattendue.');
  const program =
    process.platform === 'win32' ? join(process.env.SystemRoot, 'explorer.exe') : '/usr/bin/open';
  return new Promise((ok, no) => {
    const child = spawn(program, [url], { shell: false, stdio: 'ignore', windowsHide: true, detached: true });
    child.once('error', no);
    child.once('spawn', () => {
      child.unref();
      ok();
    });
  });
}
async function desktopClient() {
  try {
    const config = await readFile(clientFile(), 'utf8');
    return JSON.parse(config).installed;
  } catch {
    throw fail('Client OAuth de bureau manquant. Voir la configuration Google dans le guide Dot.');
  }
}

// Un client de bureau appartenant au propriétaire. Aucun jeton récupéré
// dans un autre logiciel et aucun accès hors connexion demandé.
export async function authorize(
  key,
  signal,
  { client = desktopClient, fetcher = fetch, launch = browser } = {},
) {
  const scope = 'https://www.googleapis.com/auth/' + service(key)[1];
  const credentials = await client();
  check(
    /^[\w.-]+\.apps\.googleusercontent\.com$/.test(credentials?.client_id) &&
      typeof credentials?.client_secret === 'string' &&
      credentials.client_secret,
    'Client OAuth de bureau invalide.',
  );
  const state = random(),
    verifier = random(),
    result = Promise.withResolvers();
  let redirect,
    done = false;
  const server = createServer({ requestTimeout: 10000, headersTimeout: 5000 }, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    const reject = () => res.writeHead(400).end('Retour refusé.');
    if (
      done ||
      !redirect ||
      req.method !== 'GET' ||
      req.headers.host !== new URL(redirect).host ||
      !req.url.startsWith('/callback?')
    )
      return reject();
    const params = new URLSearchParams(req.url.slice(10));
    if (params.get('state') !== state) return reject();
    done = true;
    res.end('Retour reçu. Tu peux revenir dans Dot.');
    result.resolve(params.get('error') ? null : params.get('code'));
  });
  const limit = AbortSignal.any([signal, AbortSignal.timeout(180000)]);
  const abort = () => result.resolve(null);
  limit.addEventListener('abort', abort, { once: true });
  try {
    await new Promise((ok, no) => {
      server.once('error', no);
      server.listen(0, '127.0.0.1', ok);
    });
    redirect = 'http://127.0.0.1:' + server.address().port + '/callback';
    const query = new URLSearchParams({
      client_id: credentials.client_id,
      redirect_uri: redirect,
      response_type: 'code',
      scope,
      state,
      access_type: 'online',
      prompt: 'select_account',
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    limit.throwIfAborted();
    await launch('https://accounts.google.com/o/oauth2/v2/auth?' + query);
    const code = await result.promise;
    limit.throwIfAborted();
    check(code, 'Connexion Google annulée.', 403);
    const response = await fetcher('https://oauth2.googleapis.com/token', {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.any([limit, AbortSignal.timeout(12000)]),
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        client_id: credentials.client_id,
        client_secret: credentials.client_secret,
        redirect_uri: redirect,
      }),
    });
    const t = JSON.parse(await boundedText(response, 20000));
    check(
      t.scope === scope &&
        t.token_type === 'Bearer' &&
        typeof t.access_token === 'string' &&
        t.access_token &&
        Number.isFinite(t.expires_in) &&
        t.expires_in > 60,
      'Autorisation Google inattendue. Aucune lecture.',
      403,
    );
    return { token: t.access_token, ttl: Math.min(t.expires_in - 30, 3600) * 1000 };
  } finally {
    limit.removeEventListener('abort', abort);
    server.close();
    server.closeAllConnections();
  }
}

const clean = (value) =>
  trim(String(value ?? '').replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' '), 170);
const stamp = (value) => new Date(value).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
function eventTime(value) {
  return value?.dateTime ? stamp(value.dateTime) : clean(value?.date);
}
export async function readGoogle(key, token, signal, now, fetcher = fetch) {
  service(key);
  const get = (url, options) =>
    getJSON(url + '?' + new URLSearchParams(options), {
      headers: { Authorization: 'Bearer ' + token },
      signal,
      fetcher,
      timeout: 12000,
      max: 350000,
    });
  if (key === 'gmail') {
    const base = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
    const list = await get(base, { labelIds: 'INBOX', maxResults: 8, fields: 'messages(id)' });
    return Promise.all(
      (list.messages || []).slice(0, 8).map(async ({ id }) => {
        check(/^[a-z0-9]+$/i.test(id), 'Identifiant de message inattendu.');
        const m = await get(base + '/' + id, [
          ['format', 'metadata'],
          ['metadataHeaders', 'From'],
          ['metadataHeaders', 'Subject'],
          ['fields', 'payload(headers),internalDate,labelIds'],
        ]);
        const header = (name) => clean(m.payload?.headers?.find((h) => h.name.toLowerCase() === name)?.value);
        return [
          stamp(Number(m.internalDate)),
          m.labelIds?.includes('UNREAD') ? 'Non lu' : 'Lu',
          header('from'),
          header('subject') || 'Sans objet',
        ].join(' · ');
      }),
    );
  }
  if (key === 'calendar') {
    const r = await get('https://www.googleapis.com/calendar/v3/calendars/primary/events', {
      timeMin: iso(now),
      timeMax: iso(now + 7 * 86400000),
      singleEvents: true,
      orderBy: 'startTime',
      maxResults: 30,
      fields: 'items(summary,start,end,status)',
    });
    return (r.items || [])
      .filter((e) => e.status !== 'cancelled')
      .slice(0, 30)
      .map(
        (e) =>
          eventTime(e.start) +
          (e.start?.date ? ' · journée entière, fin exclue ' : ' → ') +
          eventTime(e.end) +
          ' · ' +
          (clean(e.summary) || 'Occupé'),
      );
  }
  if (key === 'tasks') {
    const r = await get('https://tasks.googleapis.com/tasks/v1/lists/@default/tasks', {
      showCompleted: false,
      showHidden: false,
      maxResults: 30,
      fields: 'items(title,due,status)',
    });
    return (r.items || [])
      .filter((t) => t.status === 'needsAction')
      .slice(0, 30)
      .map((t) => (t.due ? clean(t.due).slice(0, 10) : 'Sans échéance') + ' · ' + clean(t.title))
      .sort();
  }
  const r = await get('https://www.googleapis.com/drive/v3/files', {
    q: 'trashed = false',
    pageSize: 20,
    orderBy: 'modifiedTime desc',
    fields: 'files(name,modifiedTime)',
  });
  return (r.files || []).slice(0, 20).map((f) => stamp(f.modifiedTime) + ' · ' + clean(f.name));
}

export function googleSession({
  clock = Date.now,
  login = authorize,
  read = readGoogle,
  inventory = plugins,
} = {}) {
  const sessions = new Map();
  let snapshot;
  function clear() {
    for (const s of sessions.values()) clearTimeout(s.timer);
    sessions.clear();
    snapshot = null;
  }
  async function load(key, signal) {
    const name = service(key)[0];
    snapshot = null;
    let session = sessions.get(key);
    if (!session || session.until <= clock()) {
      sessions.delete(key);
      const { token, ttl } = await login(key, signal);
      signal.throwIfAborted();
      session = { token, until: clock() + ttl };
      session.timer = setTimeout(() => {
        if (sessions.get(key) === session) sessions.delete(key);
      }, ttl).unref();
      sessions.set(key, session);
    }
    const at = clock();
    let rows;
    try {
      rows = await read(key, session.token, signal, at);
    } catch (e) {
      clearTimeout(session.timer);
      sessions.delete(key);
      throw e;
    }
    signal.throwIfAborted();
    snapshot = { id: uid(), name, at, rows, until: Math.min(session.until, at + 180000) };
    const snapshotId = snapshot.id;
    setTimeout(
      () => {
        if (snapshot?.id === snapshotId) snapshot = null;
      },
      Math.max(0, snapshot.until - clock()),
    ).unref();
    return { id: snapshot.id, name, at: iso(at), rows: [...rows] };
  }
  function select(id, indexes) {
    const s = snapshot;
    check(s && s.id === id && s.until > clock(), 'Lecture expirée. Actualise le service.', 409);
    check(
      Array.isArray(indexes) &&
        indexes.length > 0 &&
        indexes.length <= 8 &&
        new Set(indexes).size === indexes.length &&
        indexes.every((i) => Number.isInteger(i) && i >= 0 && i < s.rows.length),
      'Choisis entre un et huit éléments.',
    );
    const text = [s.name + ' · relevé partiel du ' + iso(s.at), ...indexes.map((i) => '• ' + s.rows[i])].join(
      '\n',
    );
    return text;
  }
  async function status(signal) {
    return {
      configured: existsSync(clientFile()),
      plugins: await inventory(signal),
      active: [...sessions].filter(([, s]) => s.until > clock()).map(([k]) => service(k)[0]),
    };
  }
  return { load, select, clear, status };
}
