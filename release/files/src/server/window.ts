import { existsSync } from 'node:fs';
import { delimiter, join, win32 } from 'node:path';

/** Chromium-based browsers that support `--app=URL` (a frameless app window without tabs or address bar). */
export function candidateBrowsers(platform: NodeJS.Platform, env: Record<string, string | undefined>): string[] {
  if (platform === 'win32') {
    const join = win32.join; // build Windows paths correctly even when this code runs elsewhere (tests)
    const roots = [env['ProgramFiles(x86)'], env['ProgramFiles'], env['LOCALAPPDATA'], 'C:\\Program Files (x86)', 'C:\\Program Files'].filter((x): x is string => !!x);
    const out: string[] = [];
    for (const r of roots) {
      out.push(join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
      out.push(join(r, 'Google', 'Chrome', 'Application', 'chrome.exe'));
      out.push(join(r, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'));
    }
    return out;
  }
  if (platform === 'darwin') {
    return ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', '/Applications/Chromium.app/Contents/MacOS/Chromium'];
  }
  const names = ['microsoft-edge', 'microsoft-edge-stable', 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'brave-browser'];
  const dirs = (env['PATH'] ?? '').split(delimiter).filter(Boolean);
  return dirs.flatMap(d => names.map(n => join(d, n)));
}

export function findBrowser(platform: NodeJS.Platform = process.platform, env: Record<string, string | undefined> = process.env,
  exists: (p: string) => boolean = existsSync): string | null {
  return candidateBrowsers(platform, env).find(exists) ?? null;
}

/**
 * Arguments for a dedicated app window. A private profile directory keeps it a separate browser process
 * (so we can tell when the window is closed) and keeps it out of the user's normal browser profile.
 */
export function appWindowArgs(url: string, profileDir: string, size = { width: 1360, height: 860 }): string[] {
  return [
    `--app=${url}`, `--user-data-dir=${profileDir}`, `--window-size=${size.width},${size.height}`,
    '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-features=msEdgeStartupBoost,Translate',
  ];
}

/** Command to open a URL in the user's default browser (fallback when no Chromium-based browser is found). */
export function defaultOpenCommand(url: string, platform: NodeJS.Platform = process.platform): { file: string; args: string[] } {
  if (platform === 'win32') return { file: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url] };
  if (platform === 'darwin') return { file: 'open', args: [url] };
  return { file: 'xdg-open', args: [url] };
}
