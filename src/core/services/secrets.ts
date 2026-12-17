import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Where tokens live. On Windows they are encrypted with DPAPI for the current Windows user. */
export interface SecretStore { get(name: string): Promise<string | null>; set(name: string, value: string): Promise<void>; delete(name: string): Promise<void>; readonly kind: string }

const NAME = /^[a-z0-9_-]{1,40}$/;

function ps(script: string, input: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 20000 },
      (err, out) => (err ? reject(new Error('Windows could not protect the secret.')) : resolve(out.trim())));
    p.stdin?.end(input);
  });
}

export function fileSecretStore(dir: string, platform: NodeJS.Platform = process.platform): SecretStore {
  const dpapi = platform === 'win32';
  const file = (n: string) => { if (!NAME.test(n)) throw new Error('bad secret name'); return join(dir, `${n}.${dpapi ? 'dpapi' : 'secret'}`); };
  const PROTECT = "Add-Type -AssemblyName System.Security; $t=[Console]::In.ReadToEnd(); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($t),$null,'CurrentUser'))";
  const UNPROTECT = "Add-Type -AssemblyName System.Security; $t=[Console]::In.ReadToEnd(); [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($t),$null,'CurrentUser'))";
  return {
    kind: dpapi ? 'Windows DPAPI (current user)' : 'file readable only by you',
    async get(n) {
      const f = file(n); if (!existsSync(f)) return null;
      const raw = readFileSync(f, 'utf8');
      try { return dpapi ? await ps(UNPROTECT, raw) : raw; } catch { return null; }
    },
    async set(n, v) {
      mkdirSync(dir, { recursive: true });
      const f = file(n);
      writeFileSync(f, dpapi ? await ps(PROTECT, v) : v, { mode: 0o600 });
      try { chmodSync(f, 0o600); } catch { /* windows */ }
    },
    async delete(n) { rmSync(file(n), { force: true }); },
  };
}

export function memorySecretStore(): SecretStore {
  const m = new Map<string, string>();
  return { kind: 'memory', async get(n) { return m.get(n) ?? null; }, async set(n, v) { m.set(n, v); }, async delete(n) { m.delete(n); } };
}
