import { existsSync, statfsSync, statSync } from 'node:fs';

export interface Drive { id: string; path: string; freeBytes: number; totalBytes: number }

/** Drives/volumes games can go to. Windows: every drive letter that exists. Elsewhere: the root and common mount points. */
export function listDrives(platform: NodeJS.Platform = process.platform, probe: (p: string) => { free: number; total: number; dev?: number } | null = defaultProbe): Drive[] {
  const candidates = platform === 'win32'
    ? 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(l => ({ id: `${l}:`, path: `${l}:\\` }))
    : ['/', '/mnt', '/media', '/Volumes'].map(p => ({ id: p, path: p }));
  const out: Drive[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    const s = probe(c.path);
    if (!s || s.total <= 0) continue;
    // Folders on the same volume (e.g. /mnt on the root disk) are one drive, not several.
    const key = s.dev !== undefined ? `dev:${s.dev}` : c.id;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...c, freeBytes: s.free, totalBytes: s.total });
  }
  return out;
}
function defaultProbe(p: string) {
  try { if (!existsSync(p)) return null; const f = statfsSync(p); return { free: f.bavail * f.bsize, total: f.blocks * f.bsize, dev: statSync(p).dev }; } catch { return null; }
}
/** "D:" for a Windows path on drive D, else the longest matching mount from the list. */
export function driveOf(path: string, drives: Drive[]): string | null {
  const m = /^([A-Za-z]):[\\/]/.exec(path);
  if (m) return `${m[1]!.toUpperCase()}:`;
  return drives.filter(d => path === d.path || path.startsWith(d.path.endsWith('/') ? d.path : d.path + '/')).sort((a, b) => b.path.length - a.path.length)[0]?.id ?? null;
}
