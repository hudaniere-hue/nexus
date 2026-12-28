/**
 * Garde-fou de T3 Code (version 1.19.0) : la chaîne est « gardien Windows → NEXUS → T3 ».
 *
 * Le gardien existant relance NEXUS ; NEXUS ouvre le relais, lance T3 s'il ne répond pas, et le relance s'il tombe.
 * - T3 est DÉTACHÉ : un redémarrage de NEXUS ne coupe pas une IA qui travaille. NEXUS le retrouve en revenant.
 * - 5 relances en 10 min : pause de 10 min (même règle que le gardien), ou bouton « Relancer ».
 * - T3 muet pendant 60 s : vérifier le processus et l’absence de travail avant toute fermeture.
 * - Journal : data/logs/t3.log. La sortie normale de T3 n'est pas gardée : elle contient un jeton de connexion.
 * Si T3 est absent ou en panne, le reste de NEXUS marche comme avant.
 */
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { HOST, ROOT_DIR, getDataPaths } from './config.mjs';
import { createT3Relay } from './t3-relais.mjs';
import { epinglerVersion, versionPourBase } from './t3-base.mjs';
import { diagnosticT3, t3Config, t3Env, t3Program, verifierEcritureT3 } from './t3-config.mjs';

const DEFAULTS = { veilleMs: 10000, attenteMs: 1000, sondeTimeoutMs: 8000, echecsAvantMuet: 2, demarrageMax: 60000, demarrageLong: 30 * 60000, muetMax: 60000, relancesMax: 5, fenetreMs: 10 * 60000, pauseMs: 10 * 60000 };
let opts = { ...DEFAULTS };
let timer = null;
let running = false;
let macChild = null;
let relay = null;
let nexusPort = 0;
let ticking = null;
let redemarrage = null;

const fresh = () => ({ etat: 'arret', detail: '', depuis: new Date().toISOString(), pid: 0, launcherPid: 0, lanceA: 0, muetDepuis: 0, echecsSonde: 0, relances: [], pauseJusqua: 0, relais: false });
let state = fresh();

function log(message) {
  try {
    const dir = path.join(getDataPaths().dataDir, 'logs');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 't3.log'), `${new Date().toLocaleString('sv-SE')}  ${message}\n`, 'utf8');
  } catch { /* le journal ne doit jamais gêner la veille */ }
}

function setEtat(etat, detail = '') {
  if (state.etat !== etat) {
    state.depuis = new Date().toISOString();
    log(`T3 : ${etat}${detail ? ` (${detail})` : ''}`);
  }
  state.etat = etat;
  state.detail = detail;
}

/** État pour la page : 'pret' | 'demarrage' | 'muet' | 'pause' | 'arret' | 'absent' | 'incompatible'. */
export function t3GardienEtat() {
  return {
    actif: running,
    etat: state.etat,
    detail: state.detail,
    depuis: state.depuis,
    relais: state.relais,
    relances: state.relances.length,
    pauseJusqua: state.pauseJusqua > Date.now() ? new Date(state.pauseJusqua).toISOString() : null,
  };
}

/** T3 répond-il ? 'pret' (200), 'demarrage' (503 pendant ses premières secondes) ou '' (rien). */
export async function sonderT3(port = t3Config().port, timeoutMs = opts.sondeTimeoutMs || DEFAULTS.sondeTimeoutMs) {
  try {
    const r = await fetch(`http://${HOST}:${port}/`, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'text/html' } });
    await r.arrayBuffer().catch(() => null);
    return r.status === 200 ? 'pret' : r.status === 503 ? 'demarrage' : '';
  } catch {
    return '';
  }
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };

/** PID du T3 de ce dossier de données (T3 l'écrit lui-même), ou 0. */
function knownPid() {
  if (state.pid && alive(state.pid)) return state.pid;
  try {
    const r = JSON.parse(fs.readFileSync(path.join(t3Config().home, 'userdata', 'server-runtime.json'), 'utf8'));
    if (Number(r.port) === t3Config().port && Number.isInteger(r.pid) && r.pid > 0 && alive(r.pid)) return r.pid;
  } catch { /* jamais démarré */ }
  return 0;
}

/** Un nom (t3.exe ou node.exe) ne suffit pas à reconnaître notre processus en cas de réutilisation du PID. */
function isOurT3(pid) {
  const programme = t3Program();
  if (!programme || !(pid > 0)) return Promise.resolve(false);
  if (process.platform === 'darwin') {
    if (!Number.isSafeInteger(pid) || pid <= 1 || pid !== state.pid) return Promise.resolve(false);
    if (macChild?.pid === pid && macChild.exitCode === null && !macChild.signalCode) return Promise.resolve(true);
    // Refuser tout signal si le PID a changé de programme depuis le dernier contrôle.
    return new Promise(resolve => {
      execFile('/bin/ps', ['-ww', '-p', String(pid), '-o', 'command='], { timeout: 5000 }, (err, out) => {
        const program = t3Program();
        const expected = program && [program.bin, ...program.prefix, 'serve', '--host', HOST, '--port', String(t3Config().port)].join(' ');
        resolve(Boolean(!err && expected && String(out).trim().startsWith(expected + ' ')));
      });
    });
  }
  if (process.platform !== 'win32') return Promise.resolve(pid === state.pid);
  return new Promise((resolve) => {
    const cmd = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}" | Select-Object ExecutablePath,CommandLine | ConvertTo-Json -Compress`;
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, timeout: 20000 }, (err, out) => {
      try {
        const p = JSON.parse(out);
        const chemin = path.resolve(p.ExecutablePath).toLowerCase();
        const commande = String(p.CommandLine).replaceAll('"', '').toLowerCase();
        const cible = [...programme.prefix, 'serve', '--host', HOST, '--port', t3Config().port, '--no-browser'].join(' ').toLowerCase();
        resolve(!err && chemin === path.resolve(programme.bin).toLowerCase() && commande.endsWith(' ' + cible));
      } catch { resolve(false); }
    });
  });
}

async function closeT3(pid) {
  if (!pid || !await isOurT3(pid)) return false;
  await new Promise((resolve) => {
    if (process.platform === 'win32') execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
    else { try { process.kill(pid, process.platform === 'darwin' ? 'SIGTERM' : 'SIGKILL'); } catch { /* déjà parti */ } resolve(); }
  });
  for (let i = 0; i < 40 && alive(pid); i++) await new Promise((r) => setTimeout(r, 100));
  return !alive(pid);
}

const THEME_1_19 = '4c66d2175d61e1d8552f8b839359ddbba388683980d7ddc8eb02957d3d48f96f';

/** Premier démarrage : réglages prudents (accord demandé) et thème NEXUS. Ne change jamais un réglage existant. */
function prepareHome(home) {
  const user = path.join(home, 'userdata');
  fs.mkdirSync(path.join(user, 'themes'), { recursive: true });
  const settings = path.join(user, 'settings.json');
  if (!fs.existsSync(settings)) {
    fs.writeFileSync(settings, JSON.stringify({
      defaultRuntimeMode: 'approval-required',
      defaultTheme: 'nexus-studio',
      providerInstances: { antigravity: { driver: 'antigravity', enabled: true } },
    }, null, 2), 'utf8');
  }
  const theme = path.join(user, 'themes', 'nexus-studio.json');
  const source = path.join(ROOT_DIR, 'outils', 't3-theme-nexus-studio.json');
  if (!fs.existsSync(source)) return;
  // L'ancien thème livré (1.19.0), jamais modifié, est remplacé par le nouveau ; un thème retouché à la main est gardé.
  const ancien = fs.existsSync(theme) && createHash('sha256').update(fs.readFileSync(theme, 'utf8').replace(/\r\n/g, '\n')).digest('hex') === THEME_1_19;
  if (!fs.existsSync(theme) || ancien) fs.copyFileSync(source, theme);
}

/** Guillemets Win32 standard (CommandLineToArgvW) pour passer une ligne d'arguments à `conhost.exe --headless`. */
export function quoteWinArg(value) {
  const s = String(value);
  if (s && !/[\s"]/u.test(s)) return s;
  return `"${s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

/**
 * Sous Windows, lance T3 via `conhost.exe --headless` (console virtuelle invisible, sans fenêtre).
 * Sans cela, `spawn(..., { detached: true })` utilise DETACHED_PROCESS (aucune console) : tout sous-processus
 * console de T3 ou de ses agents lancé sans CREATE_NO_WINDOW ouvre alors une vraie fenêtre terminal au premier plan.
 * `Start-Process` évite aussi d'hériter d'un handle `NUL` (qui ferait quitter `conhost.exe --headless` aussitôt).
 */
function launchWindowsHeadless(program, home, port) {
  const conhost = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'conhost.exe');
  if (!fs.existsSync(conhost)) return Promise.resolve(null);
  const args = ['--headless', program.bin, ...program.prefix, 'serve', '--host', HOST, '--port', String(port), '--no-browser'];
  const argLine = args.map(quoteWinArg).join(' ');
  const psCmd = [
    '$c = $env:NEXUS_T3_CONHOST; $a = $env:NEXUS_T3_ARGS; $w = $env:NEXUS_T3_CWD',
    'Remove-Item Env:NEXUS_T3_CONHOST, Env:NEXUS_T3_ARGS, Env:NEXUS_T3_CWD -ErrorAction SilentlyContinue',
    '$p = Start-Process -FilePath $c -ArgumentList $a -WorkingDirectory $w -WindowStyle Hidden -PassThru -ErrorAction Stop',
    '[Console]::Out.Write($p.Id)',
  ].join('; ');
  const env = { ...t3Env(), NEXUS_T3_CONHOST: conhost, NEXUS_T3_ARGS: argLine, NEXUS_T3_CWD: home };
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], {
      cwd: home, env, windowsHide: true, timeout: 15000,
    }, (err, out, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).trim()));
      else resolve(Number(String(out).trim()) || 0);
    });
  });
}

async function launch() {
  await verifierEcritureT3();
  const program = t3Program();
  const { home, port } = t3Config();
  if (!program || !home) { setEtat('absent', 'T3 Code n’est pas installé ou pas réglé dans NEXUS.'); return; }
  const now = Date.now();
  state.relances = state.relances.filter((t) => now - t < opts.fenetreMs);
  if (state.relances.length >= opts.relancesMax) {
    state.pauseJusqua = now + opts.pauseMs;
    state.relances = [];
    setEtat('pause', `${opts.relancesMax} arrêts en ${Math.round(opts.fenetreMs / 60000)} min : pause de ${Math.round(opts.pauseMs / 60000)} min`);
    return;
  }
  let err = 'ignore';
  try {
    prepareHome(home);
    const base = versionPourBase(home);
    if (base.etat === 'neuve') epinglerVersion(home, base.version);
    if (process.platform === 'win32') {
      const launcherPid = await launchWindowsHeadless(program, home, port);
      if (launcherPid !== null) {
        state.pid = 0;
        state.launcherPid = launcherPid;
        state.lanceA = now;
        state.muetDepuis = 0;
        state.echecsSonde = 0;
        state.relances.push(now);
        setEtat('demarrage');
        log(`T3 lancé sous conhost --headless (hôte PID ${launcherPid}, port ${port}).`);
        return;
      }
    }
    const dir = path.join(getDataPaths().dataDir, 'logs');
    fs.mkdirSync(dir, { recursive: true });
    err = fs.openSync(path.join(dir, `t3-${new Date().toISOString().slice(0, 10)}.err.log`), 'a');
    const child = spawn(program.bin, [...program.prefix, 'serve', '--host', HOST, '--port', String(port), '--no-browser'], {
      cwd: home, env: t3Env(), detached: true, windowsHide: true, stdio: ['ignore', 'ignore', err],
    });
    child.on('error', (e) => { state.pid = 0; state.launcherPid = 0; state.lanceA = 0; setEtat('arret', `lancement impossible : ${e.message}`); });
    if (process.platform === 'darwin') {
      macChild = child;
      child.once('close', () => { if (macChild === child) macChild = null; });
    }
    child.unref();
    state.pid = child.pid || 0;
    state.launcherPid = 0;
    state.lanceA = now;
    state.muetDepuis = 0;
    state.echecsSonde = 0;
    state.relances.push(now);
    setEtat('demarrage');
    log(`T3 lancé (PID ${state.pid}, port ${port}).`);
  } catch (e) {
    state.relances.push(now);
    setEtat('arret', `lancement impossible : ${e.message}`);
  } finally {
    if (typeof err === 'number') fs.closeSync(err);
  }
}

async function ensureRelay() {
  const { relais, port } = t3Config();
  if (relay?.listening) { state.relais = true; return; }
  const next = createT3Relay({ port: relais, cible: port, nexusPort });
  await new Promise((resolve) => {
    next.once('error', (err) => {
      if (state.relais !== null) log(`Relais ${relais} : ${err.code === 'EADDRINUSE' ? 'port déjà pris par un autre programme' : err.message}`);
      state.relais = null;
      resolve();
    });
    next.listen(relais, HOST, () => {
      relay = next;
      next.on('error', () => {});
      state.relais = true;
      log(`Relais ouvert (${relais} → ${port}).`);
      resolve();
    });
  });
}

/** Même un fil clos, reporté, délégué ou dans un projet hors NEXUS peut encore travailler. */
async function risqueFermeture() {
  const { readThreadsFromSqlite } = await import('./t3.mjs');
  const inventaire = await readThreadsFromSqlite();
  if (!inventaire || inventaire.incomplet) return 'Impossible de vérifier les travaux T3. Une relance pourrait couper une réponse.';
  if (inventaire.occupe) return 'Des travaux T3 sont actifs ou en attente. Une relance pourrait les interrompre.';
  return '';
}

async function tick() {
  const version = await diagnosticT3();
  if (version.lectureSeule) {
    if (relay) await relay.closeNow();
    relay = null;
    state.relais = false;
    setEtat('incompatible', version.diagnostic);
    return;
  }
  await ensureRelay();
  const answer = await sonderT3();
  const now = Date.now();
  if (answer === 'pret') {
    state.pid = knownPid();
    state.launcherPid = 0;
    state.lanceA = 0;
    state.muetDepuis = 0;
    state.echecsSonde = 0;
    state.pauseJusqua = 0;
    epinglerVersion();
    setEtat('pret');
    return;
  }
  if (state.pauseJusqua > now) return;
  const pid = knownPid();
  const startingHost = !pid && state.launcherPid && alive(state.launcherPid);
  if (pid || startingHost || answer === 'demarrage') {
    // Il existe mais ne répond pas (encore) : on lui laisse le temps de démarrer, ou de se débloquer.
    if (state.lanceA && now - state.lanceA < opts.demarrageMax) { setEtat('demarrage'); return; }
    if (!state.muetDepuis) state.muetDepuis = now;
    state.echecsSonde += 1;
    // Un seul retard ponctuel (swap, checkpoint Git) garde l'état « pret » et revérifie vite, sans alarmer la page.
    if (answer !== 'demarrage' && state.etat === 'pret' && state.echecsSonde < (opts.echecsAvantMuet || 1)) return;
    if (now - state.muetDepuis < opts.muetMax) { setEtat(answer === 'demarrage' ? 'demarrage' : 'muet'); return; }
    // T3 n'écrit son PID qu'une fois ouvert. Un démarrage à froid peut dépasser deux minutes : notre lanceur est là, ou le
    // port répond « pas encore ». Ce n'est ni un autre programme ni une panne.
    if (!pid && (startingHost || (answer === 'demarrage' && state.relances.length)) && now - state.muetDepuis < opts.demarrageLong) {
      setEtat('demarrage', 'T3 prend plus de temps que d’habitude pour s’ouvrir.');
      return;
    }
    if (!pid) { setEtat('arret', `le port ${t3Config().port} est pris par un autre programme`); return; }
    const risque = await risqueFermeture();
    if (risque) { setEtat('muet', risque); return; }
    log(`T3 muet depuis ${Math.round((now - state.muetDepuis) / 1000)} s (PID ${pid}) : fermeture.`);
    if (!await closeT3(pid)) { setEtat('arret', `le processus ${pid} ne répond pas et n’a pas pu être fermé`); state.muetDepuis = now; return; }
  } else if (state.etat === 'pret' || state.etat === 'demarrage') {
    log(`T3 ne répond plus (il n’existe plus)${state.etat === 'demarrage' ? ' pendant son démarrage' : ''}.`);
  }
  state.pid = 0;
  state.launcherPid = 0;
  state.muetDepuis = 0;
  state.echecsSonde = 0;
  await launch();
}

/** Un seul passage à la fois ; « attendre » rend la main quand le passage en cours est fini. */
function runTick() {
  ticking ||= tick().catch((err) => { log(`Veille : ${err.message}`); }).finally(() => { ticking = null; });
  return ticking;
}

function schedule() {
  clearTimeout(timer); // une seule échéance en cours, même après « Relancer »
  if (!running) return;
  const fast = state.etat !== 'incompatible' && !(state.etat === 'muet' && state.detail) && (state.etat !== 'pret' || state.echecsSonde > 0);
  timer = setTimeout(async () => { await runTick(); schedule(); }, fast ? opts.attenteMs : opts.veilleMs);
  timer.unref?.();
}

/** Démarre la veille (une fois le serveur NEXUS ouvert). Sans T3 réglé : ne fait rien. */
export async function startT3Guard({ port, options = {} }) {
  const conf = t3Config();
  if (running) return false;
  if (!conf.actif || !conf.home || !t3Program()) {
    const version = conf.actif && conf.home ? await diagnosticT3() : null;
    setEtat(version?.lectureSeule ? 'incompatible' : 'absent', version?.diagnostic || (conf.actif ? 'T3 Code n’est pas réglé dans NEXUS.' : 'T3 Code est coupé dans les réglages.'));
    return false;
  }
  opts = { ...DEFAULTS, ...options };
  // Si muetMax est raccourci (ex. tests à 400 ms), une sonde de 8 s le dépasserait dès le premier essai.
  if (options.sondeTimeoutMs === undefined && opts.muetMax < opts.sondeTimeoutMs * 2) {
    opts.sondeTimeoutMs = Math.max(100, Math.floor(opts.muetMax / 3));
  }
  if (options.echecsAvantMuet === undefined && opts.muetMax < 3000) {
    opts.echecsAvantMuet = 1;
  }
  nexusPort = port;
  running = true;
  await runTick();
  schedule();
  return true;
}

/** Arrête la veille et le relais. T3 continue, sauf avec `fermerT3` (banc d'essai, tests). */
export async function stopT3Guard({ fermerT3 = false } = {}) {
  running = false;
  clearTimeout(timer);
  await redemarrage?.catch(() => {});
  await ticking;
  if (relay) await relay.closeNow();
  relay = null;
  const closed = fermerT3 ? await closeT3(knownPid()) : false;
  state = fresh();
  return closed;
}

/** Bouton « Relancer » : oublie la pause ; ferme d'abord un T3 vivant, puis le relance. */
export async function relancerT3({ force = false } = {}) {
  await verifierEcritureT3();
  await ticking;
  if (!running) throw Object.assign(new Error('T3 Code n’est pas réglé dans NEXUS.'), { statusCode: 409 });
  if (redemarrage) return redemarrage;
  clearTimeout(timer);
  redemarrage = redemarrer(force).finally(() => { redemarrage = null; schedule(); });
  return redemarrage;
}

async function redemarrer(force) {
  const pid = knownPid();
  if (pid && force !== true) {
    const risque = await risqueFermeture();
    if (risque) throw Object.assign(new Error(risque), { statusCode: 409, code: 't3-occupe' });
  }
  log('Relance demandée depuis la page.');
  state.relances = [];
  state.pauseJusqua = 0;
  if (pid && !await closeT3(pid)) throw Object.assign(new Error(`T3 (processus ${pid}) n’a pas pu être fermé.`), { statusCode: 500 });
  state.pid = 0;
  state.launcherPid = 0;
  state.lanceA = 0;
  state.muetDepuis = 0;
  state.echecsSonde = 0;
  if (running) await runTick();
  return t3GardienEtat();
}
