import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { DB } from '../database/db.ts';

export type DownloadStatus = 'queued' | 'downloading' | 'paused' | 'completed' | 'failed' | 'canceled';
export interface Download {
  id: number; url: string; fileName: string; dir: string; path: string; status: DownloadStatus;
  totalBytes: number | null; receivedBytes: number; resumable: boolean; error: string | null;
  createdAt: string; finishedAt: string | null; speedBps: number | null;
}
/** Minimal fetch needed here (global fetch fits). */
export type StreamFetch = (url: string, init: { headers?: Record<string, string>; signal?: AbortSignal; redirect?: 'follow' }) => Promise<{
  ok: boolean; status: number; url: string; headers: { get(name: string): string | null }; body: ReadableStream<Uint8Array> | null;
}>;

const WIN_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;
/** A file name that is safe on Windows, macOS and Linux, or null. Never contains a folder part. */
export function safeFileName(raw: string): string | null {
  let n = raw.normalize('NFC').replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_').replace(/^[\s.]+|[\s.]+$/g, '').trim();
  if (!n || n === '_' || /^_+$/.test(n)) return null;
  if (WIN_RESERVED.test(n)) n = `_${n}`;
  if (n.length > 180) { const ext = extname(n).slice(0, 20); n = n.slice(0, 180 - ext.length) + ext; }
  return n;
}
/** File name from Content-Disposition (RFC 6266, incl. filename*=UTF-8''…), else the URL path. */
export function fileNameFor(url: string, disposition: string | null): string {
  if (disposition) {
    const star = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(disposition);
    if (star) { try { const n = safeFileName(decodeURIComponent(star[2]!.trim().replace(/^"|"$/g, ''))); if (n) return n; } catch { /* fall through */ } }
    const plain = /filename\s*=\s*("([^"]*)"|[^;]+)/i.exec(disposition);
    if (plain) { const n = safeFileName(basename((plain[2] ?? plain[1] ?? '').trim())); if (n) return n; }
  }
  try { const last = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? ''); const n = safeFileName(last); if (n) return n; } catch { /* ignore */ }
  return 'download';
}
export function validateDownloadUrl(input: string): string {
  let u: URL;
  try { u = new URL(input.trim()); } catch { throw new Error('That is not a valid link.'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Only http:// and https:// links can be downloaded.');
  if (u.username || u.password) throw new Error('Links with a user name or password are not accepted.');
  return u.toString();
}

export function defaultDownloadDir(): string { return join(homedir(), 'Downloads', 'Alload'); }

interface Active { ctrl: AbortController; reason: 'pause' | 'cancel' | null; samples: { t: number; b: number }[] }

/**
 * A plain HTTP(S) download manager: a queue with a concurrency limit, pause/resume (HTTP Range when the server supports
 * it, otherwise a clean restart), cancel, and safe file names. Data goes to "<name>.part" and is renamed only when
 * complete, so a half file never looks finished. Existing files are never overwritten: a free name is chosen.
 */
export class DownloadManager {
  private db: DB; private fetch: StreamFetch; private dirFn: () => string;
  private active = new Map<number, Active>();
  maxParallel = 3;
  constructor(db: DB, dir: () => string = defaultDownloadDir, fetchFn: StreamFetch = fetch as unknown as StreamFetch) {
    this.db = db; this.dirFn = dir; this.fetch = fetchFn;
    // Anything that was running when Alload stopped is paused, not lost.
    this.db.prepare("UPDATE downloads SET status = 'paused' WHERE status = 'downloading'").run();
  }

  private row(r: any): Download {
    const a = this.active.get(r.id);
    let speed: number | null = null;
    if (a && a.samples.length > 1) { const f = a.samples[0]!, l = a.samples[a.samples.length - 1]!; speed = l.t > f.t ? Math.round((l.b - f.b) / ((l.t - f.t) / 1000)) : null; }
    return { id: r.id, url: r.url, fileName: r.file_name, dir: r.dir, path: join(r.dir, r.file_name), status: r.status, totalBytes: r.total_bytes,
      receivedBytes: r.received_bytes, resumable: !!r.resumable, error: r.error, createdAt: r.created_at, finishedAt: r.finished_at, speedBps: speed };
  }
  list(): Download[] { return (this.db.prepare('SELECT * FROM downloads ORDER BY id DESC').all() as any[]).map(r => this.row(r)); }
  get(id: number): Download | null { const r = this.db.prepare('SELECT * FROM downloads WHERE id = ?').get(id); return r ? this.row(r) : null; }

  add(url: string, fileName?: string): number {
    const clean = validateDownloadUrl(url);
    const dir = this.dirFn();
    const name = (fileName && safeFileName(fileName)) || fileNameFor(clean, null);
    const id = Number(this.db.prepare("INSERT INTO downloads(url, file_name, dir, status, created_at) VALUES (?,?,?,'queued',?)").run(clean, name, dir, new Date().toISOString()).lastInsertRowid);
    this.pump();
    return id;
  }
  pause(id: number): void {
    const a = this.active.get(id);
    if (a) { a.reason = 'pause'; a.ctrl.abort(); return; }
    this.db.prepare("UPDATE downloads SET status = 'paused' WHERE id = ? AND status = 'queued'").run(id);
  }
  resume(id: number): void {
    this.db.prepare("UPDATE downloads SET status = 'queued', error = NULL WHERE id = ? AND status IN ('paused','failed')").run(id);
    this.pump();
  }
  cancel(id: number): void {
    const a = this.active.get(id);
    if (a) { a.reason = 'cancel'; a.ctrl.abort(); return; }
    const d = this.get(id);
    if (d && d.status !== 'completed') { rmSync(d.path + '.part', { force: true }); this.db.prepare("UPDATE downloads SET status = 'canceled', received_bytes = 0 WHERE id = ?").run(id); }
  }
  /** Removes the entry. The downloaded file is deleted only when deleteFile is true (the API requires confirmation). */
  remove(id: number, deleteFile: boolean): void {
    const d = this.get(id); if (!d) return;
    if (this.active.has(id)) this.cancel(id);
    rmSync(d.path + '.part', { force: true });
    if (deleteFile && d.status === 'completed') rmSync(d.path, { force: true });
    this.db.prepare('DELETE FROM downloads WHERE id = ?').run(id);
  }
  clearFinished(): number { return Number(this.db.prepare("DELETE FROM downloads WHERE status IN ('completed','canceled')").run().changes); }

  private pump(): void {
    while (this.active.size < this.maxParallel) {
      const next = this.db.prepare("SELECT id FROM downloads WHERE status = 'queued' ORDER BY id LIMIT 1").get() as { id: number } | undefined;
      if (!next) return;
      this.db.prepare("UPDATE downloads SET status = 'downloading' WHERE id = ?").run(next.id);
      const a: Active = { ctrl: new AbortController(), reason: null, samples: [] };
      this.active.set(next.id, a);
      void this.run(next.id, a).finally(() => { this.active.delete(next.id); this.pump(); });
    }
  }

  /** Resolves when nothing is downloading (for tests and shutdown). */
  async idle(): Promise<void> { while (this.active.size) await new Promise(r => setTimeout(r, 20)); }

  private freeName(dir: string, name: string, id: number): string {
    const taken = (n: string) => existsSync(join(dir, n)) || !!this.db.prepare("SELECT 1 FROM downloads WHERE dir = ? AND file_name = ? AND id != ? AND status NOT IN ('canceled','failed')").get(dir, n, id);
    if (!taken(name)) return name;
    const ext = extname(name), stem = name.slice(0, name.length - ext.length);
    for (let i = 1; i < 1000; i++) { const n = `${stem} (${i})${ext}`; if (!taken(n)) return n; }
    return `${stem} ${Date.now()}${ext}`;
  }

  private async run(id: number, a: Active): Promise<void> {
    const d = this.get(id)!;
    try {
      mkdirSync(d.dir, { recursive: true });
      const part = d.path + '.part';
      const have = existsSync(part) ? statSync(part).size : 0;
      const headers: Record<string, string> = {};
      if (have > 0 && d.resumable) headers['Range'] = `bytes=${have}-`;
      const r = await this.fetch(d.url, { headers, signal: a.ctrl.signal, redirect: 'follow' });
      if (!/^https?:/.test(r.url || d.url)) throw new Error('The link redirected to something that is not a web address.');
      if (!r.ok || !r.body) throw new Error(`The server answered ${r.status}.`);
      const partial = r.status === 206 && have > 0;
      const len = Number(r.headers.get('content-length'));
      const total = Number.isFinite(len) && len > 0 ? (partial ? have + len : len) : null;
      const resumable = (r.headers.get('accept-ranges') ?? '').toLowerCase() === 'bytes' || r.status === 206;
      // First response decides the final name (server's Content-Disposition), unless the user chose one.
      let fileName = d.fileName;
      if (have === 0) {
        const suggested = fileNameFor(r.url || d.url, r.headers.get('content-disposition'));
        if (d.fileName === fileNameFor(d.url, null) && suggested !== 'download') fileName = suggested;
        fileName = this.freeName(d.dir, fileName, id);
      }
      this.db.prepare('UPDATE downloads SET total_bytes = ?, resumable = ?, file_name = ? WHERE id = ?').run(total, resumable ? 1 : 0, fileName, id);
      const partPath = join(d.dir, fileName) + '.part';
      if (partPath !== part && have === 0) rmSync(part, { force: true });
      let received = partial ? have : 0;
      const out = createWriteStream(partPath, { flags: partial ? 'a' : 'w' });
      let lastSave = 0;
      const body = Readable.fromWeb(r.body as any);
      body.on('data', (chunk: Buffer) => {
        received += chunk.length;
        const t = Date.now();
        a.samples.push({ t, b: received }); while (a.samples.length > 2 && t - a.samples[0]!.t > 3000) a.samples.shift();
        if (t - lastSave > 700) { lastSave = t; this.db.prepare('UPDATE downloads SET received_bytes = ? WHERE id = ?').run(received, id); }
      });
      await pipeline(body, out);
      if (total !== null && received !== total) throw new Error('The download ended early.');
      const finalName = this.freeName(d.dir, fileName, id);
      renameSync(partPath, join(d.dir, finalName));
      this.db.prepare("UPDATE downloads SET status = 'completed', received_bytes = ?, total_bytes = COALESCE(total_bytes, ?), file_name = ?, finished_at = ?, error = NULL WHERE id = ?")
        .run(received, received, finalName, new Date().toISOString(), id);
    } catch (e) {
      const cur = this.get(id)!;
      const partPath = cur.path + '.part';
      const size = existsSync(partPath) ? statSync(partPath).size : 0;
      if (a.reason === 'cancel') {
        rmSync(partPath, { force: true });
        this.db.prepare("UPDATE downloads SET status = 'canceled', received_bytes = 0 WHERE id = ?").run(id);
      } else if (a.reason === 'pause') {
        // Without Range support a paused download restarts from zero, so keep nothing misleading.
        if (!cur.resumable) rmSync(partPath, { force: true });
        this.db.prepare("UPDATE downloads SET status = 'paused', received_bytes = ? WHERE id = ?").run(cur.resumable ? size : 0, id);
      } else {
        this.db.prepare("UPDATE downloads SET status = 'failed', error = ?, received_bytes = ? WHERE id = ?").run(String((e as Error).message).slice(0, 300), size, id);
      }
    }
  }
}
