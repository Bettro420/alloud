import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { readVersion } from './appinfo.ts';

/** The only files an update may touch. Anything else in a manifest is rejected. */
export const UPDATE_PATH_RE = /^(package\.json|src\/(core|server)\/[A-Za-z0-9_./-]+\.ts|dist\/ui\/[A-Za-z0-9_.-]+)$/;
export const MAX_FILE_BYTES = 20 * 1024 * 1024;

export interface ManifestFile { path: string; sha256: string; size: number }
export interface Manifest { version: string; notes: string; files: ManifestFile[]; signature: string }

export const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

/** Exact bytes that are signed. Rebuilt field by field so the result never depends on JSON key order in the file. */
export function canonical(m: Pick<Manifest, 'version' | 'notes' | 'files'>): string {
  return JSON.stringify({ version: m.version, notes: m.notes, files: m.files.map(f => ({ path: f.path, sha256: f.sha256, size: f.size })) });
}
export const signManifest = (m: Pick<Manifest, 'version' | 'notes' | 'files'>, privatePem: string): string =>
  sign(null, Buffer.from(canonical(m)), createPrivateKey(privatePem)).toString('base64');
export function verifyManifest(m: Manifest, publicPem: string): boolean {
  try { return verify(null, Buffer.from(canonical(m)), createPublicKey(publicPem), Buffer.from(m.signature, 'base64')); } catch { return false; }
}

function walk(dir: string): string[] {
  let out: string[] = [];
  let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) { const p = join(dir, e.name); out = e.isDirectory() ? out.concat(walk(p)) : out.concat(p); }
  return out;
}

export function collectReleaseFiles(root: string): string[] {
  const all = ['package.json', ...walk(join(root, 'src/core')).concat(walk(join(root, 'src/server')), walk(join(root, 'dist/ui'))).map(f => relative(root, f).replaceAll('\\', '/'))];
  // Source maps are build leftovers (and ignored by git), so they never go into a release.
  return all.filter(p => UPDATE_PATH_RE.test(p) && !p.endsWith('.map')).sort();
}

/** Writes <out>/manifest.json and <out>/files/<path> for every update file. Host the out folder over HTTPS. */
export function buildRelease(root: string, outDir: string, privatePem: string, notes = ''): Manifest {
  rmSync(outDir, { recursive: true, force: true });
  const files: ManifestFile[] = [];
  for (const rel of collectReleaseFiles(root)) {
    const data = readFileSync(join(root, rel));
    files.push({ path: rel, sha256: sha256(data), size: data.length });
    const dest = join(outDir, 'files', rel);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(root, rel), dest);
  }
  const version = readVersion(root);
  const base = { version, notes, files };
  const manifest: Manifest = { ...base, signature: signManifest(base, privatePem) };
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return manifest;
}
