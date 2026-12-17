import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/core/database/db.ts';
import { AppService } from '../src/core/services/app.ts';
import type { Runner } from '../src/core/launcher/launcher.ts';

const calls: { file: string; args: string[] }[] = [];
const runner: Runner = { async run(file, args) { calls.push({ file, args }); return { ok: true }; } };
const mk = (opts = {}) => new AppService(openDatabase(':memory:'), { runner, ...opts });
const exe = () => { const f = join(mkdtempSync(join(tmpdir(), 'ed-')), 'g.sh'); writeFileSync(f, '#!/bin/sh\n'); chmodSync(f, 0o755); return f; };

test('edit metadata: validates title clash, date and https-only URLs', () => {
  const app = mk(); const a = app.addManualGame({ title: 'Alpha' }); app.addManualGame({ title: 'Beta' });
  app.updateGame(a, { developer: ' Dev ', genres: ['RPG', ' '], releaseDate: '2024-03', coverUrl: 'https://example.com/c.png' });
  const g = app.library.getGame(a)!;
  assert.equal(g.developer, 'Dev'); assert.deepEqual(g.genres, ['RPG']); assert.equal(g.coverUrl, 'https://example.com/c.png');
  assert.throws(() => app.updateGame(a, { title: 'beta' }), /already has that title/);
  assert.throws(() => app.updateGame(a, { releaseDate: 'soon' }), /Release date/);
  assert.throws(() => app.updateGame(a, { coverUrl: 'http://x/y.png' }), /https/);
  assert.throws(() => app.updateGame(a, { coverUrl: 'javascript:alert(1)' }), /https/);
  app.updateGame(a, { title: 'Alpha Prime' });
  assert.equal(app.library.listGames({ search: 'prime' }).length, 1);
});

test('add a second store to a game, set its id, and refuse to remove the last store', () => {
  const app = mk(); const id = app.addManualGame({ title: 'Doom' });
  app.setOwnership(id, 'gog', { externalId: '12345' });
  let g = app.library.getGame(id)!;
  assert.deepEqual(g.ownerships.map(o => o.platform).sort(), ['gog', 'manual']);
  assert.equal(g.ownerships.find(o => o.platform === 'gog')!.installed, false);
  assert.throws(() => app.setOwnership(id, 'gog', { externalId: 'bad id; calc' }), /Store id/);
  app.removeOwnership(id, 'gog');
  assert.throws(() => app.removeOwnership(id, 'manual'), /at least one store/);
  g = app.library.getGame(id)!; assert.equal(g.ownerships.length, 1);
});

test('setting an executable later makes a manual game launchable; bad paths are rejected', async () => {
  const app = mk(); const id = app.addManualGame({ title: 'Later' });
  assert.equal((await app.launch(id)).ok, false);
  assert.throws(() => app.setOwnership(id, 'manual', { executable: '/missing' }), /does not exist/);
  app.setOwnership(id, 'manual', { executable: exe() });
  assert.equal((await app.launch(id)).ok, true);
});

test('open launcher: refuses honestly when not found, opens when found', async () => {
  const none = await mk({ adapterOptions: { platform: 'linux' } }).openLauncher('gog');
  assert.equal(none.ok, false);
  assert.equal((await mk().openLauncher('manual')).ok, false);
  const l = exe();
  const steamRoot = join(mkdtempSync(join(tmpdir(), 'sr-')));
  writeFileSync(join(steamRoot, 'steam.sh'), '#!/bin/sh\n'); chmodSync(join(steamRoot, 'steam.sh'), 0o755);
  void l;
  const r = await mk({ adapterOptions: { steamRoots: [steamRoot], platform: 'linux' } }).openLauncher('steam');
  assert.equal(r.ok, true); assert.equal(r.method, 'launcher-only');
});

test('measure install folder records a real size; missing folder errors', async () => {
  const app = mk(); const dir = mkdtempSync(join(tmpdir(), 'm-')); writeFileSync(join(dir, 'a.bin'), Buffer.alloc(4096));
  const id = app.addManualGame({ title: 'Sized', installPath: dir });
  assert.equal(await app.measureInstall(id, 'manual'), 4096);
  assert.equal(app.library.getGame(id)!.ownerships[0]!.installSizeBytes, 4096);
  const noPath = app.addManualGame({ title: 'NoPath' });
  await assert.rejects(() => app.measureInstall(noPath, 'manual'), /No install folder/);
});

test('storage free space comes from the drive of the install, and drives are listed', () => {
  const app = mk(); const dir = mkdtempSync(join(tmpdir(), 's-'));
  app.addManualGame({ title: 'OnDisk', installPath: dir });
  const s = app.storage();
  assert.ok(s.drives.length >= 1 && s.freeBytes !== null && s.freeBytes > 0);
  assert.equal(s.drives[0]!.path, dir);
});

test('export contains user data and excludes demo entries', () => {
  const app = mk(); const id = app.addManualGame({ title: 'Keep' });
  app.library.updateUserData(id, { favorite: true, userRating: 9, notes: 'n' });
  const c = app.library.createCollection('Faves'); app.library.setInCollection(c, id, true);
  app.enableDemo();
  const ex = app.exportLibrary();
  assert.equal(ex.games.length, 1);
  assert.deepEqual([ex.games[0]!.favorite, ex.games[0]!.userRating, ex.games[0]!.collections], [true, 9, ['Faves']]);
  assert.ok(!JSON.stringify(ex).toLowerCase().includes('password'));
});

test('import: round-trips an export into a fresh library', () => {
  const a = mk(); const id = a.addManualGame({ title: 'Round Trip', developer: 'Dev' });
  a.setOwnership(id, 'gog', { externalId: '77' });
  a.library.updateUserData(id, { favorite: true, userRating: 8, notes: 'hi', completion: 'playing' });
  const c = a.library.createCollection('Mine'); a.library.setInCollection(c, id, true);
  const b = mk();
  assert.deepEqual(b.importLibrary(JSON.parse(JSON.stringify(a.exportLibrary()))), { added: 1, merged: 0, skipped: 0 });
  const g = b.library.listGames()[0]!;
  assert.deepEqual([g.title, g.developer, g.favorite, g.userRating, g.notes, g.completion], ['Round Trip', 'Dev', true, 8, 'hi', 'playing']);
  assert.ok(g.ownerships.some(o => o.platform === 'gog' && o.externalId === '77'));
  assert.equal(b.library.listCollections()[0]!.name, 'Mine');
});

test('import: merging never overwrites existing data or existing store links, and is idempotent', () => {
  const app = mk(); const id = app.addManualGame({ title: 'Keep Me' });
  app.library.updateUserData(id, { userRating: 5, notes: 'mine' });
  const file = { app: 'alload', version: 1, games: [{ title: 'keep me', userRating: 9, notes: 'theirs', favorite: true, stores: [{ platform: 'manual', externalId: 'zzz' }, { platform: 'steam', externalId: '620' }] }] };
  const r1 = app.importLibrary(file); assert.deepEqual(r1, { added: 0, merged: 1, skipped: 0 });
  app.importLibrary(file);
  const g = app.library.getGame(id)!;
  assert.deepEqual([g.userRating, g.notes, g.favorite], [5, 'mine', true]);
  assert.equal(g.ownerships.find(o => o.platform === 'manual')!.externalId, null);
  assert.equal(g.ownerships.filter(o => o.platform === 'steam').length, 1);
});

test('import: rejects foreign files and skips bad rows and bad values', () => {
  const app = mk();
  assert.throws(() => app.importLibrary({ hello: 1 }), /not an Alload export/);
  assert.throws(() => app.importLibrary(null), /not an Alload export/);
  const r = app.importLibrary({ app: 'alload', version: 1, games: [{ title: '' }, 5, { title: 'Ok', userRating: 99, releaseDate: 'x', stores: [{ platform: 'evil' }, { platform: 'steam', externalId: 'a b;c' }] }] });
  assert.deepEqual(r, { added: 1, merged: 0, skipped: 2 });
  const g = app.library.listGames()[0]!;
  assert.equal(g.userRating, null); assert.equal(g.releaseDate, null);
  assert.equal(g.ownerships[0]!.externalId, null);
});
