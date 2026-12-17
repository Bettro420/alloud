import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AdapterOptions, LaunchPlan, LauncherProbe, PlatformAdapter } from './adapter.ts';
import type { Capabilities, DetectedGame, GameOwnership } from '../types.ts';

// Epic app names are alphanumeric identifiers; reject anything else before it reaches a URI.
const APPNAME = /^[A-Za-z0-9_.-]{1,128}$/;

const capabilities: Capabilities = {
  level: 'official-client',
  detectInstalled: true,
  importOwned: false,
  launch: true,
  install: false,
  update: false,
  verifyUpdateStatus: true,
  openStore: true,
  notes: [
    'Installed games are read from the Epic Games Launcher\'s local manifest files (read-only, Windows).',
    'Launch uses the com.epicgames.launcher:// URL. Epic does not publish official documentation for this URL, so it is marked EXPERIMENTAL.',
    'Update status is read from the launcher\'s own files: an update is shown only after the Epic launcher itself has queued one (undocumented format). "Unknown" means Alload cannot tell, not that the game is up to date.',
    'Installing or updating from Alload is not available; Alload can only open the Epic Games Launcher.',
    'Library import of owned games needs Epic\'s OAuth, which is not publicly offered to third-party launchers; not implemented.',
  ],
};

export function manifestDir(o: AdapterOptions): string | null {
  if (o.epicManifestDir) return o.epicManifestDir;
  const platform = o.platform ?? process.platform;
  if (platform !== 'win32') return null;
  const base = (o.env ?? process.env)['ProgramData'] ?? 'C:\\ProgramData';
  return join(base, 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');
}

export const epicAdapter: PlatformAdapter = {
  id: 'epic',
  capabilities,

  detectLauncher(o = {}): LauncherProbe {
    const platform = o.platform ?? process.platform;
    if (platform !== 'win32') return { installed: null, path: null };
    const env = o.env ?? process.env;
    const candidates = [
      join(env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Epic Games', 'Launcher', 'Portal', 'Binaries', 'Win32', 'EpicGamesLauncher.exe'),
      join(env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Epic Games', 'Launcher', 'Portal', 'Binaries', 'Win64', 'EpicGamesLauncher.exe'),
    ];
    const hit = candidates.find(existsSync);
    return { installed: !!hit, path: hit ?? null };
  },

  async detectInstalled(o = {}): Promise<DetectedGame[]> {
    const dir = manifestDir(o);
    if (!dir || !existsSync(dir)) return [];
    const str = (v: unknown) => (typeof v === 'string' ? v : null);
    const readJson = (f: string): Record<string, unknown> | null => {
      try { return JSON.parse(readFileSync(f, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>; } catch { return null; }
    };
    const items = (d: string) => (existsSync(d) ? readdirSync(d).filter(x => x.endsWith('.item')).map(x => readJson(join(d, x))).filter((m): m is Record<string, unknown> => !!m) : []);

    // 1) Installed manifests. Base games have MainGameAppName '' (or their own name); add-ons point at the base game.
    const main = new Map<string, Record<string, unknown>>(); const addOns = new Set<string>();
    for (const m of items(dir)) {
      const appName = str(m['AppName']); if (!appName || !APPNAME.test(appName) || !str(m['DisplayName'])) continue;
      const base = str(m['MainGameAppName']);
      if (base && base !== appName) addOns.add(appName); else main.set(appName, m);
    }
    // 2) Pending manifests = the launcher has an update (or unfinished install) queued for that app.
    const pending = new Map<string, Record<string, unknown>>();
    for (const m of items(join(dir, 'Pending'))) { const n = str(m['AppName']); if (n && APPNAME.test(n)) pending.set(n, m); }
    // 3) LauncherInstalled.dat lists every installed app with its version, including ones whose manifest is missing/being updated.
    const dat = new Map<string, { version: string | null; location: string | null }>();
    const datFile = join(dir, '..', '..', '..', 'UnrealEngineLauncher', 'LauncherInstalled.dat');
    const dj = existsSync(datFile) ? readJson(datFile) : null;
    if (dj && Array.isArray(dj['InstallationList'])) for (const e of dj['InstallationList'] as Record<string, unknown>[]) {
      const n = str(e['AppName']); if (n && APPNAME.test(n)) dat.set(n, { version: str(e['AppVersion']), location: str(e['InstallLocation']) });
    }

    const out: DetectedGame[] = [];
    const names = new Set<string>([...main.keys(), ...[...dat.keys()].filter(n => !addOns.has(n))]);
    for (const appName of names) {
      const m = main.get(appName) ?? pending.get(appName) ?? null;
      const d = dat.get(appName);
      const loc = (m && str(m['InstallLocation'])) || d?.location || null;
      const title = (m && str(m['DisplayName'])) || (loc ? loc.split(/[\\/]/).filter(Boolean).pop() ?? null : null);
      if (!title) continue;
      const exe = m ? str(m['LaunchExecutable']) : null;
      const size = m && typeof m['InstallSize'] === 'number' ? (m['InstallSize'] as number) : null;
      // Only claim "update available" when the launcher itself has queued a different version for an installed app.
      const p = pending.get(appName);
      const installedVersion = d?.version ?? (main.get(appName) ? str(main.get(appName)!['AppVersionString']) : null);
      const pendingVersion = p ? str(p['AppVersionString']) : null;
      const update = !!p && !!pendingVersion && (!installedVersion || installedVersion !== pendingVersion) && (main.has(appName) || dat.has(appName));
      out.push({
        platform: 'epic', externalId: appName, title, installPath: loc, installSizeBytes: size,
        executable: loc && exe ? join(loc, exe) : null, updateStatus: update ? 'update-available' : 'unknown',
      });
    }
    return out;
  },

  launchPlan(o: GameOwnership): LaunchPlan {
    if (!o.externalId || !APPNAME.test(o.externalId)) return { kind: 'launcher-only', reason: 'No valid Epic app name is known for this game.' };
    return { kind: 'uri', uri: `com.epicgames.launcher://apps/${encodeURIComponent(o.externalId)}?action=launch&silent=true` };
  },
  installPlan: () => ({ kind: 'launcher-only', reason: 'Alload cannot start Epic installs. Open the Epic Games Launcher to install.' }),
  updatePlan: () => ({ kind: 'launcher-only', reason: 'Alload cannot start Epic updates. Open the Epic Games Launcher to update.' }),
  storeUrl: () => null,
};

/** Location of the launcher's local catalog cache (holds artwork links), next to the Manifests folder. */
export function catalogFile(o: AdapterOptions): string | null {
  const d = manifestDir(o);
  return d ? join(d, '..', 'Catalog', 'catcache.bin') : null;
}
