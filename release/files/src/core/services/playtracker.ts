import { execFile } from 'node:child_process';
import { readdirSync, readlinkSync } from 'node:fs';
import { join, sep } from 'node:path';
import type { DB } from '../database/db.ts';

/** Absolute paths of the programs running right now, or null when they cannot be read. Nothing is stored. */
export type ProcessLister = () => Promise<string[] | null>;

export const defaultProcessLister: ProcessLister = () => new Promise(resolve => {
  if (process.platform === 'win32') {
    // Official Windows management API, no shell. Only executable paths are read.
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_Process | ForEach-Object { $_.ExecutablePath }'],
      { windowsHide: true, timeout: 20000, maxBuffer: 8 * 1024 * 1024 },
      (err, out) => resolve(err ? null : out.split(/\r?\n/).map(s => s.trim()).filter(Boolean)));
    return;
  }
  if (process.platform === 'linux') {
    const out: string[] = [];
    try {
      for (const d of readdirSync('/proc')) {
        if (!/^\d+$/.test(d)) continue;
        try { out.push(readlinkSync(join('/proc', d, 'exe'))); } catch { /* other user's process */ }
      }
      resolve(out);
    } catch { resolve(null); }
    return;
  }
  execFile('ps', ['-axo', 'comm='], { timeout: 10000 }, (err, out) => resolve(err ? null : out.split('\n').map(s => s.trim()).filter(Boolean)));
});

interface Session { rowId: number; startedMs: number; lastSeenMs: number; title: string }

/**
 * Measures real playtime for store games no matter how they were started: every interval it checks whether any
 * running program lives inside a game's install folder. Each session is one playtime record whose length is updated
 * on every check, so a crash or shutdown loses at most one interval. Manual games are skipped (their launch is
 * already timed by Alload's launcher).
 */
export class PlayTracker {
  private db: DB;
  private list: ProcessLister;
  private sessions = new Map<number, Session>();
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private caseInsensitive: boolean;
  lastError: string | null = null;

  constructor(db: DB, list: ProcessLister = defaultProcessLister, platform: NodeJS.Platform = process.platform) {
    this.db = db; this.list = list; this.caseInsensitive = platform === 'win32' || platform === 'darwin';
  }

  start(intervalMs = 30_000): void {
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref?.();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; this.sessions.clear(); }

  running(): { gameId: number; title: string; startedAt: string; seconds: number }[] {
    return [...this.sessions.entries()].map(([gameId, s]) => ({ gameId, title: s.title, startedAt: new Date(s.startedMs).toISOString(), seconds: Math.round((Date.now() - s.startedMs) / 1000) }));
  }

  async tick(nowMs = Date.now()): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const procs = await this.list();
      if (!procs) { this.lastError = 'Could not read running programs.'; return; }
      this.lastError = null;
      const norm = (p: string) => (this.caseInsensitive ? p.toLowerCase() : p);
      const running = procs.map(norm);
      const games = this.db.prepare(`SELECT o.game_id AS id, o.platform, o.install_path AS path, g.title FROM ownerships o JOIN games g ON g.id = o.game_id
        WHERE o.installed = 1 AND o.install_path IS NOT NULL AND o.platform != 'manual' AND o.origin != 'demo'`).all() as { id: number; platform: string; path: string; title: string }[];
      const seen = new Map<number, { platform: string; title: string }>();
      for (const g of games) {
        if (g.path.length < 4) continue; // never match a drive root
        const dir = norm(g.path.endsWith(sep) || g.path.endsWith('/') ? g.path : g.path + (g.path.includes('\\') ? '\\' : '/'));
        if (running.some(p => p.startsWith(dir))) seen.set(g.id, { platform: g.platform, title: g.title });
      }
      for (const [id, info] of seen) {
        const s = this.sessions.get(id);
        if (!s) {
          const r = this.db.prepare("INSERT INTO playtime_records(game_id, platform, started_at, seconds, source) VALUES (?,?,?,0,'local-tracked')")
            .run(id, info.platform, new Date(nowMs).toISOString());
          this.sessions.set(id, { rowId: Number(r.lastInsertRowid), startedMs: nowMs, lastSeenMs: nowMs, title: info.title });
        } else {
          s.lastSeenMs = nowMs;
          this.db.prepare('UPDATE playtime_records SET seconds = ? WHERE id = ?').run(Math.max(0, Math.round((nowMs - s.startedMs) / 1000)), s.rowId);
        }
      }
      for (const [id, s] of this.sessions) {
        if (seen.has(id)) continue;
        // The game was last seen at the previous check; count up to then, not up to now.
        this.db.prepare('UPDATE playtime_records SET seconds = ? WHERE id = ?').run(Math.max(0, Math.round((s.lastSeenMs - s.startedMs) / 1000)), s.rowId);
        this.sessions.delete(id);
      }
    } catch (e) {
      this.lastError = (e as Error).message;
    } finally { this.busy = false; }
  }
}
