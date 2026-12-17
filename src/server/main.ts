// Launcher ("supervisor"): starts the server process, opens the Alload window, restarts the server when it asks to
// (exit code 42, used after updates), and quits everything when the window is closed.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appWindowArgs, defaultOpenCommand, findBrowser } from './window.ts';

const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(n);
const dataDir = process.env['ALLOAD_DATA_DIR'] ? resolve(process.env['ALLOAD_DATA_DIR'])
  : process.platform === 'win32' ? join(process.env['APPDATA'] ?? join(homedir(), 'AppData', 'Roaming'), 'Alload')
  : process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support', 'Alload')
  : join(process.env['XDG_DATA_HOME'] ?? join(homedir(), '.local', 'share'), 'alload');
const serveFile = fileURLToPath(new URL('./serve.ts', import.meta.url));
const noWindow = process.env['ALLOAD_NO_OPEN'] === '1' || flag('--no-open');
const wantedPort = process.env['ALLOAD_PORT'] !== undefined ? Number(process.env['ALLOAD_PORT']) : 47800;

async function health(port: number): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(800) });
    return r.ok && ((await r.json()) as { app?: string }).app === 'alload';
  } catch { return false; }
}

let server: ChildProcess | null = null;
let quitting = false;
function quit(code = 0) { quitting = true; try { server?.kill(); } catch { /* already gone */ } process.exit(code); }

function openWindow(url: string): ChildProcess | null {
  const browser = flag('--browser') ? null : findBrowser();
  if (browser) {
    const profile = join(dataDir, 'window-profile'); mkdirSync(profile, { recursive: true });
    const extra = (process.env['ALLOAD_BROWSER_ARGS'] ?? '').split(/\s+/).filter(Boolean); // e.g. for diagnostics or CI
    const child = spawn(browser, [...appWindowArgs(url, profile), ...extra], { stdio: 'ignore' });
    child.on('error', e => console.log(`Could not open the app window (${e.message}). Open ${url} yourself.`));
    return child;
  }
  const { file, args } = defaultOpenCommand(url);
  const child = spawn(file, args, { stdio: 'ignore', detached: true });
  child.on('error', () => console.log(`Could not open a browser automatically. Open ${url} yourself.`));
  child.unref();
  return null; // a normal browser tab: we cannot tell when it is closed
}

function startServer(): Promise<number> {
  return new Promise((resolveReady, reject) => {
    const passthrough = argv.filter(a => a === '--demo');
    const child = spawn(process.execPath, [...process.execArgv, serveFile, ...passthrough], {
      stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, ALLOAD_SUPERVISED: '1' },
    });
    server = child;
    let ready = false, buf = '';
    child.stdout!.on('data', (d: Buffer) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        const m = /^ALLOAD_READY (\d+)$/.exec(line);
        if (m && !ready) { ready = true; resolveReady(Number(m[1])); } else if (line) console.log(line);
      }
    });
    child.on('exit', code => {
      if (quitting) return;
      if (code === 42) { console.log('Restarting Alload…'); startServer().catch(() => quit(1)); return; }
      if (!ready) reject(new Error(`The server stopped during start-up (exit code ${code}).`));
      else { console.log(`The server stopped unexpectedly (exit code ${code}).`); quit(code ?? 1); }
    });
  });
}

// Already running? Then just bring up another window for it instead of starting a second copy.
if (process.env['ALLOAD_PORT'] === undefined && await health(wantedPort)) {
  console.log('Alload is already running. Opening its window.');
  if (!noWindow) { const w = openWindow(`http://127.0.0.1:${wantedPort}/`); w?.on('exit', () => process.exit(0)); if (!w) process.exit(0); } else process.exit(0);
} else {
  let port: number;
  try { port = await startServer(); } catch (e) { console.error((e as Error).message); process.exit(1); }
  const url = `http://127.0.0.1:${port!}/`;
  console.log(`\n  Alload is running at ${url}\n`);
  if (!noWindow) {
    const started = Date.now();
    const win = openWindow(url);
    win?.on('exit', () => {
      // A very quick exit means the browser handed the window to an already-running process: keep serving.
      if (Date.now() - started < 3000) console.log('The window was handed to another browser process; Alload keeps running. Close this console to quit.');
      else { console.log('Window closed. Quitting.'); quit(0); }
    });
  }
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => quit(0));
}
