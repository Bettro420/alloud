import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { MAX_FILE_BYTES, UPDATE_PATH_RE, sha256, verifyManifest, type Manifest } from './release.ts';

export interface HttpResponse { ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }
export type HttpGet = (url: string) => Promise<HttpResponse>;

export const defaultGet: HttpGet = async url => {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 30_000);
  try { return await fetch(url, { signal: ctl.signal, redirect: 'follow' }); } finally { clearTimeout(t); }
};

/** HTTPS only (plain http is allowed for localhost, for development and tests). */
export function validateUpdateUrl(input: string): string {
  let u: URL;
  try { u = new URL(input.trim()); } catch { throw new Error('That is not a valid URL.'); }
  const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('The update address must start with https://');
  if (u.username || u.password) throw new Error('The update address must not contain a user name or password.');
  u.hash = ''; u.search = '';
  return u.toString().replace(/\/+$/, '');
}

const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
export function isNewer(candidate: string, current: string): boolean {
  const a = candidate.split('.').map(Number), b = current.split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0); }
  return false;
}

async function getBytes(get: HttpGet, url: string, max: number): Promise<Buffer> {
  const res = await get(url);
  if (!res.ok) throw new Error(`Server answered ${res.status} for ${url.split('/').slice(-2).join('/')}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > max) throw new Error('A downloaded file is larger than allowed.');
  return buf;
}

/** Download, validate and signature-check the manifest. Throws a user-readable Error on any problem. */
export async function fetchManifest(base: string, get: HttpGet, publicPem: string): Promise<Manifest> {
  const raw = (await getBytes(get, `${base}/manifest.json`, 2_000_000)).toString('utf8');
  let m: any;
  try { m = JSON.parse(raw); } catch { throw new Error('The update server did not return a valid manifest.'); }
  if (!m || typeof m.version !== 'string' || !VERSION_RE.test(m.version) || typeof m.notes !== 'string' || typeof m.signature !== 'string' || !Array.isArray(m.files))
    throw new Error('The update manifest has an unexpected format.');
  if (m.files.length === 0 || m.files.length > 2000) throw new Error('The update manifest lists an unreasonable number of files.');
  for (const f of m.files) {
    if (typeof f?.path !== 'string' || !UPDATE_PATH_RE.test(f.path) || f.path.includes('..')) throw new Error(`The update contains a file that is not allowed: ${String(f?.path).slice(0, 80)}`);
    if (typeof f.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(f.sha256) || !Number.isInteger(f.size) || f.size < 0 || f.size > MAX_FILE_BYTES) throw new Error('The update manifest has an invalid file entry.');
  }
  if (!verifyManifest(m as Manifest, publicPem)) throw new Error('The update is NOT signed by Alload\'s release key. It was not installed.');
  return m as Manifest;
}

export interface CheckResult { available: boolean; version: string; notes: string; manifest: Manifest }
export async function checkForUpdate(base: string, get: HttpGet, currentVersion: string, publicPem: string): Promise<CheckResult> {
  const manifest = await fetchManifest(base, get, publicPem);
  return { available: isNewer(manifest.version, currentVersion), version: manifest.version, notes: manifest.notes, manifest };
}

/**
 * Install a verified manifest into `root`. All-or-nothing: every changed file is downloaded and hash-checked into a
 * staging folder first; only then are files swapped in (old versions are kept in dataDir/update-backup and restored
 * if the swap fails half-way). Returns the number of files replaced.
 */
export async function applyUpdate(manifest: Manifest, base: string, get: HttpGet, root: string, dataDir: string, fromVersion: string): Promise<number> {
  const rootAbs = resolve(root);
  const stage = join(dataDir, 'update-staging', manifest.version);
  const backup = join(dataDir, 'update-backup', fromVersion);
  rmSync(stage, { recursive: true, force: true }); rmSync(backup, { recursive: true, force: true });
  const changed: string[] = [];

  for (const f of manifest.files) {
    const target = resolve(rootAbs, f.path);
    if (!target.startsWith(rootAbs + sep)) throw new Error('Refusing to write outside the application folder.');
    if (existsSync(target) && sha256(readFileSync(target)) === f.sha256) continue; // already current
    const data = await getBytes(get, `${base}/files/${f.path.split('/').map(encodeURIComponent).join('/')}`, MAX_FILE_BYTES);
    if (data.length !== f.size || sha256(data) !== f.sha256) throw new Error(`Downloaded file failed verification: ${f.path}. Nothing was changed.`);
    const staged = join(stage, f.path);
    mkdirSync(dirname(staged), { recursive: true }); writeFileSync(staged, data);
    changed.push(f.path);
  }

  const swapped: string[] = [];
  try {
    for (const rel of changed) {
      const target = join(rootAbs, rel);
      if (existsSync(target)) { const b = join(backup, rel); mkdirSync(dirname(b), { recursive: true }); copyFileSync(target, b); }
      mkdirSync(dirname(target), { recursive: true });
      const tmp = target + '.alload-new';
      copyFileSync(join(stage, rel), tmp);
      renameSync(tmp, target);
      swapped.push(rel);
    }
  } catch (e) {
    for (const rel of swapped) { // roll back
      const b = join(backup, rel), target = join(rootAbs, rel);
      try { if (existsSync(b)) copyFileSync(b, target); else rmSync(target, { force: true }); } catch { /* best effort */ }
    }
    throw new Error(`Installing the update failed and was rolled back: ${(e as Error).message}`);
  } finally { rmSync(stage, { recursive: true, force: true }); }
  return changed.length;
}
