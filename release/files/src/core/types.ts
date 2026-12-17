// Shared domain types. Used by core, server and (via JSON) the UI.

export type PlatformId =
  | 'steam' | 'epic' | 'riot' | 'gog' | 'ubisoft' | 'ea'
  | 'battlenet' | 'xbox' | 'amazon' | 'itch' | 'manual';

/** 1=native, 2=official-client, 3=library-only, 4=manual (see README capability matrix). */
export type IntegrationLevel = 'native' | 'official-client' | 'library-only' | 'manual';

export interface Capabilities {
  level: IntegrationLevel;
  detectInstalled: boolean;   // can find installed games on disk
  importOwned: boolean;       // can import owned (not installed) games
  launch: boolean;            // can launch a game via official mechanism
  install: boolean;           // can request an install via official client
  update: boolean;            // can request an update via official client
  verifyUpdateStatus: boolean;// can verify whether an update is pending
  openStore: boolean;
  /** Honest, user-facing notes about limits. */
  notes: string[];
}

export interface PlatformInfo {
  id: PlatformId;
  name: string;
  capabilities: Capabilities;
  launcherInstalled: boolean | null; // null = cannot be determined on this OS
  launcherPath: string | null;
  connected: boolean;
  accountLabel: string | null;
  gameCount: number;
  lastSyncAt: string | null;
  lastSyncStatus: 'ok' | 'error' | 'partial' | null;
  lastSyncMessage: string | null;
}

export type DataOrigin = 'user' | 'detected' | 'platform' | 'demo';

export interface GameOwnership {
  id: number;
  gameId: number;
  platform: PlatformId;
  externalId: string | null;
  storeUrl: string | null;
  installed: boolean;
  installPath: string | null;
  installSizeBytes: number | null;
  pathStatus: 'ok' | 'missing' | 'unknown';
  updateStatus: 'up-to-date' | 'update-available' | 'unknown';
  updateCheckedAt: string | null;
  /** Steam: SteamID64 of the account that owns this install (appmanifest LastOwner). Null when unknown. */
  ownerAccount: string | null;
  origin: DataOrigin;
}

export interface Game {
  id: number;
  title: string;
  normalizedTitle: string;
  developer: string | null;
  publisher: string | null;
  releaseDate: string | null;
  genres: string[];
  description: string | null;
  coverUrl: string | null;
  backgroundUrl: string | null;
  officialUrl: string | null;
  favorite: boolean;
  /** Hidden by the user ("not my game"). Hidden games are left out of lists but kept, so the choice survives rescans. */
  hidden: boolean;
  userRating: number | null; // 0-10
  notes: string | null;
  completion: 'not-started' | 'playing' | 'completed' | 'dropped' | null;
  playtimeSeconds: number;
  lastPlayedAt: string | null;
  addedAt: string;
  origin: DataOrigin;
  ownerships: GameOwnership[];
  collections: number[];
  reviews: ReviewScore[];
}

export interface ReviewScore {
  source: string;       // e.g. 'steam', 'opencritic'
  sourceName: string;
  score: number;
  scaleMin: number;
  scaleMax: number;
  scaleLabel: string;   // e.g. "% positive", "/100"
  reviewCount: number | null;
  url: string | null;
  fetchedAt: string;
  origin: DataOrigin;
}

export interface Collection { id: number; name: string; gameCount: number }

export type JobKind = 'install' | 'update';
export type JobStatus =
  | 'queued' | 'requested' | 'in-progress' | 'completed' | 'failed' | 'cancelled';

export interface Job {
  id: number;
  gameId: number;
  gameTitle: string;
  platform: PlatformId;
  kind: JobKind;
  status: JobStatus;
  /** 'client' = handed to official launcher; progress cannot be observed unless stated. */
  mode: 'client-handoff';
  progress: number | null; // only when truly observed
  message: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LaunchResult {
  ok: boolean;
  method: 'executable' | 'uri' | 'launcher-only' | 'none';
  message: string;
}

export interface DetectedGame {
  platform: PlatformId;
  externalId: string;
  title: string;
  installPath: string | null;
  installSizeBytes?: number | null;
  executable?: string | null;
  updateStatus?: 'up-to-date' | 'update-available' | 'unknown';
  storeUrl?: string | null;
  ownerAccount?: string | null;
}

export interface LibraryQuery {
  search?: string;
  platform?: PlatformId;
  genre?: string;
  installed?: 'installed' | 'not-installed';
  favorite?: boolean;
  collectionId?: number;
  sort?: 'name' | 'last-played' | 'playtime' | 'added' | 'rating' | 'release';
  dir?: 'asc' | 'desc';
  /** Hide Steam installs owned by another Steam account than this SteamID64 (null = show all). */
  steamAccount?: string | null;
  /** 'exclude' (default), 'include' or 'only'. */
  hidden?: 'exclude' | 'include' | 'only';
}
