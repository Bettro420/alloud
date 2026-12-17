import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, basename } from 'node:path';
import type { AdapterOptions, LaunchPlan, LauncherProbe, PlatformAdapter } from './adapter.ts';
import type { Capabilities, DetectedGame, GameOwnership } from '../types.ts';
import { asObject, asString, parseVdf } from './vdf.ts';

const APPID = /^\d{1,10}$/;
const STEAMID = /^\d{17}$/;

export interface SteamAccount { id: string; name: string; mostRecent: boolean }

/**
 * Steam accounts that have signed in on this PC, from Steam's own config/loginusers.vdf (read-only).
 * mostRecent marks the account Steam signed in with last, i.e. normally the one in use now.
 */
export function steamAccounts(o: AdapterOptions = {}): SteamAccount[] {
  const out = new Map<string, SteamAccount>();
  for (const root of steamRoots(o)) {
    const f = join(root, 'config', 'loginusers.vdf');
    if (!existsSync(f)) continue;
    try {
      const users = asObject(parseVdf(readFileSync(f, 'utf8'))['users']);
      for (const [id, v] of Object.entries(users ?? {})) {
        if (!STEAMID.test(id)) continue;
        const u = asObject(v);
        out.set(id, { id, name: (asString(u?.['PersonaName']) ?? asString(u?.['AccountName']) ?? id).slice(0, 64), mostRecent: asString(u?.['MostRecent']) === '1' });
      }
    } catch { /* unreadable: ignore */ }
  }
  return [...out.values()];
}

const capabilities: Capabilities = {
  level: 'official-client',
  detectInstalled: true,
  importOwned: true, // official Web API; needs the user's own key (ALLOAD_STEAM_API_KEY) + SteamID64
  launch: true,
  install: true,
  update: true,
  verifyUpdateStatus: false,
  openStore: true,
  notes: [
    'Installed games are read from Steam\'s local appmanifest files (read-only).',
    'Launch/install use Steam\'s documented steam:// URLs; Steam performs the actual work.',
    'Steam documents no command that starts an update from outside. "Open Steam updates" only opens Steam\'s Downloads window; the update starts there (or by itself if Steam auto-update is on).',
    'An update is flagged only when Steam\'s own manifest says one is required. "Up to date" cannot be verified from outside Steam, so it is shown as "unknown".',
    'Importing owned games uses the official Steam Web API and needs your own API key (env ALLOAD_STEAM_API_KEY) and SteamID64; the profile\'s game details must be public. Implemented and tested with mocked responses only, not against the live service.',
    'Download progress inside Steam cannot be observed by Alload; requests are shown as "requested".',
  ],
};

export function steamRoots(o: AdapterOptions = {}): string[] {
  if (o.steamRoots) return o.steamRoots;
  const platform = o.platform ?? process.platform;
  const env = o.env ?? process.env;
  if (platform === 'win32') {
    return [env['ProgramFiles(x86)'], env['ProgramFiles'], 'C:\\Program Files (x86)', 'C:\\Program Files']
      .filter((x): x is string => !!x).map(p => join(p, 'Steam'));
  }
  if (platform === 'darwin') return [join(homedir(), 'Library/Application Support/Steam')];
  return [join(homedir(), '.steam/steam'), join(homedir(), '.local/share/Steam')];
}

/** Collect every steamapps directory across all configured Steam library folders. */
export function steamLibraryDirs(o: AdapterOptions = {}): string[] {
  const dirs = new Set<string>();
  for (const root of steamRoots(o)) {
    const main = join(root, 'steamapps');
    if (!existsSync(main)) continue;
    dirs.add(main);
    const vdf = join(main, 'libraryfolders.vdf');
    if (!existsSync(vdf)) continue;
    try {
      const folders = asObject(parseVdf(readFileSync(vdf, 'utf8'))['libraryfolders']);
      for (const v of Object.values(folders ?? {})) {
        const path = asString(asObject(v)?.['path']);
        if (path && existsSync(join(path, 'steamapps'))) dirs.add(join(path, 'steamapps'));
      }
    } catch { /* unreadable vdf: keep what we have */ }
  }
  return [...dirs];
}

export const steamAdapter: PlatformAdapter = {
  id: 'steam',
  capabilities,

  detectLauncher(o = {}): LauncherProbe {
    const platform = o.platform ?? process.platform;
    const roots = steamRoots(o);
    const exe = platform === 'win32' ? 'steam.exe' : platform === 'darwin' ? 'Steam.app' : 'steam.sh';
    for (const r of roots) {
      const p = join(r, exe);
      if (existsSync(p)) return { installed: true, path: p };
    }
    // A Steam data directory without the exe still means Steam has been used here.
    return { installed: roots.some(r => existsSync(join(r, 'steamapps'))) ? true : false, path: null };
  },

  async detectInstalled(o = {}): Promise<DetectedGame[]> {
    const out: DetectedGame[] = [];
    for (const dir of steamLibraryDirs(o)) {
      let files: string[] = [];
      try { files = readdirSync(dir).filter(f => /^appmanifest_\d+\.acf$/.test(f)); } catch { continue; }
      for (const f of files) {
        try {
          const st = asObject(parseVdf(readFileSync(join(dir, f), 'utf8'))['AppState']);
          const appid = asString(st?.['appid']);
          const name = asString(st?.['name']);
          const installdir = asString(st?.['installdir']);
          if (!appid || !APPID.test(appid) || !name) continue;
          // installdir must be a single folder name; reject traversal.
          const safeDir = installdir && basename(installdir) === installdir && installdir !== '..' ? installdir : null;
          const flags = Number(asString(st?.['StateFlags']) ?? 0);
          const size = Number(asString(st?.['SizeOnDisk']) ?? NaN);
          const updateRequired = (flags & 2) !== 0; // StateFlags bit "UpdateRequired"
          const owner = asString(st?.['LastOwner']);
          out.push({
            platform: 'steam', externalId: appid, title: name,
            installPath: safeDir ? join(dir, 'common', safeDir) : null,
            installSizeBytes: Number.isFinite(size) ? size : null,
            updateStatus: updateRequired ? 'update-available' : 'unknown',
            storeUrl: `https://store.steampowered.com/app/${appid}`,
            ownerAccount: owner && STEAMID.test(owner) && owner !== '0' ? owner : null,
          });
        } catch { /* skip malformed manifest, keep scanning */ }
      }
    }
    return out;
  },

  launchPlan(o: GameOwnership): LaunchPlan {
    if (!o.externalId || !APPID.test(o.externalId)) return { kind: 'launcher-only', reason: 'No valid Steam app id is known for this game.' };
    return { kind: 'uri', uri: `steam://rungameid/${o.externalId}` };
  },
  installPlan(o: GameOwnership): LaunchPlan {
    if (!o.externalId || !APPID.test(o.externalId)) return { kind: 'unsupported', reason: 'No valid Steam app id is known for this game.' };
    return { kind: 'uri', uri: `steam://install/${o.externalId}` };
  },
  updatePlan(o: GameOwnership): LaunchPlan {
    // Valve documents no command that starts an update (verified against developer.valvesoftware.com, Steam browser
    // protocol). The most useful documented action is opening Steam's Downloads window, where pending updates are listed.
    if (!o.externalId || !APPID.test(o.externalId)) return { kind: 'unsupported', reason: 'No valid Steam app id is known for this game.' };
    return { kind: 'uri', uri: 'steam://open/downloads' };
  },
  storeUrl(o) {
    return o.externalId && APPID.test(o.externalId) ? `https://store.steampowered.com/app/${o.externalId}` : null;
  },
};
