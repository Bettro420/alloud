import type { Capabilities, DetectedGame, GameOwnership, PlatformId } from '../types.ts';

export interface LauncherProbe { installed: boolean | null; path: string | null }

/** What the launcher layer should do to run/install/update something. */
export type LaunchPlan =
  | { kind: 'uri'; uri: string }
  | { kind: 'executable'; path: string; args?: string[] }
  | { kind: 'launcher-only'; reason: string }
  | { kind: 'unsupported'; reason: string };

export interface AdapterOptions {
  /** Test/override hooks. Real use leaves these undefined and defaults are used. */
  steamRoots?: string[];
  epicManifestDir?: string;
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
}

/** Contract every store integration implements. New stores = new file + registry entry. */
export interface PlatformAdapter {
  readonly id: PlatformId;
  readonly capabilities: Capabilities;
  detectLauncher(opts?: AdapterOptions): LauncherProbe;
  /** Read locally installed games. Never talks to the network, never touches credentials. */
  detectInstalled(opts?: AdapterOptions): Promise<DetectedGame[]>;
  launchPlan(o: GameOwnership): LaunchPlan;
  installPlan(o: GameOwnership): LaunchPlan;
  updatePlan(o: GameOwnership): LaunchPlan;
  storeUrl(o: Pick<GameOwnership, 'externalId'>): string | null;
}
