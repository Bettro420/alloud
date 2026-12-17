import { existsSync, statfsSync, readdirSync, statSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { backupDatabase, tx, type DB } from '../database/db.ts';
import { Library } from '../database/library.ts';
import { ADAPTERS, getAdapter } from '../integrations/registry.ts';
import type { AdapterOptions } from '../integrations/adapter.ts';
import { executePlan, launchExecutable, nodeRunner, validateDirectory, validateExecutable, type Runner } from '../launcher/launcher.ts';
import { loadDemo } from './demo.ts';
import { fetchSteamReviews, type Fetch } from '../reviews/steam.ts';
import { fetchOwnedGames } from '../integrations/steam-web.ts';
import { steamArt, loadEpicCatalog } from './artwork.ts';
import { catalogFile } from '../integrations/epic.ts';
import { steamAccounts, steamLibraryDirs, type SteamAccount } from '../integrations/steam.ts';
import { driveOf, listDrives, type Drive } from './drives.ts';
import { PLATFORM_NAMES } from '../integrations/registry-names.ts';
import { normalizeTitle } from '../database/library.ts';
/** Official update channel: signed releases in the public GitHub repository. */
export const DEFAULT_UPDATE_URL = 'https://raw.githubusercontent.com/Bettro420/alloud/main/release';
import { APP_ROOT, FingerprintCache, readVersion } from './appinfo.ts';
import { applyUpdate, checkForUpdate, defaultGet, fetchManifest, isNewer, validateUpdateUrl, type HttpGet } from './updater.ts';
import { UPDATE_PUBLIC_KEY_PEM } from './update-key.ts';
import { log } from './log.ts';
import { PlayTracker, type ProcessLister } from './playtracker.ts';
import { steamNews, type NewsItem } from './news.ts';
import { fileSecretStore, memorySecretStore, type SecretStore } from './secrets.ts';
import { TwitchClient, sortStreams, type Channel, type LiveStream } from '../streams/twitch.ts';
import { DownloadManager, defaultDownloadDir, type StreamFetch } from '../downloads/manager.ts';
import type { LibraryQuery } from '../types.ts';
import type { Game, Job, JobKind, LaunchResult, PlatformId, PlatformInfo } from '../types.ts';

const now = () => new Date().toISOString();

export interface AppOptions {
  adapterOptions?: AdapterOptions; runner?: Runner; fetch?: Fetch; env?: Record<string, string | undefined>;
  /** Update support. root = folder holding package.json/src/dist; dataDir = where staging/backups live. */
  root?: string; dataDir?: string; httpGet?: HttpGet; updatePublicKeyPem?: string;
  processLister?: ProcessLister; secrets?: SecretStore; downloadFetch?: StreamFetch;
}

export interface UpdateState {
  currentVersion: string; url: string | null; lastCheckAt: string | null; available: boolean; availableVersion: string | null;
  notes: string | null; error: string | null; busy: boolean; canInstall: boolean;
}

export class AppService {
  readonly library: Library;
  readonly db: DB;
  private opts: AppOptions;
  private activeLaunches = new Set<number>();
  private fp: FingerprintCache;
  private loadedServerId: string;
  private upd: { lastCheckAt: string | null; available: boolean; version: string | null; notes: string | null; error: string | null; busy: boolean } =
    { lastCheckAt: null, available: false, version: null, notes: null, error: null, busy: false };

  constructor(db: DB, opts: AppOptions = {}) {
    this.db = db;
    this.opts = opts;
    this.library = new Library(db);
    this.fp = new FingerprintCache(opts.root ?? APP_ROOT);
    this.loadedServerId = this.fp.get('server', true);
    this.tracker = new PlayTracker(db, opts.processLister);
    this.secrets = opts.secrets ?? (opts.dataDir ? fileSecretStore(join(opts.dataDir, 'secrets')) : memorySecretStore());
    this.twitch = new TwitchClient(this.fetchFn, this.secrets, () => this.twitchClientId());
    this.downloads = new DownloadManager(db, () => this.downloadDir(), opts.downloadFetch);
  }
  readonly tracker: PlayTracker;
  readonly secrets: SecretStore;
  readonly twitch: TwitchClient;
  readonly downloads: DownloadManager;

  private get runner() { return this.opts.runner ?? nodeRunner; }

  // ---------- Settings ----------
  getSetting(key: string): string | null {
    const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return r?.value ?? null;
  }
  setSetting(key: string, value: string): void {
    this.db.prepare('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  // ---------- Which games are shown ----------
  /**
   * Steam account filter. Setting 'steam_account': 'auto' (default: the account Steam signed in with last),
   * 'all', or a SteamID64. Returns the SteamID64 to filter by, or null to show every account's installs.
   */
  steamAccountFilter(): string | null {
    const mode = this.getSetting('steam_account') ?? 'auto';
    if (mode === 'all') return null;
    if (/^\d{17}$/.test(mode)) return mode;
    return steamAccounts(this.opts.adapterOptions).find(a => a.mostRecent)?.id ?? null;
  }
  steamAccountInfo(): { mode: string; accounts: SteamAccount[]; effective: string | null } {
    return { mode: this.getSetting('steam_account') ?? 'auto', accounts: steamAccounts(this.opts.adapterOptions), effective: this.steamAccountFilter() };
  }
  setSteamAccountMode(mode: string): void {
    if (mode !== 'auto' && mode !== 'all' && !/^\d{17}$/.test(mode)) throw new Error('Choose "auto", "all" or a Steam account.');
    this.setSetting('steam_account', mode);
  }
  /** The library as the user should see it: hidden games and other Steam accounts' installs left out. */
  listGames(q: LibraryQuery = {}): Game[] {
    return this.library.listGames({ steamAccount: this.steamAccountFilter(), ...q });
  }

  // ---------- Live streams (Twitch) ----------
  twitchClientId(): string | null {
    const v = this.getSetting('twitch_client_id') ?? this.env['ALLOAD_TWITCH_CLIENT_ID'] ?? null;
    return v && /^[a-z0-9]{10,64}$/i.test(v) ? v : null;
  }
  setTwitchClientId(v: string): void {
    const t = v.trim();
    if (t && !/^[a-z0-9]{10,64}$/i.test(t)) throw new Error('That does not look like a Twitch Client ID (letters and digits only).');
    if (t) this.setSetting('twitch_client_id', t); else this.db.prepare("DELETE FROM settings WHERE key = 'twitch_client_id'").run();
  }
  private liveCache: { at: number; list: Omit<LiveStream, 'starred'>[] } | null = null;
  async streams(order: 'most' | 'least' = 'most', fresh = false): Promise<{ connected: boolean; configured: boolean; login: string | null; live: LiveStream[]; starredOffline: Channel[]; error: string | null; fetchedAt: string | null }> {
    const st = await this.twitch.status();
    const favs = this.db.prepare("SELECT channel_id AS channelId, login, display_name AS name FROM stream_favorites WHERE platform = 'twitch' ORDER BY display_name COLLATE NOCASE").all() as unknown as Channel[];
    if (!st.connected) return { connected: false, configured: st.configured, login: null, live: [], starredOffline: favs, error: null, fetchedAt: null };
    let error: string | null = null;
    if (fresh || !this.liveCache || Date.now() - this.liveCache.at > 60_000) {
      try { this.liveCache = { at: Date.now(), list: await this.twitch.followedLive() }; }
      catch (e) { error = (e as Error).message; }
    }
    const starred = new Set(favs.map(f => f.channelId));
    const live = sortStreams((this.liveCache?.list ?? []).map(s => ({ ...s, starred: starred.has(s.channelId) })), order);
    const liveIds = new Set(live.map(s => s.channelId));
    return { connected: true, configured: st.configured, login: st.login, live, starredOffline: favs.filter(f => !liveIds.has(f.channelId)), error,
      fetchedAt: this.liveCache ? new Date(this.liveCache.at).toISOString() : null };
  }
  setStreamStar(c: { channelId: string; login: string; name: string }, starred: boolean): void {
    if (!/^\d{1,20}$/.test(c.channelId) || !/^[a-z0-9_]{1,25}$/.test(c.login)) throw new Error('Unknown channel.');
    if (starred) this.db.prepare("INSERT INTO stream_favorites(platform, channel_id, login, display_name, added_at) VALUES ('twitch',?,?,?,?) ON CONFLICT(platform, channel_id) DO UPDATE SET login = excluded.login, display_name = excluded.display_name")
      .run(c.channelId, c.login, String(c.name || c.login).slice(0, 60), now());
    else this.db.prepare("DELETE FROM stream_favorites WHERE platform = 'twitch' AND channel_id = ?").run(c.channelId);
  }
  /** Time spent watching in Alload's own player. The page reports small slices while it is visible. */
  recordWatch(channel: string, seconds: number): void {
    if (!/^[a-z0-9_]{1,25}$/.test(channel)) throw new Error('Unknown channel.');
    const s = Math.round(seconds);
    if (!(s > 0 && s <= 120)) throw new Error('Watch time must be reported in slices of up to 2 minutes.');
    this.db.prepare("INSERT INTO stream_watch(platform, channel, started_at, seconds) VALUES ('twitch',?,?,?)").run(channel, now(), s);
  }

  trackingEnabled(): boolean { return this.getSetting('track_playtime') !== '0'; }
  /** Turns the playtime tracker on/off now and remembers the choice. */
  setTracking(on: boolean): void { this.setSetting('track_playtime', on ? '1' : '0'); if (on) this.tracker.start(); else this.tracker.stop(); }

  // ---------- Downloads ----------
  downloadDir(): string { return this.getSetting('download_dir') ?? defaultDownloadDir(); }
  setDownloadDir(path: string): void {
    const bad = validateDirectory(path); if (bad) throw new Error(bad);
    this.setSetting('download_dir', path);
  }
  async revealDownload(id: number): Promise<LaunchResult> {
    const d = this.downloads.get(id);
    if (!d) return { ok: false, method: 'none', message: 'Download not found.' };
    const target = d.status === 'completed' && existsSync(d.path) ? d.path : d.dir;
    if (!existsSync(target)) return { ok: false, method: 'none', message: 'The folder does not exist (yet).' };
    const win = process.platform === 'win32';
    const r = win && target === d.path ? await this.runner.run('explorer.exe', [`/select,${d.path}`], {})
      : await this.runner.run(win ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open', [d.dir], {});
    return r.ok ? { ok: true, method: 'none', message: 'Opened folder.' } : { ok: false, method: 'none', message: r.error ?? 'Failed' };
  }

  // ---------- Store accounts (no passwords, ever) ----------
  /** Accounts per store. Steam accounts are found on this PC; others are added by the user (name + optional login hint). */
  listStoreAccounts(): { id: number; platform: string; platformName: string; accountId: string; name: string; source: 'detected' | 'user'; signedIn: boolean }[] {
    const cur = steamAccounts(this.opts.adapterOptions);
    const up = this.db.prepare("INSERT INTO store_accounts(platform, account_id, name, source, added_at) VALUES ('steam',?,?,'detected',?) ON CONFLICT(platform, account_id) DO UPDATE SET name = excluded.name");
    for (const a of cur) up.run(a.id, a.name, now());
    const signed = cur.find(a => a.mostRecent)?.id;
    return (this.db.prepare('SELECT id, platform, account_id AS accountId, name, source FROM store_accounts ORDER BY platform, name COLLATE NOCASE').all() as any[])
      .map(r => ({ ...r, platformName: PLATFORM_NAMES[r.platform as PlatformId] ?? r.platform, signedIn: r.platform === 'steam' && r.accountId === signed }));
  }
  addStoreAccount(platform: string, name: string, login: string): number {
    if (!(platform in PLATFORM_NAMES) || platform === 'manual') throw new Error('Choose a store.');
    const n = name.trim(), l = login.trim();
    if (!n || n.length > 64) throw new Error('Give the account a name (up to 64 characters).');
    if (l.length > 120) throw new Error('The login hint is too long.');
    if (/password|heslo/i.test(n + l)) throw new Error('Do not enter passwords here. Alload never stores passwords.');
    try { return Number(this.db.prepare("INSERT INTO store_accounts(platform, account_id, name, source, added_at) VALUES (?,?,?,'user',?)").run(platform, l || n, n, now()).lastInsertRowid); }
    catch (e) { if (/UNIQUE/.test((e as Error).message)) throw new Error('That account is already in the list.'); throw e; }
  }
  removeStoreAccount(id: number): void {
    const r = this.db.prepare('SELECT source FROM store_accounts WHERE id = ?').get(id) as { source: string } | undefined;
    if (!r) throw new Error('Account not found.');
    if (r.source === 'detected') throw new Error('This Steam account was found on this PC and comes back on the next check. Remove it in Steam instead.');
    this.db.prepare('DELETE FROM store_accounts WHERE id = ?').run(id);
  }

  // ---------- Drives ----------
  drives(): (Drive & { steamLibrary: string | null })[] {
    const ds = listDrives();
    const libs = steamLibraryDirs(this.opts.adapterOptions).map(d => d.replace(/[\\/]steamapps$/i, ''));
    return ds.map(d => ({ ...d, steamLibrary: libs.find(l => driveOf(l, ds) === d.id) ?? null }));
  }

  // ---------- Install templates ----------
  private tplRow(r: any) { return { id: r.id, name: r.name, platform: r.platform, accountId: r.account_id, drive: r.drive, gameIds: JSON.parse(r.game_ids) as number[], createdAt: r.created_at, updatedAt: r.updated_at }; }
  listTemplates() { return (this.db.prepare('SELECT * FROM install_templates ORDER BY name COLLATE NOCASE').all() as any[]).map(r => this.tplRow(r)); }
  saveTemplate(t: { id?: number; name: string; platform: string; accountId?: number | null; drive?: string | null; gameIds: number[] }): number {
    const name = String(t.name ?? '').trim();
    if (!name || name.length > 60) throw new Error('Give the template a name (up to 60 characters).');
    if (!(t.platform in PLATFORM_NAMES) || t.platform === 'manual') throw new Error('Choose a store.');
    if (t.accountId != null) {
      const a = this.db.prepare('SELECT platform FROM store_accounts WHERE id = ?').get(t.accountId) as { platform: string } | undefined;
      if (!a || a.platform !== t.platform) throw new Error('That account does not belong to this store.');
    }
    const drive = t.drive ? String(t.drive) : null;
    if (drive && !/^([A-Z]:|\/[^\0]*)$/.test(drive)) throw new Error('Unknown drive.');
    const ids = [...new Set((t.gameIds ?? []).map(Number).filter(n => Number.isInteger(n) && n > 0))];
    for (const id of ids) {
      const g = this.library.getGame(id);
      if (!g || !g.ownerships.some(o => o.platform === t.platform)) throw new Error(`Game ${g?.title ?? id} is not in your ${PLATFORM_NAMES[t.platform as PlatformId]} library.`);
    }
    try {
      if (t.id) {
        if (this.db.prepare('UPDATE install_templates SET name=?, platform=?, account_id=?, drive=?, game_ids=?, updated_at=? WHERE id=?').run(name, t.platform, t.accountId ?? null, drive, JSON.stringify(ids), now(), t.id).changes === 0) throw new Error('Template not found.');
        return t.id;
      }
      return Number(this.db.prepare('INSERT INTO install_templates(name, platform, account_id, drive, game_ids, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').run(name, t.platform, t.accountId ?? null, drive, JSON.stringify(ids), now(), now()).lastInsertRowid);
    } catch (e) { if (/UNIQUE/.test((e as Error).message)) throw new Error('A template with that name already exists.'); throw e; }
  }
  deleteTemplate(id: number): void { this.db.prepare('DELETE FROM install_templates WHERE id = ?').run(id); }

  /** What applying a template on THIS PC would do: which games are already here, which can be installed, and warnings. */
  templatePlan(id: number) {
    const r = this.db.prepare('SELECT * FROM install_templates WHERE id = ?').get(id);
    if (!r) throw new Error('Template not found.');
    const t = this.tplRow(r);
    const adapter = getAdapter(t.platform as PlatformId);
    const drives = this.drives();
    const drive = t.drive ? drives.find(d => d.id === t.drive) ?? null : null;
    const warnings: string[] = [];
    const acc = t.accountId ? this.db.prepare('SELECT * FROM store_accounts WHERE id = ?').get(t.accountId) as any : null;
    if (t.platform === 'steam' && acc) {
      const signed = steamAccounts(this.opts.adapterOptions).find(a => a.mostRecent);
      if (signed && signed.id !== acc.account_id) warnings.push(`Steam is signed in as ${signed.name}, but this template is for ${acc.name}. Switch accounts in Steam first, or the games install under the wrong account.`);
    } else if (acc) warnings.push(`Make sure ${PLATFORM_NAMES[t.platform as PlatformId]} is signed in as ${acc.name}. Alload cannot check this for this store.`);
    if (t.drive && !drive) warnings.push(`Drive ${t.drive} is not on this PC. Pick another drive or let the launcher choose.`);
    let driveHint: string | null = null;
    if (drive) {
      if (t.platform === 'steam') driveHint = drive.steamLibrary
        ? `In the Steam install window, choose the library on ${drive.id} (${drive.steamLibrary}).`
        : `There is no Steam library on ${drive.id} yet. Create one in Steam → Settings → Storage → Add drive, then choose it in the install window.`;
      else driveHint = `When ${PLATFORM_NAMES[t.platform as PlatformId]} asks where to install, choose drive ${drive.id}.`;
    }
    const games = t.gameIds.map(gid => {
      const g = this.library.getGame(gid);
      if (!g) return null;
      const o = g.ownerships.find(x => x.platform === t.platform);
      const installedHere = !!o?.installed && (!!o.installPath ? existsSync(o.installPath) : true);
      const on = o?.installPath ? driveOf(o.installPath, drives) : null;
      const canInstall = !installedHere && !!o && adapter.capabilities.install && adapter.installPlan(o).kind === 'uri';
      return { gameId: gid, title: g.title, installed: installedHere, drive: on, canInstall, sizeBytes: o?.installSizeBytes ?? null };
    }).filter(Boolean) as { gameId: number; title: string; installed: boolean; drive: string | null; canInstall: boolean; sizeBytes: number | null }[];
    const need = games.filter(g => !g.installed).reduce((a, g) => a + (g.sizeBytes ?? 0), 0);
    if (drive && need > drive.freeBytes) warnings.push(`The missing games need about ${Math.ceil(need / 1024 ** 3)} GB, but ${drive.id} has ${Math.floor(drive.freeBytes / 1024 ** 3)} GB free.`);
    const launcherOnly = !adapter.capabilities.install;
    return { template: t, account: acc ? { id: acc.id, name: acc.name } : null, drive, driveHint, warnings, games, launcherOnly,
      note: launcherOnly ? `Alload cannot start installs for ${PLATFORM_NAMES[t.platform as PlatformId]}. Use “Open launcher” and install the listed games there.` : null };
  }

  // ---------- Home ----------
  homeSummary(): { gameSeconds: number; gameSecondsWeek: number; trackedSeconds: number; streamSeconds: number; streamSecondsWeek: number; sparks: null;
    games: number; installed: number; starred: number; updates: number; activeDownloads: number; playingNow: ReturnType<PlayTracker['running']>; trackingOk: boolean } {
    const games = this.listGames();
    const ids = new Set(games.map(g => g.id));
    const weekAgo = new Date(Date.now() - 7 * 86400_000).toISOString();
    const rec = this.db.prepare("SELECT game_id AS id, seconds, started_at AS at, source FROM playtime_records").all() as { id: number; seconds: number; at: string; source: string }[];
    const mine = rec.filter(r => ids.has(r.id));
    const sw = this.db.prepare('SELECT COALESCE(SUM(seconds),0) AS s, COALESCE(SUM(CASE WHEN started_at >= ? THEN seconds END),0) AS w FROM stream_watch').get(weekAgo) as { s: number; w: number };
    return {
      gameSeconds: mine.reduce((a, r) => a + r.seconds, 0),
      gameSecondsWeek: mine.filter(r => r.source === 'local-tracked' && r.at >= weekAgo).reduce((a, r) => a + r.seconds, 0),
      trackedSeconds: mine.filter(r => r.source === 'local-tracked').reduce((a, r) => a + r.seconds, 0),
      streamSeconds: sw.s, streamSecondsWeek: sw.w, sparks: null,
      games: games.length, installed: games.filter(g => g.ownerships.some(o => o.installed)).length, starred: games.filter(g => g.favorite).length,
      updates: this.pendingUpdates().filter(u => u.status === 'update-available').length,
      activeDownloads: this.downloads.list().filter(d => d.status === 'downloading' || d.status === 'queued').length,
      playingNow: this.tracker.running(), trackingOk: this.tracker.lastError === null,
    };
  }
  /** News for your Steam games: starred first, then most recently played, then installed. Up to 8 games. */
  async news(): Promise<NewsItem[]> {
    const games = this.listGames({ sort: 'last-played', dir: 'desc' }).filter(g => g.origin !== 'demo');
    const pick: { appId: string; gameId: number; title: string }[] = [];
    const add = (g: Game) => { const s = g.ownerships.find(o => o.platform === 'steam' && o.externalId); if (s && !pick.some(p => p.gameId === g.id)) pick.push({ appId: s.externalId!, gameId: g.id, title: g.title }); };
    for (const g of games) if (g.favorite) add(g);
    for (const g of games) if (g.lastPlayedAt) add(g);
    for (const g of games) if (g.ownerships.some(o => o.installed)) add(g);
    return (await steamNews(pick.slice(0, 8), this.fetchFn)).slice(0, 12);
  }

  // ---------- Demo mode ----------
  isDemo(): boolean { return this.getSetting('demo_mode') === '1'; }
  enableDemo(): number { const n = loadDemo(this.library); this.setSetting('demo_mode', '1'); return n; }
  disableDemo(): void { this.library.clearDemo(); this.setSetting('demo_mode', '0'); }

  // ---------- Platforms ----------
  listPlatforms(): PlatformInfo[] {
    return (Object.keys(ADAPTERS) as PlatformId[]).map(id => {
      const a = getAdapter(id);
      const probe = a.detectLauncher(this.opts.adapterOptions);
      const count = (this.db.prepare("SELECT COUNT(*) AS n FROM ownerships WHERE platform = ? AND origin <> 'demo'").get(id) as { n: number }).n;
      const sync = this.db.prepare('SELECT status, finished_at, message FROM sync_history WHERE platform = ? ORDER BY id DESC LIMIT 1').get(id) as any;
      const acct = this.db.prepare('SELECT label FROM accounts WHERE platform = ?').get(id) as { label: string } | undefined;
      return {
        id, name: (this.db.prepare('SELECT name FROM platforms WHERE id = ?').get(id) as { name: string }).name,
        capabilities: a.capabilities, launcherInstalled: probe.installed, launcherPath: probe.path,
        // No OAuth/credential flow exists yet, so nothing is ever "connected" via an account.
        connected: !!acct, accountLabel: acct?.label ?? null, gameCount: count,
        lastSyncAt: sync?.finished_at ?? null, lastSyncStatus: sync?.status ?? null, lastSyncMessage: sync?.message ?? null,
      };
    });
  }

  /** Scan the local machine for installed games on one platform. Never deletes existing entries. */
  async syncPlatform(id: PlatformId): Promise<{ found: number; added: number; updated: number; status: 'ok' | 'error'; message: string }> {
    const a = getAdapter(id);
    const started = now();
    if (!a.capabilities.detectInstalled) {
      const msg = 'Local detection is not implemented for this platform yet.';
      this.db.prepare('INSERT INTO sync_history(platform,started_at,finished_at,status,games_found,message) VALUES (?,?,?,?,?,?)')
        .run(id, started, now(), 'error', 0, msg);
      return { found: 0, added: 0, updated: 0, status: 'error', message: msg };
    }
    try {
      const detected = await a.detectInstalled(this.opts.adapterOptions);
      const { added, updated } = this.library.applyDetected(detected);
      const msg = detected.length ? `Found ${detected.length} installed game(s).` : 'No installed games found (is the launcher installed here?).';
      this.db.prepare('INSERT INTO sync_history(platform,started_at,finished_at,status,games_found,message) VALUES (?,?,?,?,?,?)')
        .run(id, started, now(), 'ok', detected.length, msg);
      this.verifyPaths(); this.fillArtwork();
      log.info('sync', { platform: id, found: detected.length });
      return { found: detected.length, added, updated, status: 'ok', message: msg };
    } catch (e) {
      const msg = `Sync failed: ${(e as Error).message}. Your library was not changed.`;
      this.db.prepare('INSERT INTO sync_history(platform,started_at,finished_at,status,games_found,message) VALUES (?,?,?,?,?,?)')
        .run(id, started, now(), 'error', 0, msg);
      log.error('sync failed', { platform: id, error: (e as Error).message });
      return { found: 0, added: 0, updated: 0, status: 'error', message: msg };
    }
  }

  /**
   * Gives every game a cover + wide background when a trustworthy source exists. Local only (no network, no account):
   * Steam store artwork by app id, and the Epic launcher's own catalog cache (by Epic app id, else exact title).
   * Only empty fields are filled, so artwork you set yourself is never replaced. Games with no source keep the placeholder.
   */
  fillArtwork(): { updated: number; stillMissing: number } {
    const rows = this.db.prepare(`SELECT id, title, developer, description, cover_url AS cover, background_url AS bg FROM games
      WHERE origin != 'demo' AND (cover_url IS NULL OR background_url IS NULL)`).all() as { id: number; title: string; developer: string | null; description: string | null; cover: string | null; bg: string | null }[];
    if (!rows.length) return { updated: 0, stillMissing: 0 };
    const own = this.db.prepare('SELECT platform, external_id AS ext FROM ownerships WHERE game_id = ?');
    const file = catalogFile(this.opts.adapterOptions ?? {});
    const catalog = file ? loadEpicCatalog(file) : null;
    const set = this.db.prepare(`UPDATE games SET cover_url = COALESCE(cover_url, ?), background_url = COALESCE(background_url, ?),
      developer = COALESCE(developer, ?), description = COALESCE(description, ?) WHERE id = ?`);
    let updated = 0, stillMissing = 0;
    for (const g of rows) {
      const owns = own.all(g.id) as { platform: string; ext: string | null }[];
      let art = null as ReturnType<typeof steamArt>;
      for (const o of owns) if (!art && o.platform === 'steam' && o.ext) art = steamArt(o.ext);
      if (catalog) for (const o of owns) if (o.platform === 'epic' && o.ext) { const e = catalog.byAppId.get(o.ext); if (e) { art = art ? { ...e, cover: art.cover ?? e.cover, hero: art.hero ?? e.hero } : e; } }
      if (!art && catalog) art = catalog.byTitle.get(normalizeTitle(g.title)) ?? null;
      if (!art) { stillMissing++; continue; }
      if ((g.cover || !art.cover) && (g.bg || !art.hero)) { continue; }
      set.run(art.cover, art.hero, art.developer ?? null, art.description ?? null, g.id); updated++;
    }
    return { updated, stillMissing };
  }

  /** "Check for games": scans every store that can detect installed games. */
  async syncAll(): Promise<{ platform: string; status: string; message: string }[]> {
    const out = [];
    for (const id of ['steam', 'epic'] as PlatformId[]) {
      try { const r = await this.syncPlatform(id); out.push({ platform: id, status: r.status, message: r.message }); }
      catch (e) { out.push({ platform: id, status: 'error', message: (e as Error).message }); }
    }
    return out;
  }

  adapterOptions() { return this.opts.adapterOptions ?? {}; }

  /** Refresh whether each recorded install directory still exists. */
  verifyPaths(): void {
    const rows = this.db.prepare('SELECT id, install_path FROM ownerships WHERE install_path IS NOT NULL').all() as { id: number; install_path: string }[];
    const up = this.db.prepare('UPDATE ownerships SET path_status = ? WHERE id = ?');
    for (const r of rows) up.run(existsSync(r.install_path) ? 'ok' : 'missing', r.id);
  }

  // ---------- Manual games ----------
  addManualGame(input: { title: string; executable?: string; installPath?: string; developer?: string; genres?: string[]; description?: string }): number {
    if (!input.title?.trim()) throw new Error('Title is required.');
    if (input.executable) { const e = validateExecutable(input.executable); if (e) throw new Error(e); }
    if (input.installPath) { const e = validateDirectory(input.installPath); if (e) throw new Error(e); }
    const id = this.library.addManualGame({
      title: input.title, developer: input.developer ?? null, genres: input.genres ?? [],
      description: input.description ?? null, executable: input.executable ?? null, installPath: input.installPath ?? null,
    });
    this.verifyPaths();
    return id;
  }

  // ---------- Launching ----------
  async launch(gameId: number, platform?: PlatformId): Promise<LaunchResult> {
    const game = this.library.getGame(gameId);
    if (!game) return { ok: false, method: 'none', message: 'Game not found.' };
    const own = platform ? game.ownerships.find(o => o.platform === platform)
      : game.ownerships.find(o => o.installed) ?? game.ownerships[0];
    if (!own) return { ok: false, method: 'none', message: 'No store association for this game.' };
    if (own.origin === 'demo') return { ok: false, method: 'none', message: 'Demo entry: nothing real to launch.' };
    if (this.activeLaunches.has(gameId)) return { ok: false, method: 'none', message: 'This game was just launched. Please wait.' };

    const result = await this.doLaunch(gameId, own);
    // Double-click guard applies only to launches that actually started; a failed attempt can be retried at once.
    if (result.ok) { this.activeLaunches.add(gameId); setTimeout(() => this.activeLaunches.delete(gameId), 5000).unref?.(); }
    return result;
  }

  private async doLaunch(gameId: number, own: Game['ownerships'][number]): Promise<LaunchResult> {
    const adapter = getAdapter(own.platform);
    const startedAt = now();
    if (own.platform === 'manual') {
      const exe = (this.db.prepare('SELECT executable FROM ownerships WHERE id = ?').get(own.id) as { executable: string | null }).executable;
      if (!exe) return { ok: false, method: 'none', message: 'No executable set. Use "Edit" on the game page to choose one.' };
      return launchExecutable(exe, this.runner, secs => this.library.recordPlaytime(gameId, 'manual', startedAt, secs));
    }
    const probe = adapter.detectLauncher(this.opts.adapterOptions);
    return executePlan(adapter.launchPlan(own), probe.path, this.runner);
  }

  // ---------- Install / update jobs (hand-off to official client) ----------
  requestJob(gameId: number, platform: PlatformId, kind: JobKind): Job {
    const game = this.library.getGame(gameId);
    if (!game) throw new Error('Game not found.');
    const own = game.ownerships.find(o => o.platform === platform);
    if (!own) throw new Error('Game is not associated with that platform.');
    if (own.origin === 'demo') throw new Error('Demo entry: no real install/update can be requested.');
    const adapter = getAdapter(platform);
    const cap = kind === 'install' ? adapter.capabilities.install : adapter.capabilities.update;
    if (!cap) throw new Error(`${adapter.capabilities.level} integration for this platform cannot start ${kind}s. Use the official launcher.`);
    try {
      const r = this.db.prepare('INSERT INTO jobs(game_id,platform,kind,status,progress,message,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(gameId, platform, kind, 'queued', null, null, now(), now());
      return this.getJob(Number(r.lastInsertRowid))!;
    } catch (e) {
      if (/UNIQUE/.test((e as Error).message)) throw new Error('An install/update for this game on this platform is already active.');
      throw e;
    }
  }

  async startJob(jobId: number): Promise<Job> {
    const job = this.getJob(jobId);
    if (!job) throw new Error('Job not found.');
    if (job.status !== 'queued') throw new Error(`Job is ${job.status}, not queued.`);
    const game = this.library.getGame(job.gameId)!;
    const own = game.ownerships.find(o => o.platform === job.platform)!;
    const adapter = getAdapter(job.platform);
    const plan = job.kind === 'install' ? adapter.installPlan(own) : adapter.updatePlan(own);
    const res = await executePlan(plan, adapter.detectLauncher(this.opts.adapterOptions).path, this.runner);
    // "requested" = handed to the official client. We never claim completion: it cannot be observed.
    this.setJob(jobId, res.ok ? 'requested' : 'failed', res.ok
      ? (job.kind === 'update'
        ? `Opened the ${adapter.id} downloads page. Alload cannot start the update itself: start it there if it has not begun. Alload cannot verify completion.`
        : `Handed to ${adapter.id}. Open the official client to watch progress; Alload cannot verify completion.`)
      : res.message);
    return this.getJob(jobId)!;
  }

  cancelJob(jobId: number): Job {
    const job = this.getJob(jobId);
    if (!job) throw new Error('Job not found.');
    if (job.status === 'queued') this.setJob(jobId, 'cancelled', 'Cancelled before being sent to the client.');
    else if (job.status === 'requested') this.setJob(jobId, 'cancelled', 'Dismissed in Alload. This does NOT cancel anything in the official client.');
    else throw new Error(`Job is already ${job.status}.`);
    return this.getJob(jobId)!;
  }

  /** User confirms the official client finished. Alload cannot verify this itself. */
  markJobCompletedByUser(jobId: number): Job {
    this.setJob(jobId, 'completed', 'Marked complete by you (not verified by Alload).');
    return this.getJob(jobId)!;
  }

  private setJob(id: number, status: Job['status'], message: string) {
    this.db.prepare('UPDATE jobs SET status = ?, message = ?, updated_at = ? WHERE id = ?').run(status, message, now(), id);
  }

  getJob(id: number): Job | null {
    const r = this.db.prepare('SELECT j.*, g.title FROM jobs j JOIN games g ON g.id = j.game_id WHERE j.id = ?').get(id) as any;
    return r ? this.rowToJob(r) : null;
  }
  listJobs(): Job[] {
    return (this.db.prepare('SELECT j.*, g.title FROM jobs j JOIN games g ON g.id = j.game_id ORDER BY j.id DESC').all() as any[]).map(r => this.rowToJob(r));
  }
  private rowToJob(r: any): Job {
    return { id: r.id, gameId: r.game_id, gameTitle: r.title, platform: r.platform, kind: r.kind, status: r.status,
      mode: 'client-handoff', progress: r.progress, message: r.message, createdAt: r.created_at, updatedAt: r.updated_at };
  }

  pendingUpdates(): { game: Game; platform: PlatformId; status: 'update-available' | 'unknown'; canRequest: boolean }[] {
    const out: { game: Game; platform: PlatformId; status: 'update-available' | 'unknown'; canRequest: boolean }[] = [];
    for (const g of this.listGames({ installed: 'installed' })) {
      for (const o of g.ownerships) {
        // Manual games have no store, hence no update concept; don't list them as "unknown".
        if (!o.installed || o.origin === 'demo' || o.platform === 'manual' || o.updateStatus === 'up-to-date') continue;
        out.push({ game: g, platform: o.platform, status: o.updateStatus === 'update-available' ? 'update-available' : 'unknown',
          canRequest: getAdapter(o.platform).capabilities.update });
      }
    }
    return out;
  }

  // ---------- Storage ----------
  storage(): { totalBytes: number; freeBytes: number | null; diskBytes: number | null; drives: { path: string; freeBytes: number; diskBytes: number }[]; lowSpace: boolean; items: any[] } {
    const items: any[] = [];
    let total = 0;
    for (const g of this.listGames()) {
      for (const o of g.ownerships) {
        if (!o.installPath) continue;
        const exists = existsSync(o.installPath);
        total += o.installSizeBytes ?? 0;
        items.push({ gameId: g.id, title: g.title, platform: o.platform, path: o.installPath, sizeBytes: o.installSizeBytes,
          pathStatus: exists ? 'ok' : 'missing', demo: o.origin === 'demo' });
      }
    }
    items.sort((a, b) => (b.sizeBytes ?? -1) - (a.sizeBytes ?? -1));
    // Free space per distinct drive that actually holds an install; falls back to the working drive.
    const drives = new Map<number, { path: string; freeBytes: number; diskBytes: number }>();
    for (const it of items) {
      if (it.demo || it.pathStatus !== 'ok') continue;
      try { const dev = statSync(it.path).dev; if (!drives.has(dev)) { const f = statfsSync(it.path); drives.set(dev, { path: it.path, freeBytes: f.bavail * f.bsize, diskBytes: f.blocks * f.bsize }); } } catch { /* skip */ }
    }
    if (drives.size === 0) { try { const f = statfsSync(process.cwd()); drives.set(0, { path: process.cwd(), freeBytes: f.bavail * f.bsize, diskBytes: f.blocks * f.bsize }); } catch { /* unknown */ } }
    const list = [...drives.values()];
    const free = list.length ? Math.min(...list.map(d => d.freeBytes)) : null;
    const disk = list.length ? list.reduce((a, d) => a + d.diskBytes, 0) : null;
    return { totalBytes: total, freeBytes: free, diskBytes: disk, drives: list, lowSpace: free !== null && free < 10 * 1024 ** 3, items };
  }

  async openFolder(path: string): Promise<LaunchResult> {
    const bad = validateDirectory(path);
    if (bad) return { ok: false, method: 'none', message: bad };
    // Only paths that Alload itself has recorded may be opened.
    const known = this.db.prepare('SELECT 1 FROM ownerships WHERE install_path = ? LIMIT 1').get(path);
    if (!known) return { ok: false, method: 'none', message: 'Path is not a recorded install location.' };
    const file = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    const r = await this.runner.run(file, [path], {});
    return r.ok ? { ok: true, method: 'none', message: 'Opened folder.' } : { ok: false, method: 'none', message: r.error ?? 'Failed' };
  }

  // ---------- Version, staleness and updates ----------
  private get root() { return this.opts.root ?? APP_ROOT; }
  /** loadedServer = code this process started with; diskServer/diskUi = what is on disk right now. */
  buildInfo() {
    return { version: readVersion(this.root), loadedServer: this.loadedServerId, diskServer: this.fp.get('server'), diskUi: this.fp.get('ui') };
  }
  uiId(): string { return this.fp.get('ui'); }

  updateUrl(): string | null { return this.getSetting('update_url') ?? this.env['ALLOAD_UPDATE_URL'] ?? (this.opts.dataDir ? DEFAULT_UPDATE_URL : null); }
  setUpdateUrl(url: string): string | null {
    if (!url.trim()) { this.db.prepare("DELETE FROM settings WHERE key = 'update_url'").run(); return null; }
    const v = validateUpdateUrl(url); this.setSetting('update_url', v); return v;
  }
  updateState(): UpdateState {
    return { currentVersion: readVersion(this.root), url: this.updateUrl(), lastCheckAt: this.upd.lastCheckAt, available: this.upd.available,
      availableVersion: this.upd.version, notes: this.upd.notes, error: this.upd.error, busy: this.upd.busy, canInstall: !!this.opts.dataDir };
  }
  private get httpGet(): HttpGet { return this.opts.httpGet ?? defaultGet; }
  private get publicKey() { return this.opts.updatePublicKeyPem ?? UPDATE_PUBLIC_KEY_PEM; }

  async checkUpdate(): Promise<UpdateState> {
    const url = this.updateUrl();
    if (!url) { this.upd.error = 'No update address is set. Add one in Settings.'; return this.updateState(); }
    if (this.upd.busy) return this.updateState();
    this.upd.busy = true;
    try {
      const r = await checkForUpdate(url, this.httpGet, readVersion(this.root), this.publicKey);
      Object.assign(this.upd, { lastCheckAt: now(), available: r.available, version: r.available ? r.version : null, notes: r.available ? r.notes : null, error: null });
    } catch (e) {
      this.upd.lastCheckAt = now(); this.upd.error = `Could not check for updates: ${(e as Error).message}`; // keep the app running as-is
      log.warn('update check failed', { error: (e as Error).message });
    } finally { this.upd.busy = false; }
    return this.updateState();
  }

  /** Download + verify + install the newest signed update. Caller restarts the server afterwards. */
  async installUpdate(): Promise<{ ok: boolean; changed: number; message: string }> {
    const url = this.updateUrl();
    if (!url) return { ok: false, changed: 0, message: 'No update address is set.' };
    if (!this.opts.dataDir) return { ok: false, changed: 0, message: 'Updating is not available in this configuration.' };
    if (this.upd.busy) return { ok: false, changed: 0, message: 'An update operation is already running.' };
    this.upd.busy = true;
    try {
      const current = readVersion(this.root);
      const manifest = await fetchManifest(url, this.httpGet, this.publicKey);
      if (!isNewer(manifest.version, current)) { this.upd.available = false; return { ok: true, changed: 0, message: 'You already have the newest version.' }; }
      const changed = await applyUpdate(manifest, url, this.httpGet, this.root, this.opts.dataDir, current);
      this.upd.available = false; this.upd.version = null; this.upd.error = null;
      this.fp.invalidate();
      log.info('update installed', { from: current, to: manifest.version, files: changed });
      return { ok: true, changed, message: `Updated ${current} → ${manifest.version} (${changed} file(s)). Restart to use it.` };
    } catch (e) {
      this.upd.error = (e as Error).message;
      return { ok: false, changed: 0, message: (e as Error).message };
    } finally { this.upd.busy = false; }
  }

  // ---------- Editing ----------
  updateGame(id: number, patch: Parameters<Library['updateMeta']>[1]): void { this.library.updateMeta(id, patch); }

  /** Add or change a store association (e.g. "I also own this on GOG", or set the exe of a manual game). */
  setOwnership(gameId: number, platform: PlatformId, input: { externalId?: string | null; executable?: string | null; installPath?: string | null }): void {
    if (!this.library.getGame(gameId)) throw new Error('Game not found.');
    if (input.executable) { const e = validateExecutable(input.executable); if (e) throw new Error(e); }
    if (input.installPath) { const e = validateDirectory(input.installPath); if (e) throw new Error(e); }
    if (input.externalId && !/^[A-Za-z0-9_.-]{1,128}$/.test(input.externalId)) throw new Error('Store id may only contain letters, digits, dot, dash and underscore.');
    const existing = this.library.getGame(gameId)!.ownerships.find(o => o.platform === platform);
    const exeRow = existing ? (this.db.prepare('SELECT executable FROM ownerships WHERE id = ?').get(existing.id) as { executable: string | null }).executable : null;
    const exe = input.executable ?? exeRow;
    const path = input.installPath ?? existing?.installPath ?? null;
    this.library.upsertOwnership(gameId, {
      platform, externalId: input.externalId ?? existing?.externalId ?? null, executable: exe, installPath: path,
      installed: !!(existing?.installed || exe || path), installSizeBytes: existing?.installSizeBytes ?? null,
      updateStatus: existing?.updateStatus,
    }, existing?.origin === 'demo' ? 'user' : (existing?.origin ?? 'user'));
    this.verifyPaths();
  }

  removeOwnership(gameId: number, platform: PlatformId): void { this.library.removeOwnership(gameId, platform); }

  async openLauncher(platform: PlatformId): Promise<LaunchResult> {
    const a = getAdapter(platform);
    if (platform === 'manual') return { ok: false, method: 'none', message: 'Manual games have no launcher.' };
    const probe = a.detectLauncher(this.opts.adapterOptions);
    if (!probe.path) return { ok: false, method: 'none', message: probe.installed === null ? 'Alload cannot locate this launcher on this OS.' : 'Launcher not found at its default location.' };
    return executePlan({ kind: 'launcher-only', reason: 'Opened the launcher itself.' }, probe.path, this.runner);
  }

  /** User-triggered: measure a recorded install folder and store the size. Bounded; returns null if too large to measure. */
  async measureInstall(gameId: number, platform: PlatformId): Promise<number | null> {
    const o = this.library.getGame(gameId)?.ownerships.find(x => x.platform === platform);
    if (!o?.installPath) throw new Error('No install folder recorded for that store.');
    if (validateDirectory(o.installPath)) throw new Error('The install folder is missing.');
    const bytes = await this.measureDir(o.installPath);
    if (bytes !== null) this.library.setMeasuredSize(gameId, platform, bytes);
    return bytes;
  }

  /** Portable export of everything the user created. No secrets exist in the DB, so none are exported. */
  exportLibrary() {
    return { app: 'alload', version: 1, exportedAt: now(), games: this.library.listGames().filter(g => g.origin !== 'demo').map(g => ({
      title: g.title, developer: g.developer, publisher: g.publisher, releaseDate: g.releaseDate, genres: g.genres, description: g.description,
      favorite: g.favorite, userRating: g.userRating, notes: g.notes, completion: g.completion, playtimeSeconds: g.playtimeSeconds,
      stores: g.ownerships.map(o => ({ platform: o.platform, externalId: o.externalId, installed: o.installed, installPath: o.installPath })),
      collections: this.library.listCollections().filter(c => g.collections.includes(c.id)).map(c => c.name) })) };
  }

  /**
   * Merge a JSON export (from exportLibrary) into this library. Additive and conservative:
   * existing games keep their data; ratings/notes/status/favourite are only filled when currently unset;
   * existing store links are never modified; nothing is deleted.
   */
  importLibrary(data: unknown): { added: number; merged: number; skipped: number } {
    const d = data as any;
    if (!d || d.app !== 'alload' || d.version !== 1 || !Array.isArray(d.games)) throw new Error('This is not an Alload export file (expected app "alload", version 1).');
    if (d.games.length > 50_000) throw new Error('Export is too large.');
    let added = 0, merged = 0, skipped = 0;
    const str = (v: unknown, max = 5000) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
    tx(this.db, () => {
      for (const g of d.games) {
        const title = str(g?.title, 300);
        if (!title) { skipped++; continue; }
        const rel = str(g.releaseDate, 10);
        const { id, created } = this.library.upsertGame({
          title, developer: str(g.developer, 300), publisher: str(g.publisher, 300), releaseDate: rel && /^\d{4}(-\d{2}(-\d{2})?)?$/.test(rel) ? rel : null,
          genres: Array.isArray(g.genres) ? g.genres.filter((x: unknown) => typeof x === 'string').slice(0, 20) : [], description: str(g.description, 5000),
        }, 'user');
        created ? added++ : merged++;
        const cur = this.library.getGame(id)!;
        const rating = typeof g.userRating === 'number' && g.userRating >= 0 && g.userRating <= 10 ? g.userRating : null;
        const completion = ['not-started', 'playing', 'completed', 'dropped'].includes(g.completion) ? g.completion : null;
        this.library.updateUserData(id, {
          ...(g.favorite === true && !cur.favorite ? { favorite: true } : {}),
          ...(cur.userRating === null && rating !== null ? { userRating: rating } : {}),
          ...(cur.notes === null && str(g.notes) ? { notes: str(g.notes) } : {}),
          ...(cur.completion === null && completion ? { completion } : {}),
        });
        if (cur.playtimeSeconds === 0 && typeof g.playtimeSeconds === 'number' && g.playtimeSeconds > 0)
          this.library.recordPlaytime(id, null, '1970-01-01T00:00:00.000Z', g.playtimeSeconds, 'imported');
        for (const st of Array.isArray(g.stores) ? g.stores : []) {
          if (typeof st?.platform !== 'string' || !(st.platform in ADAPTERS) || cur.ownerships.some(o => o.platform === st.platform)) continue;
          const ext = typeof st.externalId === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(st.externalId) ? st.externalId : null;
          const path = typeof st.installPath === 'string' && !validateDirectory(st.installPath) ? st.installPath : null;
          this.library.upsertOwnership(id, { platform: st.platform as PlatformId, externalId: ext, installPath: path, installed: !!path }, 'user');
        }
        for (const name of Array.isArray(g.collections) ? g.collections : []) {
          const n = str(name, 100); if (!n) continue;
          const row = this.db.prepare('SELECT id FROM collections WHERE name = ?').get(n) as { id: number } | undefined;
          this.library.setInCollection(row?.id ?? this.library.createCollection(n), id, true);
        }
      }
    });
    this.verifyPaths();
    return { added, merged, skipped };
  }

  // ---------- Reviews ----------
  private get fetchFn(): Fetch { return this.opts.fetch ?? ((u, i) => fetch(u, i)); }
  private get env() { return this.opts.env ?? process.env; }
  static readonly REVIEW_TTL_MS = 24 * 3600_000;

  /** Refresh review scores for one game from every connected source. Cached for 24h unless forced. */
  async refreshReviews(gameId: number, force = false): Promise<{ updated: string[]; messages: string[] }> {
    const game = this.library.getGame(gameId);
    if (!game) throw new Error('Game not found.');
    if (game.origin === 'demo') return { updated: [], messages: ['Demo entry: no real review lookup.'] };
    const updated: string[] = [], messages: string[] = [];
    const steam = game.ownerships.find(o => o.platform === 'steam' && o.externalId);
    if (!steam) messages.push('Steam reviews: this game has no known Steam app id.');
    else {
      const cached = game.reviews.find(r => r.source === 'steam');
      if (!force && cached && Date.now() - new Date(cached.fetchedAt).getTime() < AppService.REVIEW_TTL_MS) messages.push('Steam reviews: cached (less than 24h old).');
      else {
        const r = await fetchSteamReviews(steam.externalId!, this.fetchFn);
        if (r.ok) { this.library.upsertReview(gameId, r.score); updated.push('steam'); }
        else messages.push(`Steam reviews: ${r.message}`); // existing cached score, if any, is kept
      }
    }
    messages.push('OpenCritic, IGDB: not configured. Metacritic: no public API.');
    return { updated, messages };
  }

  // ---------- Steam owned-library import (official Web API) ----------
  async importSteamOwned(): Promise<{ ok: boolean; added: number; linked: number; message: string }> {
    const steamId = this.getSetting('steam_id') ?? '';
    const r = await fetchOwnedGames(this.env['ALLOAD_STEAM_API_KEY'] ?? '', steamId, this.fetchFn);
    const started = now();
    if (!r.ok) {
      this.db.prepare('INSERT INTO sync_history(platform,started_at,finished_at,status,games_found,message) VALUES (?,?,?,?,?,?)').run('steam', started, now(), 'error', 0, r.message);
      return { ok: false, added: 0, linked: 0, message: r.message };
    }
    const { added, linked } = this.library.applyOwned('steam', r.games.map(g => ({
      externalId: g.appId, title: g.title, storeUrl: `https://store.steampowered.com/app/${g.appId}`, playtimeSeconds: g.playtimeSeconds, lastPlayedAt: g.lastPlayedAt })));
    this.fillArtwork();
    const message = `Imported ${r.games.length} owned game(s): ${added} new, ${linked} already in your library.`;
    this.db.prepare('INSERT INTO sync_history(platform,started_at,finished_at,status,games_found,message) VALUES (?,?,?,?,?,?)').run('steam', started, now(), 'ok', r.games.length, message);
    return { ok: true, added, linked, message };
  }

  // ---------- Backup ----------
  backup(destFile: string): void { backupDatabase(this.db, destFile); }

  /** Disk-usage helper for the user-triggered "measure folder" action. Bounded to avoid hanging. */
  async measureDir(path: string, limit = 200_000): Promise<number | null> {
    let total = 0, seen = 0;
    const stack = [path];
    while (stack.length) {
      const d = stack.pop()!;
      let entries: string[];
      try { entries = readdirSync(d); } catch { continue; }
      for (const e of entries) {
        if (++seen > limit) return null;
        if (seen % 2000 === 0) await new Promise(r => setImmediate(r)); // yield so the UI/API stays responsive
        const p = join(d, e);
        try { const st = lstatSync(p); if (st.isSymbolicLink()) continue; if (st.isDirectory()) stack.push(p); else total += st.size; } catch { /* skip */ }
      }
    }
    return total;
  }
}
