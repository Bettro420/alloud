import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/core/database/db.ts';
import { AppService } from '../src/core/services/app.ts';
import { steamAccounts, steamAdapter } from '../src/core/integrations/steam.ts';

const A = '76561198000000001', B = '76561198000000002';
function steamTree(mostRecent: string) {
  const root = mkdtempSync(join(tmpdir(), 'steamacc-'));
  mkdirSync(join(root, 'steamapps', 'common'), { recursive: true }); mkdirSync(join(root, 'config'), { recursive: true });
  const man = (id: string, name: string, owner: string) => writeFileSync(join(root, 'steamapps', `appmanifest_${id}.acf`),
    `"AppState"\n{\n "appid" "${id}"\n "name" "${name}"\n "installdir" "${name}"\n "StateFlags" "4"\n "LastOwner" "${owner}"\n}\n`);
  man('10', 'Mine', A); man('20', 'Brothers', B); man('30', 'NoOwner', '0');
  writeFileSync(join(root, 'config', 'loginusers.vdf'), `"users"\n{\n "${A}"\n {\n  "AccountName" "me"\n  "PersonaName" "Me"\n  "MostRecent" "${mostRecent === A ? 1 : 0}"\n }\n "${B}"\n {\n  "AccountName" "bro"\n  "PersonaName" "Brother"\n  "MostRecent" "${mostRecent === B ? 1 : 0}"\n }\n}\n`);
  return root;
}

test('steam accounts and per-install owner are read from Steam files', async () => {
  const root = steamTree(A);
  assert.deepEqual(steamAccounts({ steamRoots: [root] }).map(a => [a.name, a.mostRecent]), [['Me', true], ['Brother', false]]);
  const g = await steamAdapter.detectInstalled({ steamRoots: [root] });
  assert.deepEqual(Object.fromEntries(g.map(x => [x.title, x.ownerAccount])), { Mine: A, Brothers: B, NoOwner: null });
});

test('library shows only the signed-in Steam account by default; "all" and a fixed account work; other stores unaffected', async () => {
  const root = steamTree(A);
  const app = new AppService(openDatabase(':memory:'), { adapterOptions: { steamRoots: [root], epicManifestDir: '/nonexistent' } });
  await app.syncPlatform('steam');
  const titles = () => app.listGames().map(g => g.title).sort();
  assert.deepEqual(titles(), ['Mine', 'NoOwner']);
  // The same game owned elsewhere too (e.g. Epic) stays visible.
  const bro = app.library.listGames({}).find(g => g.title === 'Brothers')!.id;
  app.library.upsertOwnership(bro, { platform: 'epic', externalId: 'x1', installed: false }, 'detected');
  assert.deepEqual(titles(), ['Brothers', 'Mine', 'NoOwner']);
  app.db.prepare("DELETE FROM ownerships WHERE platform = 'epic'").run();
  app.setSteamAccountMode('all'); assert.deepEqual(titles(), ['Brothers', 'Mine', 'NoOwner']);
  app.setSteamAccountMode(B); assert.ok(!titles().includes('Mine') && titles().includes('Brothers'));
  assert.throws(() => app.setSteamAccountMode('x'), /Choose/);
});

test('a brothers-only game is hidden for my account', async () => {
  const root = steamTree(A);
  const app = new AppService(openDatabase(':memory:'), { adapterOptions: { steamRoots: [root] } });
  await app.syncPlatform('steam');
  assert.deepEqual(app.listGames().map(g => g.title).sort(), ['Mine', 'NoOwner']);
  assert.equal(app.steamAccountInfo().effective, A);
});

test('hiding a game removes it from lists, survives a rescan, and can be undone', async () => {
  const root = steamTree(A);
  const app = new AppService(openDatabase(':memory:'), { adapterOptions: { steamRoots: [root] } });
  await app.syncPlatform('steam');
  const id = app.listGames().find(g => g.title === 'Mine')!.id;
  app.library.setHidden(id, true);
  assert.ok(!app.listGames().some(g => g.id === id));
  await app.syncPlatform('steam');
  assert.ok(!app.listGames().some(g => g.id === id), 'still hidden after rescan');
  assert.deepEqual(app.listGames({ hidden: 'only' }).map(g => g.title), ['Mine']);
  app.library.setHidden(id, false); assert.ok(app.listGames().some(g => g.id === id));
});
