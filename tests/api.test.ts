import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/core/database/db.ts';
import { AppService } from '../src/core/services/app.ts';
import { createAppServer } from '../src/server/server.ts';
import type { Runner } from '../src/core/launcher/launcher.ts';

const dir = mkdtempSync(join(tmpdir(), 'api-'));
const uiDir = join(dir, 'ui'); mkdirSync(uiDir);
writeFileSync(join(uiDir, 'index.html'), '<meta name="t" content="__ALLOAD_TOKEN__">hello');

const calls: { file: string; args: string[] }[] = [];
const runner: Runner = { async run(file, args) { calls.push({ file, args }); return { ok: true }; } };

// A fake Steam install so detection + jobs run end to end.
const steamRoot = join(dir, 'steam'); mkdirSync(join(steamRoot, 'steamapps'), { recursive: true });
writeFileSync(join(steamRoot, 'steamapps', 'appmanifest_620.acf'),
  '"AppState" { "appid" "620" "name" "Portal 2" "installdir" "Portal 2" "StateFlags" "6" "SizeOnDisk" "5000" }');

const db = openDatabase(':memory:');
const app = new AppService(db, { runner, adapterOptions: { steamRoots: [steamRoot] } });
const srv = createAppServer({ app, uiDir, dataDir: dir });
const port = await srv.start();
const base = `http://127.0.0.1:${port}`;
after(() => { srv.server.close(); });

const call = (path: string, init: RequestInit & { token?: string | null; json?: unknown } = {}) =>
  fetch(base + path, {
    ...init, method: init.method ?? (init.json !== undefined ? 'POST' : 'GET'),
    headers: { ...(init.token === null ? {} : { 'x-alload-token': init.token ?? srv.token }), 'content-type': 'application/json' },
    body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
  });

test('page gets the session token injected; API rejects missing/wrong tokens', async () => {
  const html = await (await fetch(base + '/')).text();
  assert.ok(html.includes(srv.token));
  assert.equal((await call('/api/games', { token: null })).status, 401);
  assert.equal((await call('/api/games', { token: 'nope' })).status, 401);
  assert.equal((await call('/api/games')).status, 200);
});

test('rejects foreign Host and Origin headers (DNS rebinding / CSRF)', async () => {
  const bad = await fetch(base + '/api/games', { headers: { 'x-alload-token': srv.token, origin: 'http://evil.example' } });
  assert.equal(bad.status, 403);
});

test('static serving blocks path traversal', async () => {
  const r = await fetch(base + '/..%2f..%2fetc/passwd');
  assert.notEqual(r.status, 200);
});

test('manual game: validates the executable, then launches it for real', async () => {
  const bad = await call('/api/games', { json: { title: 'Nope', executable: '/missing/game' } });
  assert.equal(bad.status, 400);
  const exe = join(dir, 'g.sh'); writeFileSync(exe, '#!/bin/sh\nexit 0\n'); chmodSync(exe, 0o755);
  const created = await (await call('/api/games', { json: { title: 'My Game', executable: exe } })).json() as { id: number };
  const r = await (await call(`/api/games/${created.id}/launch`, { json: {} })).json() as { ok: boolean; method: string };
  assert.equal(r.ok, true); assert.equal(r.method, 'executable');
});

test('Steam sync -> launch via steam:// -> update request is "requested", never "completed"', async () => {
  const sync = await (await call('/api/platforms/steam/sync', { method: 'POST', json: {} })).json() as any;
  assert.equal(sync.status, 'ok'); assert.equal(sync.found, 1);
  const games = await (await call('/api/games?search=portal')).json() as any[];
  const gid = games[0].id;
  assert.equal(games[0].ownerships[0].updateStatus, 'update-available');

  calls.length = 0;
  const l = await (await call(`/api/games/${gid}/launch`, { json: { platform: 'steam' } })).json() as any;
  assert.equal(l.ok, true);
  assert.deepEqual(calls[0]!.args.at(-1), 'steam://rungameid/620');

  const updates = await (await call('/api/updates')).json() as any[];
  assert.equal(updates.length, 1); assert.equal(updates[0].status, 'update-available');

  const job = await (await call('/api/jobs', { json: { gameId: gid, platform: 'steam', kind: 'update' } })).json() as any;
  assert.equal(job.status, 'requested');
  assert.match(job.message, /cannot verify/i);
  // second request for the same game+platform is a conflict
  const dup = await call('/api/jobs', { json: { gameId: gid, platform: 'steam', kind: 'update' } });
  assert.equal(dup.status, 409);
});

test('Epic updates are refused honestly (no capability)', async () => {
  const id = app.library.upsertGame({ title: 'Epic Thing' }, 'detected').id;
  app.library.upsertOwnership(id, { platform: 'epic', externalId: 'X', installed: true }, 'detected');
  const r = await call('/api/jobs', { json: { gameId: id, platform: 'epic', kind: 'update' } });
  assert.equal(r.status, 409);
});

test('syncing an unimplemented store reports that, without touching the library', async () => {
  const before = (await (await call('/api/games')).json() as any[]).length;
  const r = await (await call('/api/platforms/gog/sync', { method: 'POST', json: {} })).json() as any;
  assert.equal(r.status, 'error'); assert.match(r.message, /not implemented/i);
  assert.equal((await (await call('/api/games')).json() as any[]).length, before);
});

test('demo mode toggles and demo entries cannot launch or install', async () => {
  await call('/api/demo', { json: { enabled: true } });
  const demo = (await (await call('/api/games')).json() as any[]).find(g => g.origin === 'demo');
  assert.ok(demo);
  calls.length = 0;
  const l = await (await call(`/api/games/${demo.id}/launch`, { json: {} })).json() as any;
  assert.equal(l.ok, false); assert.equal(calls.length, 0);
  const j = await call('/api/jobs', { json: { gameId: demo.id, platform: demo.ownerships[0].platform, kind: 'update' } });
  assert.equal(j.status, 409);
  await call('/api/demo', { json: { enabled: false } });
  assert.equal((await (await call('/api/games')).json() as any[]).filter(g => g.origin === 'demo').length, 0);
});

test('delete requires explicit confirmation', async () => {
  const id = app.library.addManualGame({ title: 'Disposable' });
  assert.equal((await call(`/api/games/${id}`, { method: 'DELETE' })).status, 400);
  assert.equal((await call(`/api/games/${id}?confirm=1`, { method: 'DELETE' })).status, 200);
});

test('open-folder only opens recorded install paths', async () => {
  const r = await (await call('/api/open-folder', { json: { path: tmpdir() } })).json() as any;
  assert.equal(r.ok, false); assert.match(r.message, /not a recorded/i);
});

test('Steam artwork route serves only cached art for numeric ids, 404 otherwise, and enforces the Host check', async () => {
  const d = join(steamRoot, 'appcache', 'librarycache', '620'); mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'library_600x900.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 1, 194, 1, 44, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]));
  const ok = await fetch(base + '/art/steam/620/cover');
  assert.equal(ok.status, 200); assert.equal(ok.headers.get('content-type'), 'image/jpeg');
  assert.equal((await fetch(base + '/art/steam/621/cover')).status, 404);
  assert.equal((await fetch(base + '/art/steam/620/hero')).status, 404);
  assert.equal((await fetch(base + '/art/steam/..%2F..%2Fx/cover')).status, 404);
  const { request } = await import('node:http');
  const status = await new Promise<number>(res => { const r = request({ host: '127.0.0.1', port, path: '/art/steam/620/cover', headers: { host: 'evil.example' } }, x => { x.resume(); res(x.statusCode ?? 0); }); r.end(); });
  assert.equal(status, 403);
});
