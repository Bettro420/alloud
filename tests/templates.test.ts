import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/core/database/db.ts';
import { AppService } from '../src/core/services/app.ts';
import { driveOf, listDrives } from '../src/core/services/drives.ts';

const A = '76561198000000001', B = '76561198000000002';
function steam(mostRecent: string) {
  const root = mkdtempSync(join(tmpdir(), 'tpl-')); mkdirSync(join(root, 'steamapps', 'common', 'Mine'), { recursive: true }); mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'steamapps', 'appmanifest_10.acf'), `"AppState"\n{\n "appid" "10"\n "name" "Mine"\n "installdir" "Mine"\n "StateFlags" "4"\n "LastOwner" "${A}"\n}\n`);
  writeFileSync(join(root, 'config', 'loginusers.vdf'), `"users"\n{\n "${A}"\n {\n  "PersonaName" "Me"\n  "MostRecent" "${mostRecent === A ? 1 : 0}"\n }\n "${B}"\n {\n  "PersonaName" "Bro"\n  "MostRecent" "${mostRecent === B ? 1 : 0}"\n }\n}\n`);
  return root;
}
const fakeRunner = { run: async () => ({ ok: true }), spawnDetached: async () => ({ ok: true }), openUri: async () => ({ ok: true }) } as any;

test('drives: Windows letters found by probing; path -> drive', () => {
  const d = listDrives('win32', p => (p === 'C:\\' || p === 'D:\\' ? { free: 5, total: 10 } : null));
  assert.deepEqual(d.map(x => x.id), ['C:', 'D:']);
  assert.equal(driveOf('d:\\Games\\X', d), 'D:'); assert.equal(driveOf('/home/me/x', [{ id: '/', path: '/', freeBytes: 1, totalBytes: 2 }]), '/');
});

test('store accounts: Steam accounts detected (signed-in marked), others added by hand, passwords refused, detected cannot be removed', () => {
  const app = new AppService(openDatabase(':memory:'), { adapterOptions: { steamRoots: [steam(A)] } });
  const l = app.listStoreAccounts();
  assert.deepEqual(l.map(a => [a.platform, a.name, a.source, a.signedIn]), [['steam', 'Bro', 'detected', false], ['steam', 'Me', 'detected', true]]);
  const riot = app.addStoreAccount('riot', 'Main', 'bettro#EUW');
  assert.throws(() => app.addStoreAccount('riot', 'Main', 'bettro#EUW'), /already/);
  assert.throws(() => app.addStoreAccount('epic', 'x', 'password123'), /passwords/);
  assert.throws(() => app.addStoreAccount('manual', 'x', ''), /Choose a store/);
  assert.throws(() => app.removeStoreAccount(l[0]!.id), /found on this PC/);
  app.removeStoreAccount(riot); assert.equal(app.listStoreAccounts().length, 2);
});

test('templates: validation, plan shows installed/missing, account mismatch warning, drive hint, install hands to Steam', async () => {
  const root = steam(B); // Steam is signed in as "Bro"
  const app = new AppService(openDatabase(':memory:'), { adapterOptions: { steamRoots: [root], epicManifestDir: '/none' }, runner: fakeRunner });
  app.setSteamAccountMode('all');
  await app.syncAll();
  const mine = app.listGames().find(g => g.title === 'Mine')!.id;
  const other = app.library.upsertGame({ title: 'Not Installed' }, 'detected').id;
  app.library.upsertOwnership(other, { platform: 'steam', externalId: '20', installed: false }, 'detected');
  const epicOnly = app.library.upsertGame({ title: 'Epic Game' }, 'detected').id;
  app.library.upsertOwnership(epicOnly, { platform: 'epic', externalId: 'e1', installed: false }, 'detected');
  const me = app.listStoreAccounts().find(a => a.name === 'Me')!.id;
  assert.throws(() => app.saveTemplate({ name: 'PC', platform: 'steam', gameIds: [epicOnly] }), /not in your Steam library/);
  assert.throws(() => app.saveTemplate({ name: '', platform: 'steam', gameIds: [] }), /name/);
  const id = app.saveTemplate({ name: 'Gaming PC', platform: 'steam', accountId: me, drive: 'D:', gameIds: [mine, other] });
  assert.throws(() => app.saveTemplate({ name: 'Gaming PC', platform: 'steam', gameIds: [] }), /already exists/);
  const plan = app.templatePlan(id);
  assert.deepEqual(plan.games.map(g => [g.title, g.installed, g.canInstall]), [['Mine', true, false], ['Not Installed', false, true]]);
  assert.ok(plan.warnings.some(w => /signed in as Bro/.test(w)));
  assert.ok(plan.warnings.some(w => /Drive D: is not on this PC/.test(w)) || plan.driveHint, 'drive is checked');
  const job = app.requestJob(other, 'steam', 'install'); const started = await app.startJob(job.id);
  assert.equal(started.status, 'requested');
  app.deleteTemplate(id); assert.equal(app.listTemplates().length, 0);
});
