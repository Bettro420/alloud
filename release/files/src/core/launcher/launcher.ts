import { spawn } from 'node:child_process';
import { statSync, accessSync, constants } from 'node:fs';
import { dirname, isAbsolute, extname } from 'node:path';
import type { LaunchPlan } from '../integrations/adapter.ts';
import type { LaunchResult } from '../types.ts';

/** Only these URI schemes may ever be handed to the OS. Everything else is rejected. */
const ALLOWED_URI = /^(steam|com\.epicgames\.launcher):\/\/[A-Za-z0-9_\-./?=&%]{1,300}$/;

export interface Runner {
  /** Spawn without a shell. Resolves once the process has started or failed to start. */
  run(file: string, args: string[], opts: { cwd?: string; track?: boolean }): Promise<{ ok: boolean; error?: string; exited?: Promise<number> }>;
}

export const nodeRunner: Runner = {
  run(file, args, opts) {
    return new Promise(resolve => {
      let settled = false;
      const child = spawn(file, args, {
        cwd: opts.cwd, shell: false, windowsHide: false,
        detached: !opts.track, stdio: 'ignore',
      });
      let exitResolve: (secs: number) => void = () => {};
      const exited = new Promise<number>(r => { exitResolve = r; });
      const startedAt = Date.now();
      child.once('error', err => { if (!settled) { settled = true; resolve({ ok: false, error: err.message }); } });
      child.once('spawn', () => {
        if (settled) return; settled = true;
        if (!opts.track) child.unref();
        child.once('exit', () => exitResolve((Date.now() - startedAt) / 1000));
        resolve({ ok: true, exited: opts.track ? exited : undefined });
      });
    });
  },
};

export function validateExecutable(path: string, platform: NodeJS.Platform = process.platform): string | null {
  if (typeof path !== 'string' || !path.trim()) return 'No executable path given.';
  if (path.includes('\0')) return 'Invalid path.';
  if (!isAbsolute(path)) return 'Executable path must be absolute.';
  let st;
  try { st = statSync(path); } catch { return 'Executable does not exist at that path.'; }
  if (!st.isFile()) return 'Path is not a file.';
  if (platform === 'win32') {
    if (!['.exe', '.com'].includes(extname(path).toLowerCase())) return 'Only .exe files can be launched.';
  } else {
    try { accessSync(path, constants.X_OK); } catch { return 'File is not executable.'; }
  }
  return null;
}

export function validateDirectory(path: string): string | null {
  if (!path || path.includes('\0') || !isAbsolute(path)) return 'Directory path must be absolute.';
  try { if (!statSync(path).isDirectory()) return 'Path is not a directory.'; } catch { return 'Directory does not exist.'; }
  return null;
}

export function uriOpenerCommand(uri: string, platform: NodeJS.Platform = process.platform): { file: string; args: string[] } {
  if (platform === 'win32') return { file: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', uri] };
  if (platform === 'darwin') return { file: 'open', args: [uri] };
  return { file: 'xdg-open', args: [uri] };
}

export async function openUri(uri: string, runner: Runner = nodeRunner, platform: NodeJS.Platform = process.platform): Promise<LaunchResult> {
  if (!ALLOWED_URI.test(uri)) return { ok: false, method: 'none', message: 'Blocked: URI scheme or format is not allowed.' };
  const { file, args } = uriOpenerCommand(uri, platform);
  const r = await runner.run(file, args, {});
  return r.ok
    ? { ok: true, method: 'uri', message: 'Request handed to the official launcher. Alload cannot confirm the game actually started.' }
    : { ok: false, method: 'uri', message: `Could not hand the request to the OS: ${r.error}` };
}

export async function launchExecutable(
  path: string, runner: Runner = nodeRunner, onExit?: (seconds: number) => void, platform: NodeJS.Platform = process.platform,
): Promise<LaunchResult> {
  const bad = validateExecutable(path, platform);
  if (bad) return { ok: false, method: 'executable', message: bad };
  const r = await runner.run(path, [], { cwd: dirname(path), track: !!onExit });
  if (!r.ok) return { ok: false, method: 'executable', message: `Failed to start: ${r.error}` };
  r.exited?.then(s => onExit?.(s));
  return { ok: true, method: 'executable', message: 'Process started.' };
}

/** Execute a plan from an adapter. Launcher-only falls back to opening the launcher exe when known. */
export async function executePlan(
  plan: LaunchPlan, launcherPath: string | null, runner: Runner = nodeRunner, platform: NodeJS.Platform = process.platform,
): Promise<LaunchResult> {
  switch (plan.kind) {
    case 'uri': return openUri(plan.uri, runner, platform);
    case 'executable': return launchExecutable(plan.path, runner, undefined, platform);
    case 'launcher-only':
      if (launcherPath) {
        const r = await launchExecutable(launcherPath, runner, undefined, platform);
        return r.ok
          ? { ok: true, method: 'launcher-only', message: `Opened the launcher only. ${plan.reason}` }
          : { ...r, method: 'launcher-only' };
      }
      return { ok: false, method: 'none', message: `Launcher not found. ${plan.reason}` };
    case 'unsupported': return { ok: false, method: 'none', message: plan.reason };
  }
}
