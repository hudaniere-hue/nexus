import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const WINDOWS_TAILSCALE_PATHS = [
  'C:\\Program Files\\Tailscale\\tailscale.exe',
  'C:\\Program Files (x86)\\Tailscale\\tailscale.exe',
];

function cleanDns(dnsName) {
  return String(dnsName || '').trim().replace(/\.$/, '');
}

function pickIpv4(ips = []) {
  if (!Array.isArray(ips)) return '';
  return ips.find((ip) => typeof ip === 'string' && !ip.includes(':')) || ips[0] || '';
}

function extractNodeTargetHost(sshAlias) {
  const raw = String(sshAlias || '').trim().toLowerCase();
  if (!raw) return '';
  const atIdx = raw.lastIndexOf('@');
  return atIdx >= 0 ? raw.slice(atIdx + 1) : raw;
}

function getDefaultUsername() {
  try {
    return os.userInfo().username || '';
  } catch {
    return process.env.USERNAME || process.env.USER || '';
  }
}

/**
 * Parse la sortie JSON de `tailscale status --json` et enrichit les pairs avec l'état de la flotte NEXUS.
 */
export function parseTailscaleStatus(raw, existingNodes = []) {
  if (!raw || typeof raw !== 'object') {
    return {
      available: false,
      error: 'Réponse JSON Tailscale invalide.',
      defaultUser: getDefaultUsername(),
      peers: [],
    };
  }

  const registeredTargets = new Set(
    existingNodes
      .filter((n) => n && n.type === 'ssh')
      .map((n) => extractNodeTargetHost(n.sshAlias))
      .filter(Boolean),
  );

  const magicDnsEnabled = Boolean(raw.CurrentTailnet?.MagicDNSEnabled ?? raw.MagicDNSSuffix);
  const tailnetName = raw.CurrentTailnet?.Name || cleanDns(raw.MagicDNSSuffix) || 'Tailnet local';

  const selfObj = raw.Self || {};
  const selfDns = cleanDns(selfObj.DNSName);
  const selfInfo = {
    hostName: selfObj.HostName || os.hostname(),
    dnsName: selfDns,
    ipv4: pickIpv4(selfObj.TailscaleIPs),
    os: selfObj.OS || os.platform(),
    online: Boolean(selfObj.Online ?? true),
  };

  const peersMap = raw.Peer && typeof raw.Peer === 'object' ? raw.Peer : {};
  const peers = Object.values(peersMap).map((p) => {
    const dnsName = cleanDns(p.DNSName);
    const shortDns = dnsName ? dnsName.split('.')[0] : '';
    const hostName = String(p.HostName || shortDns || 'appareil-tailscale').trim();
    const ipv4 = pickIpv4(p.TailscaleIPs);
    const osRaw = String(p.OS || 'inconnu').trim();
    const osLower = osRaw.toLowerCase();
    const isMobile = osLower.includes('android') || osLower.includes('ios');
    const remoteOs = osLower.includes('windows') ? 'windows' : 'linux';

    const candidateTargets = [ipv4, dnsName, shortDns, hostName]
      .map((x) => String(x || '').trim().toLowerCase())
      .filter(Boolean);

    const alreadyAdded = candidateTargets.some((t) => registeredTargets.has(t));

    const connectionMode = p.CurAddr
      ? 'Direct'
      : p.Relay
        ? `Relais (${p.Relay})`
        : p.Online
          ? 'Connecté'
          : 'Hors ligne';

    return {
      id: String(p.ID || hostName),
      hostName,
      dnsName,
      shortDns,
      ipv4,
      osLabel: osRaw,
      remoteOs,
      isMobile,
      online: Boolean(p.Online),
      active: Boolean(p.Active),
      connectionMode,
      lastSeen: p.LastSeen && !String(p.LastSeen).startsWith('0001-') ? p.LastSeen : null,
      alreadyAdded,
    };
  });

  peers.sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    if (a.isMobile !== b.isMobile) return a.isMobile ? 1 : -1;
    return a.hostName.localeCompare(b.hostName, 'fr');
  });

  return {
    available: true,
    backendState: raw.BackendState || 'Unknown',
    tailnetName,
    magicDnsEnabled,
    defaultUser: getDefaultUsername(),
    self: selfInfo,
    peers,
  };
}

export async function runTailscaleStatusCli() {
  const candidates = ['tailscale'];
  if (process.platform === 'darwin') candidates.push('/Applications/Tailscale.app/Contents/MacOS/Tailscale');
  for (const winPath of WINDOWS_TAILSCALE_PATHS) {
    if (fsSync.existsSync(winPath)) {
      candidates.push(winPath);
    }
  }

  let lastError = null;
  for (const bin of candidates) {
    try {
      const { stdout } = await execFileAsync(bin, ['status', '--json'], {
        timeout: 5000,
        windowsHide: true,
        maxBuffer: 2 * 1024 * 1024,
      });
      return JSON.parse(stdout);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error('Tailscale CLI introuvable.');
}

/**
 * Découvre en direct les pairs Tailscale accessibles depuis cette session utilisateur.
 */
export async function discoverTailscalePeers(existingNodes = []) {
  try {
    const mockSource = process.env.NEXUS_TAILSCALE_MOCK_JSON;
    if (mockSource) {
      const rawText = mockSource.trim().startsWith('{')
        ? mockSource
        : await fs.readFile(mockSource, 'utf8');
      return parseTailscaleStatus(JSON.parse(rawText), existingNodes);
    }

    const raw = await runTailscaleStatusCli();
    return parseTailscaleStatus(raw, existingNodes);
  } catch (err) {
    const rawMsg = (err?.stderr || err?.message || 'Service Tailscale injoignable.').toString().trim();
    const shortMsg = rawMsg.split(/\r?\n/)[0].slice(0, 200);
    return {
      available: false,
      backendState: 'Unavailable',
      tailnetName: null,
      magicDnsEnabled: false,
      defaultUser: getDefaultUsername(),
      self: null,
      peers: [],
      error: shortMsg,
    };
  }
}
