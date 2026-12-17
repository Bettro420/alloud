import type { DB } from './db.ts';
import { tx } from './db.ts';
import type {
  Collection, DataOrigin, DetectedGame, Game, GameOwnership, LibraryQuery, PlatformId, ReviewScore,
} from '../types.ts';

export function normalizeTitle(t: string): string {
  // Strip trademark symbols BEFORE NFKD, which would otherwise turn ™ into the letters "TM".
  return t.replace(/[™®©]/g, '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\b(game of the year|goty|definitive|complete|deluxe|ultimate|standard|enhanced|remastered)\s+edition\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

const now = () => new Date().toISOString();

export interface NewGameInput {
  title: string;
  developer?: string | null; publisher?: string | null; releaseDate?: string | null;
  genres?: string[]; description?: string | null; coverUrl?: string | null;
  backgroundUrl?: string | null; officialUrl?: string | null;
}
export interface NewOwnershipInput {
  platform: PlatformId; externalId?: string | null; storeUrl?: string | null;
  installed?: boolean; installPath?: string | null; installSizeBytes?: number | null;
  executable?: string | null; updateStatus?: GameOwnership['updateStatus'];
  ownerAccount?: string | null;
}

export class Library {
  private db: DB;
  constructor(db: DB) { this.db = db; }

  /** Find-or-create by normalized title; guarantees no duplicate library entries across stores. */
  upsertGame(input: NewGameInput, origin: DataOrigin): { id: number; created: boolean } {
    const norm = normalizeTitle(input.title);
    if (!norm) throw new Error('Game title is required');
    const existing = this.db.prepare('SELECT id FROM games WHERE normalized_title = ?').get(norm) as { id: number } | undefined;
    if (existing) {
      // A real (non-demo) entry claiming a demo title adopts it so clearing demo data can't delete it.
      if (origin !== 'demo') this.db.prepare("UPDATE games SET origin = ? WHERE id = ? AND origin = 'demo'").run(origin, existing.id);
      // Only fill gaps; never overwrite user/previously fetched data.
      this.db.prepare(`UPDATE games SET
        developer = COALESCE(developer, ?), publisher = COALESCE(publisher, ?),
        release_date = COALESCE(release_date, ?), description = COALESCE(description, ?),
        cover_url = COALESCE(cover_url, ?), background_url = COALESCE(background_url, ?),
        official_url = COALESCE(official_url, ?) WHERE id = ?`)
        .run(input.developer ?? null, input.publisher ?? null, input.releaseDate ?? null,
          input.description ?? null, input.coverUrl ?? null, input.backgroundUrl ?? null,
          input.officialUrl ?? null, existing.id);
      return { id: existing.id, created: false };
    }
    const r = this.db.prepare(`INSERT INTO games
      (title, normalized_title, developer, publisher, release_date, genres, description, cover_url, background_url, official_url, added_at, origin)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(input.title.trim(), norm, input.developer ?? null, input.publisher ?? null, input.releaseDate ?? null,
        JSON.stringify(input.genres ?? []), input.description ?? null, input.coverUrl ?? null,
        input.backgroundUrl ?? null, input.officialUrl ?? null, now(), origin);
    return { id: Number(r.lastInsertRowid), created: true };
  }

  upsertOwnership(gameId: number, o: NewOwnershipInput, origin: DataOrigin): void {
    this.db.prepare(`INSERT INTO ownerships
      (game_id, platform, external_id, store_url, installed, install_path, install_size_bytes, path_status, executable, update_status, update_checked_at, origin, owner_account)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(game_id, platform) DO UPDATE SET
        external_id = COALESCE(excluded.external_id, external_id),
        store_url = COALESCE(excluded.store_url, store_url),
        installed = excluded.installed,
        install_path = COALESCE(excluded.install_path, install_path),
        install_size_bytes = COALESCE(excluded.install_size_bytes, install_size_bytes),
        path_status = excluded.path_status,
        executable = COALESCE(excluded.executable, executable),
        update_status = excluded.update_status,
        update_checked_at = excluded.update_checked_at,
        owner_account = COALESCE(excluded.owner_account, owner_account)`)
      .run(gameId, o.platform, o.externalId ?? null, o.storeUrl ?? null, o.installed ? 1 : 0,
        o.installPath ?? null, o.installSizeBytes ?? null, o.installed ? 'unknown' : 'unknown',
        o.executable ?? null, o.updateStatus ?? 'unknown', o.updateStatus ? now() : null, origin, o.ownerAccount ?? null);
  }

  addManualGame(input: NewGameInput & { executable?: string | null; installPath?: string | null; platform?: PlatformId }): number {
    return tx(this.db, () => {
      const { id } = this.upsertGame(input, 'user');
      this.upsertOwnership(id, {
        platform: input.platform ?? 'manual',
        installed: !!(input.executable || input.installPath),
        installPath: input.installPath ?? null, executable: input.executable ?? null,
      }, 'user');
      return id;
    });
  }

  /** Apply detected installs. Does not remove anything: user data and previous entries are preserved. */
  applyDetected(list: DetectedGame[]): { added: number; updated: number } {
    let added = 0, updated = 0;
    tx(this.db, () => {
      for (const d of list) {
        const { id, created } = this.upsertGame({ title: d.title }, 'detected');
        this.upsertOwnership(id, {
          platform: d.platform, externalId: d.externalId, storeUrl: d.storeUrl ?? null,
          installed: !!d.installPath, installPath: d.installPath, installSizeBytes: d.installSizeBytes ?? null,
          executable: d.executable ?? null, updateStatus: d.updateStatus, ownerAccount: d.ownerAccount ?? null,
        }, 'detected');
        created ? added++ : updated++;
      }
    });
    return { added, updated };
  }

  /**
   * Apply owned-library data from a store API. Never changes install state, paths or user data;
   * only adds missing games/ownerships and refreshes imported playtime (replaced, not accumulated).
   */
  applyOwned(platform: PlatformId, items: { externalId: string; title: string; storeUrl?: string | null; playtimeSeconds?: number; lastPlayedAt?: string | null }[]): { added: number; linked: number } {
    let added = 0, linked = 0;
    tx(this.db, () => {
      for (const it of items) {
        const byExt = this.db.prepare('SELECT game_id FROM ownerships WHERE platform = ? AND external_id = ?').get(platform, it.externalId) as { game_id: number } | undefined;
        let gameId: number;
        if (byExt) { gameId = byExt.game_id; linked++; }
        else {
          const g = this.upsertGame({ title: it.title }, 'platform');
          gameId = g.id; g.created ? added++ : linked++;
          this.db.prepare(`INSERT INTO ownerships (game_id, platform, external_id, store_url, installed, path_status, update_status, origin)
            VALUES (?,?,?,?,0,'unknown','unknown','platform')
            ON CONFLICT(game_id, platform) DO UPDATE SET external_id = COALESCE(external_id, excluded.external_id), store_url = COALESCE(store_url, excluded.store_url)`)
            .run(gameId, platform, it.externalId, it.storeUrl ?? null);
        }
        if (it.playtimeSeconds && it.playtimeSeconds > 0) {
          this.db.prepare("DELETE FROM playtime_records WHERE game_id = ? AND platform = ? AND source = 'imported'").run(gameId, platform);
          this.recordPlaytime(gameId, platform, it.lastPlayedAt ?? '1970-01-01T00:00:00.000Z', it.playtimeSeconds, 'imported');
        }
      }
    });
    return { added, linked };
  }

  private rowToGame(r: any): Game {
    const id = r.id as number;
    const own = this.db.prepare('SELECT * FROM ownerships WHERE game_id = ? ORDER BY platform').all(id) as any[];
    const cols = this.db.prepare('SELECT collection_id FROM collection_games WHERE game_id = ?').all(id) as any[];
    const rev = this.db.prepare('SELECT * FROM review_scores WHERE game_id = ? ORDER BY source').all(id) as any[];
    const pt = this.db.prepare(`SELECT COALESCE(SUM(seconds),0) AS s, MAX(CASE WHEN started_at > '1971' THEN started_at END) AS last FROM playtime_records WHERE game_id = ?`).get(id) as any;
    return {
      id, title: r.title, normalizedTitle: r.normalized_title, developer: r.developer, publisher: r.publisher,
      releaseDate: r.release_date, genres: JSON.parse(r.genres), description: r.description,
      coverUrl: r.cover_url, backgroundUrl: r.background_url, officialUrl: r.official_url,
      favorite: !!r.favorite, hidden: !!r.hidden, userRating: r.user_rating, notes: r.notes, completion: r.completion,
      playtimeSeconds: pt.s, lastPlayedAt: pt.last, addedAt: r.added_at, origin: r.origin,
      ownerships: own.map((o): GameOwnership => ({
        id: o.id, gameId: o.game_id, platform: o.platform, externalId: o.external_id, storeUrl: o.store_url,
        installed: !!o.installed, installPath: o.install_path, installSizeBytes: o.install_size_bytes,
        pathStatus: o.path_status, updateStatus: o.update_status, updateCheckedAt: o.update_checked_at, ownerAccount: o.owner_account ?? null, origin: o.origin,
      })),
      collections: cols.map(c => c.collection_id),
      reviews: rev.map((v): ReviewScore => ({
        source: v.source, sourceName: v.source_name, score: v.score, scaleMin: v.scale_min, scaleMax: v.scale_max,
        scaleLabel: v.scale_label, reviewCount: v.review_count, url: v.url, fetchedAt: v.fetched_at, origin: v.origin,
      })),
    };
  }

  getGame(id: number): Game | null {
    const r = this.db.prepare('SELECT * FROM games WHERE id = ?').get(id);
    return r ? this.rowToGame(r) : null;
  }

  listGames(q: LibraryQuery = {}): Game[] {
    const rows = this.db.prepare('SELECT * FROM games').all();
    let games = rows.map(r => this.rowToGame(r));
    const hid = q.hidden ?? 'exclude';
    if (hid !== 'include') games = games.filter(g => g.hidden === (hid === 'only'));
    if (q.steamAccount) {
      // A game is left out only when EVERY ownership is a Steam install that belongs to another account.
      const acc = q.steamAccount;
      games = games.filter(g => !g.ownerships.length || g.ownerships.some(o => o.platform !== 'steam' || !o.ownerAccount || o.ownerAccount === acc));
    }
    if (q.search?.trim()) {
      const s = normalizeTitle(q.search);
      games = games.filter(g => g.normalizedTitle.includes(s) || g.title.toLowerCase().includes(q.search!.trim().toLowerCase()));
    }
    if (q.platform) games = games.filter(g => g.ownerships.some(o => o.platform === q.platform));
    if (q.genre) games = games.filter(g => g.genres.some(x => x.toLowerCase() === q.genre!.toLowerCase()));
    if (q.installed) games = games.filter(g => g.ownerships.some(o => o.installed) === (q.installed === 'installed'));
    if (q.favorite) games = games.filter(g => g.favorite);
    if (q.collectionId) games = games.filter(g => g.collections.includes(q.collectionId!));
    const dir = q.dir === 'desc' ? -1 : 1;
    const cmpNum = (a: number | null, b: number | null) => (a ?? -Infinity) - (b ?? -Infinity);
    const avgPct = (g: Game) => g.reviews.length
      ? g.reviews.reduce((s, r) => s + (r.score - r.scaleMin) / (r.scaleMax - r.scaleMin), 0) / g.reviews.length : null;
    const sort = q.sort ?? 'name';
    games.sort((a, b) => {
      switch (sort) {
        case 'last-played': return dir * ((a.lastPlayedAt ?? '').localeCompare(b.lastPlayedAt ?? ''));
        case 'playtime': return dir * (a.playtimeSeconds - b.playtimeSeconds);
        case 'added': return dir * a.addedAt.localeCompare(b.addedAt);
        case 'release': return dir * ((a.releaseDate ?? '').localeCompare(b.releaseDate ?? ''));
        case 'rating': return dir * cmpNum(a.userRating ?? avgPct(a), b.userRating ?? avgPct(b));
        default: return dir * a.title.localeCompare(b.title);
      }
    });
    // Starred games always come first; the chosen sort order applies inside each group (Array.sort is stable).
    games.sort((a, b) => Number(b.favorite) - Number(a.favorite));
    return games;
  }

  setHidden(id: number, hidden: boolean): void {
    if (this.db.prepare('UPDATE games SET hidden = ? WHERE id = ?').run(hidden ? 1 : 0, id).changes === 0) throw new Error('Game not found');
  }

  updateUserData(id: number, patch: { favorite?: boolean; userRating?: number | null; notes?: string | null; completion?: Game['completion'] }): void {
    const sets: string[] = []; const vals: any[] = [];
    if (patch.favorite !== undefined) { sets.push('favorite = ?'); vals.push(patch.favorite ? 1 : 0); }
    if (patch.userRating !== undefined) {
      if (patch.userRating !== null && (patch.userRating < 0 || patch.userRating > 10)) throw new Error('Rating must be between 0 and 10');
      sets.push('user_rating = ?'); vals.push(patch.userRating);
    }
    if (patch.notes !== undefined) { sets.push('notes = ?'); vals.push(patch.notes); }
    if (patch.completion !== undefined) { sets.push('completion = ?'); vals.push(patch.completion); }
    if (!sets.length) return;
    const r = this.db.prepare(`UPDATE games SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
    if (r.changes === 0) throw new Error('Game not found');
  }

  updateMeta(id: number, m: { title?: string; developer?: string | null; publisher?: string | null; releaseDate?: string | null; genres?: string[]; description?: string | null; coverUrl?: string | null; officialUrl?: string | null }): void {
    const sets: string[] = []; const vals: any[] = [];
    const add = (col: string, v: unknown) => { sets.push(`${col} = ?`); vals.push(v); };
    if (m.title !== undefined) {
      const norm = normalizeTitle(m.title);
      if (!norm) throw new Error('Title is required.');
      const clash = this.db.prepare('SELECT id FROM games WHERE normalized_title = ? AND id <> ?').get(norm, id);
      if (clash) throw new Error('Another game in your library already has that title.');
      add('title', m.title.trim()); add('normalized_title', norm);
    }
    for (const [k, col] of [['developer', 'developer'], ['publisher', 'publisher'], ['description', 'description']] as const) if (m[k] !== undefined) add(col, m[k]?.trim() || null);
    if (m.releaseDate !== undefined) {
      if (m.releaseDate && !/^\d{4}(-\d{2}(-\d{2})?)?$/.test(m.releaseDate)) throw new Error('Release date must look like 2024, 2024-03 or 2024-03-14.');
      add('release_date', m.releaseDate || null);
    }
    if (m.genres !== undefined) add('genres', JSON.stringify(m.genres.map(g => g.trim()).filter(Boolean)));
    for (const [k, col] of [['coverUrl', 'cover_url'], ['officialUrl', 'official_url']] as const) if (m[k] !== undefined) {
      if (m[k] && !/^https:\/\/[^\s]+$/.test(m[k]!)) throw new Error('URLs must start with https://');
      add(col, m[k] || null);
    }
    if (!sets.length) return;
    const r = this.db.prepare(`UPDATE games SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
    if (r.changes === 0) throw new Error('Game not found');
  }

  removeOwnership(gameId: number, platform: PlatformId): void {
    const n = (this.db.prepare('SELECT COUNT(*) AS n FROM ownerships WHERE game_id = ?').get(gameId) as { n: number }).n;
    if (n <= 1) throw new Error('A game needs at least one store. Remove the game itself instead.');
    this.db.prepare('DELETE FROM ownerships WHERE game_id = ? AND platform = ?').run(gameId, platform);
  }

  setMeasuredSize(gameId: number, platform: PlatformId, bytes: number): void {
    this.db.prepare('UPDATE ownerships SET install_size_bytes = ? WHERE game_id = ? AND platform = ?').run(bytes, gameId, platform);
  }

  deleteGame(id: number): void { this.db.prepare('DELETE FROM games WHERE id = ?').run(id); }

  // ---- Collections ----
  listCollections(): Collection[] {
    return (this.db.prepare(`SELECT c.id, c.name, COUNT(cg.game_id) AS n FROM collections c
      LEFT JOIN collection_games cg ON cg.collection_id = c.id GROUP BY c.id ORDER BY c.name`).all() as any[])
      .map(r => ({ id: r.id, name: r.name, gameCount: r.n }));
  }
  createCollection(name: string): number {
    const r = this.db.prepare('INSERT INTO collections(name) VALUES (?)').run(name.trim());
    return Number(r.lastInsertRowid);
  }
  deleteCollection(id: number): void { this.db.prepare('DELETE FROM collections WHERE id = ?').run(id); }
  setInCollection(collectionId: number, gameId: number, member: boolean): void {
    if (member) this.db.prepare('INSERT OR IGNORE INTO collection_games(collection_id, game_id) VALUES (?,?)').run(collectionId, gameId);
    else this.db.prepare('DELETE FROM collection_games WHERE collection_id = ? AND game_id = ?').run(collectionId, gameId);
  }

  // ---- Playtime (local tracking) ----
  recordPlaytime(gameId: number, platform: PlatformId | null, startedAt: string, seconds: number, source: 'local-tracked' | 'imported' = 'local-tracked'): void {
    this.db.prepare('INSERT INTO playtime_records(game_id, platform, started_at, seconds, source) VALUES (?,?,?,?,?)')
      .run(gameId, platform, startedAt, Math.max(0, Math.round(seconds)), source);
  }

  upsertReview(gameId: number, r: Omit<ReviewScore, 'fetchedAt'>): void {
    this.db.prepare(`INSERT INTO review_scores
      (game_id, source, source_name, score, scale_min, scale_max, scale_label, review_count, url, fetched_at, origin)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(game_id, source) DO UPDATE SET score = excluded.score, scale_min = excluded.scale_min,
        scale_max = excluded.scale_max, scale_label = excluded.scale_label, review_count = excluded.review_count,
        url = excluded.url, fetched_at = excluded.fetched_at, origin = excluded.origin`)
      .run(gameId, r.source, r.sourceName, r.score, r.scaleMin, r.scaleMax, r.scaleLabel, r.reviewCount, r.url, now(), r.origin);
  }

  setGameMeta(id: number, m: { genres?: string[]; developer?: string; publisher?: string; releaseDate?: string; description?: string }): void {
    this.db.prepare(`UPDATE games SET genres = COALESCE(?, genres), developer = COALESCE(?, developer),
      publisher = COALESCE(?, publisher), release_date = COALESCE(?, release_date), description = COALESCE(?, description) WHERE id = ?`)
      .run(m.genres ? JSON.stringify(m.genres) : null, m.developer ?? null, m.publisher ?? null, m.releaseDate ?? null, m.description ?? null, id);
  }

  genres(): string[] {
    const set = new Set<string>();
    for (const r of this.db.prepare('SELECT genres FROM games').all() as any[]) for (const g of JSON.parse(r.genres)) set.add(g);
    return [...set].sort();
  }

  /** Remove demo-origin rows only. User and detected data are untouched. */
  clearDemo(): void {
    this.db.prepare("DELETE FROM games WHERE origin = 'demo'").run();
  }
}
