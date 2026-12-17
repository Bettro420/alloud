import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { AdapterOptions, LauncherProbe, PlatformAdapter } from './adapter.ts';
import type { PlatformId } from '../types.ts';

interface Spec {
  id: PlatformId;
  /** Candidate launcher locations on Windows, built from env. First existing wins. */
  windowsPaths: (env: Record<string, string | undefined>) => string[];
  extraNotes?: string[];
}

const pf86 = (e: Record<string, string | undefined>) => e['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
const pf = (e: Record<string, string | undefined>) => e['ProgramFiles'] ?? 'C:\\Program Files';
const lad = (e: Record<string, string | undefined>) => e['LOCALAPPDATA'] ?? '';

/**
 * Honest placeholder tier: these stores have NO detection/launch/install implementation in Alload yet.
 * What works: detecting the launcher executable at its default location, and opening it.
 * Games from these stores can be added manually and tracked with a manually chosen executable.
 */
function libraryOnly(spec: Spec): PlatformAdapter {
  return {
    id: spec.id,
    capabilities: {
      level: 'library-only',
      detectInstalled: false, importOwned: false, launch: false, install: false, update: false,
      verifyUpdateStatus: false, openStore: false,
      notes: [
        'NOT IMPLEMENTED: automatic game detection, library import, install and update.',
        'Alload can detect the launcher at its default install location (best-effort, untested) and open it.',
        'Add games from this store manually and point Alload at the game executable.',
        ...(spec.extraNotes ?? []),
      ],
    },
    detectLauncher(o: AdapterOptions = {}): LauncherProbe {
      const platform = o.platform ?? process.platform;
      if (platform !== 'win32') return { installed: null, path: null };
      const hit = spec.windowsPaths(o.env ?? process.env).find(p => p && existsSync(p));
      return { installed: !!hit, path: hit ?? null };
    },
    async detectInstalled() { return []; },
    launchPlan: () => ({ kind: 'launcher-only', reason: 'Alload has no verified launch method for this store yet. It can open the launcher only.' }),
    installPlan: () => ({ kind: 'launcher-only', reason: 'Install from the store\'s own launcher.' }),
    updatePlan: () => ({ kind: 'launcher-only', reason: 'Update from the store\'s own launcher.' }),
    storeUrl: () => null,
  };
}

export const riotAdapter = libraryOnly({
  id: 'riot',
  windowsPaths: e => [join('C:\\Riot Games', 'Riot Client', 'RiotClientServices.exe'), join(pf(e), 'Riot Games', 'Riot Client', 'RiotClientServices.exe')],
  extraNotes: ['Riot launches go through RiotClientServices.exe with product flags; this is planned, not implemented.'],
});
export const gogAdapter = libraryOnly({ id: 'gog', windowsPaths: e => [join(pf86(e), 'GOG Galaxy', 'GalaxyClient.exe')] });
export const ubisoftAdapter = libraryOnly({ id: 'ubisoft', windowsPaths: e => [join(pf86(e), 'Ubisoft', 'Ubisoft Game Launcher', 'UbisoftConnect.exe')] });
export const eaAdapter = libraryOnly({ id: 'ea', windowsPaths: e => [join(pf(e), 'Electronic Arts', 'EA Desktop', 'EA Desktop', 'EADesktop.exe')] });
export const battlenetAdapter = libraryOnly({ id: 'battlenet', windowsPaths: e => [join(pf86(e), 'Battle.net', 'Battle.net Launcher.exe')] });
export const amazonAdapter = libraryOnly({ id: 'amazon', windowsPaths: e => [join(lad(e), 'Amazon Games', 'App', 'Amazon Games.exe')] });
export const itchAdapter = libraryOnly({ id: 'itch', windowsPaths: e => [join(lad(e), 'itch', 'itch.exe')] });
export const xboxAdapter = libraryOnly({
  id: 'xbox', windowsPaths: () => [],
  extraNotes: ['The Xbox app is a Microsoft Store app, so its presence cannot be detected by file path; shown as "unknown".'],
});

export const manualAdapter: PlatformAdapter = {
  id: 'manual',
  capabilities: {
    level: 'manual', detectInstalled: false, importOwned: false, launch: true, install: false, update: false,
    verifyUpdateStatus: false, openStore: false,
    notes: ['Games you add yourself. Launches the executable you choose directly; playtime is tracked locally.'],
  },
  detectLauncher: () => ({ installed: null, path: null }),
  async detectInstalled() { return []; },
  launchPlan: () => ({ kind: 'unsupported', reason: 'Manual games launch via their executable.' }),
  installPlan: () => ({ kind: 'unsupported', reason: 'Not applicable to manual games.' }),
  updatePlan: () => ({ kind: 'unsupported', reason: 'Not applicable to manual games.' }),
  storeUrl: () => null,
};
