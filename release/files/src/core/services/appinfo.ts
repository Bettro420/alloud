import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Folder that holds package.json, src/ and dist/. */
export const APP_ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));

export function readVersion(root: string = APP_ROOT): string {
  try { return String(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version ?? '0.0.0'); } catch { return '0.0.0'; }
}

function walk(dir: string): string[] {
  let out: string[] = [];
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out = out.concat(walk(p)); else out.push(p);
  }
  return out;
}

/**
 * Content fingerprint of the files that make up the running app.
 *  - 'ui'     : the bundled interface (dist/ui, without source maps)
 *  - 'server' : package.json + src/core + src/server (the code the Node process loads at start)
 * Used to notice that files on disk changed since the page/process was loaded.
 */
export function fingerprint(root: string, kind: 'ui' | 'server'): string {
  const files = kind === 'ui'
    ? walk(join(root, 'dist/ui')).filter(f => !f.endsWith('.map'))
    : [join(root, 'package.json'), ...walk(join(root, 'src/core')), ...walk(join(root, 'src/server'))].filter(f => f.endsWith('.ts') || f.endsWith('.json'));
  const h = createHash('sha256');
  for (const f of files.sort()) {
    h.update(relative(root, f).replaceAll('\\', '/') + '\0');
    try { h.update(readFileSync(f)); } catch { h.update('?'); }
  }
  return h.digest('hex').slice(0, 16);
}

/** Small time-based cache so polling clients don't re-hash the files constantly. */
export class FingerprintCache {
  private cache = new Map<string, { at: number; value: string }>();
  private root: string; private ttlMs: number;
  constructor(root: string, ttlMs = 4000) { this.root = root; this.ttlMs = ttlMs; }
  invalidate(): void { this.cache.clear(); }
  get(kind: 'ui' | 'server', fresh = false): string {
    const c = this.cache.get(kind);
    if (!fresh && c && Date.now() - c.at < this.ttlMs) return c.value;
    const value = fingerprint(this.root, kind);
    this.cache.set(kind, { at: Date.now(), value });
    return value;
  }
}
