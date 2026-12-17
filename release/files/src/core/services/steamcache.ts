import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Width/height of a JPEG from its header, or null. Reads at most 64 KB. */
export function jpegSize(file: string): { w: number; h: number } | null {
  let fd = -1;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(65536); const n = readSync(fd, buf, 0, buf.length, 0);
    if (n < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
    let i = 2;
    while (i + 9 < n) {
      if (buf[i] !== 0xff) { i++; continue; }
      const m = buf[i + 1]!;
      if (m === 0xff) { i++; continue; }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
      i += 2 + buf.readUInt16BE(i + 2);
    }
    return null;
  } catch { return null; } finally { if (fd >= 0) try { closeSync(fd); } catch { /* ignore */ } }
}

export type SteamArtKind = 'cover' | 'hero' | 'header';
const cache = new Map<string, string | null>();

/**
 * Finds artwork that the Steam client itself already downloaded (appcache/librarycache/<appid>/…). Read-only, no network.
 * The layout is undocumented and differs per game (named files, hash-named files, hash sub-folders), so files are
 * classified by name when named and otherwise by the JPEG's real proportions.
 */
export function findSteamArt(root: string, appId: string, kind: SteamArtKind): string | null {
  if (!/^\d{1,10}$/.test(appId)) return null;
  const key = `${root}|${appId}|${kind}`;
  if (cache.has(key) && cache.get(key) !== null) return cache.get(key)!;
  const dir = join(root, 'appcache', 'librarycache', appId);
  let result: string | null = null;
  try {
    if (existsSync(dir)) {
      const files: string[] = [];
      for (const e of readdirSync(dir)) {
        const p = join(dir, e);
        let st; try { st = statSync(p); } catch { continue; }
        if (st.isDirectory()) { try { for (const f of readdirSync(p)) files.push(join(p, f)); } catch { /* skip */ } } else files.push(p);
      }
      const name = (f: string) => f.split(/[\\/]/).pop()!.toLowerCase();
      const jpgs = files.filter(f => name(f).endsWith('.jpg') && !name(f).includes('blur'));
      const named = (n: string) => jpgs.find(f => name(f) === n) ?? null;
      const byShape = (test: (w: number, h: number) => boolean) => jpgs.find(f => { const s = jpegSize(f); return !!s && test(s.w, s.h); }) ?? null;
      if (kind === 'cover') result = named('library_600x900.jpg') ?? byShape((w, h) => h / w > 1.3 && h / w < 1.7) ?? byShape((w, h) => w >= 400 && Math.abs(w - h) / w < 0.1); // last resort: a large square image
      else if (kind === 'hero') result = named('library_hero.jpg') ?? byShape((w, h) => w / h > 2.5 && w >= 1200);
      else result = named('library_header.jpg') ?? named('header.jpg') ?? byShape((w, h) => w / h > 1.8 && w / h < 2.6 && w <= 1000);
    }
  } catch { result = null; }
  cache.set(key, result);
  return result;
}

export function readArt(file: string): Buffer | null { try { return readFileSync(file); } catch { return null; } }
