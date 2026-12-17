import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appWindowArgs, candidateBrowsers, defaultOpenCommand, findBrowser } from '../src/server/window.ts';

test('browser discovery picks Edge first on Windows, then Chrome, and returns null when none exist', () => {
  const env = { 'ProgramFiles(x86)': 'C:\\PF86', ProgramFiles: 'C:\\PF', LOCALAPPDATA: 'C:\\L' };
  const edge = candidateBrowsers('win32', env)[0]!;
  assert.match(edge, /msedge\.exe$/);
  assert.equal(findBrowser('win32', env, p => /Chrome/.test(p) && p.includes('PF86')), 'C:\\PF86\\Google\\Chrome\\Application\\chrome.exe');
  assert.equal(findBrowser('win32', env, () => false), null);
  assert.equal(findBrowser('linux', { PATH: '/a:/b' }, p => p === '/b/chromium'), '/b/chromium');
});

test('app window uses a private profile and the app URL; fallback opener has no shell', () => {
  const a = appWindowArgs('http://127.0.0.1:47800/', '/tmp/p');
  assert.ok(a.includes('--app=http://127.0.0.1:47800/') && a.includes('--user-data-dir=/tmp/p'));
  assert.deepEqual(defaultOpenCommand('http://x/', 'win32'), { file: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', 'http://x/'] });
});

const main = fileURLToPath(new URL('../src/server/main.ts', import.meta.url));
const hasUi = existsSync(fileURLToPath(new URL('../dist/ui/index.html', import.meta.url)));

async function until<T>(fn: () => Promise<T | null>, ms = 15000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() > end) throw new Error('timeout'); await new Promise(r => setTimeout(r, 150)); }
}

test('launcher starts the server, and /api/restart brings up a fresh server on the same port', { skip: !hasUi }, async () => {
  const port = 47900 + Math.floor(Math.random() * 90);
  const sup = spawn(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', main], {
    stdio: 'ignore', env: { ...process.env, ALLOAD_NO_OPEN: '1', ALLOAD_PORT: String(port), ALLOAD_DATA_DIR: mkdtempSync(join(tmpdir(), 'sup-')) },
  });
  try {
    const base = `http://127.0.0.1:${port}`;
    const first = await until(async () => { const r = await fetch(base + '/health'); return r.ok ? (await r.json() as any) : null; });
    assert.equal(first.app, 'alload');
    const html1 = await (await fetch(base + '/')).text();
    const token1 = /alload-token" content="([0-9a-f]+)"/.exec(html1)![1]!;
    assert.match(html1, /alload-ui-id" content="[0-9a-f]{16}"/);
    const r = await fetch(base + '/api/restart', { method: 'POST', headers: { 'x-alload-token': token1, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 200);
    const second = await until(async () => { const h = await (await fetch(base + '/health')).json() as any; return h.startedAt !== first.startedAt ? h : null; });
    assert.notEqual(second.startedAt, first.startedAt);
    const token2 = /alload-token" content="([0-9a-f]+)"/.exec(await (await fetch(base + '/')).text())![1]!;
    assert.notEqual(token2, token1); // a genuinely new process
  } finally { sup.kill('SIGTERM'); }
  await new Promise(r => sup.once('exit', r));
});

test('without the launcher the server refuses to restart itself', { skip: !hasUi }, async () => {
  const { openDatabase } = await import('../src/core/database/db.ts');
  const { AppService } = await import('../src/core/services/app.ts');
  const { createAppServer } = await import('../src/server/server.ts');
  const app = new AppService(openDatabase(':memory:'));
  const srv = createAppServer({ app, uiDir: fileURLToPath(new URL('../dist/ui', import.meta.url)), dataDir: tmpdir() });
  const port = await srv.start();
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/restart`, { method: 'POST', headers: { 'x-alload-token': srv.token } });
    assert.equal(r.status, 409);
  } finally { srv.server.close(); }
});
