import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseVdf } from '../src/core/integrations/vdf.ts';
import { steamAdapter } from '../src/core/integrations/steam.ts';
import { epicAdapter } from '../src/core/integrations/epic.ts';
import type { GameOwnership } from '../src/core/types.ts';

const own = (p: Partial<GameOwnership>): GameOwnership => ({
  id: 1, gameId: 1, platform: 'steam', externalId: null, storeUrl: null, installed: true, installPath: null, ownerAccount: null,
  installSizeBytes: null, pathStatus: 'unknown', updateStatus: 'unknown', updateCheckedAt: null, origin: 'detected', ...p,
});

test('VDF parser handles nesting, escapes and comments', () => {
  const o = parseVdf(`"a" { "b" "c:\\\\x" // comment\n "n" { "k" "v" } }`) as any;
  assert.equal(o.a.b, 'c:\\x'); assert.equal(o.a.n.k, 'v');
});

function steamFixture() {
  const root = mkdtempSync(join(tmpdir(), 'steam-'));
  const lib2 = mkdtempSync(join(tmpdir(), 'steamlib2-'));
  mkdirSync(join(root, 'steamapps'), { recursive: true });
  mkdirSync(join(lib2, 'steamapps'), { recursive: true });
  writeFileSync(join(root, 'steamapps', 'libraryfolders.vdf'),
    `"libraryfolders" { "0" { "path" "${root.replaceAll('\\', '\\\\')}" } "1" { "path" "${lib2.replaceAll('\\', '\\\\')}" } }`);
  const acf = (id: string, name: string, dir: string, flags: number) =>
    `"AppState" { "appid" "${id}" "name" "${name}" "installdir" "${dir}" "StateFlags" "${flags}" "SizeOnDisk" "1000" }`;
  writeFileSync(join(root, 'steamapps', 'appmanifest_10.acf'), acf('10', 'Game Ten', 'GameTen', 4));
  writeFileSync(join(lib2, 'steamapps', 'appmanifest_20.acf'), acf('20', 'Game Twenty', 'GameTwenty', 6));
  writeFileSync(join(root, 'steamapps', 'appmanifest_30.acf'), acf('30', 'Evil', '..', 4));
  writeFileSync(join(root, 'steamapps', 'appmanifest_40.acf'), acf('4x0', 'BadId', 'X', 4));
  writeFileSync(join(root, 'steamapps', 'appmanifest_50.acf'), '"AppState" { "appid" "50" "name" ');
  return { root };
}

test('Steam: reads manifests across libraries, flags only explicit updates, rejects unsafe data', async () => {
  const { root } = steamFixture();
  const games = await steamAdapter.detectInstalled({ steamRoots: [root] });
  const byId = Object.fromEntries(games.map(g => [g.externalId, g]));
  assert.ok(byId['10'] && byId['20']);
  assert.equal(byId['10']!.updateStatus, 'unknown');          // never claims "up-to-date"
  assert.equal(byId['20']!.updateStatus, 'update-available'); // Steam said update required
  assert.equal(byId['30']!.installPath, null);                // traversal rejected
  assert.equal(byId['4x0'], undefined);                       // invalid app id skipped
  assert.equal(byId['50'], undefined);                        // malformed manifest skipped, scan continued
});

test('Steam launch/install plans only produce validated URIs', () => {
  assert.deepEqual(steamAdapter.launchPlan(own({ externalId: '620' })), { kind: 'uri', uri: 'steam://rungameid/620' });
  assert.equal(steamAdapter.launchPlan(own({ externalId: '620 & calc' })).kind, 'launcher-only');
  assert.equal(steamAdapter.installPlan(own({ externalId: 'abc' })).kind, 'unsupported');
});

test('Epic: reads manifests, skips DLC and invalid names', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'epic-'));
  writeFileSync(join(dir, 'a.item'), JSON.stringify({ AppName: 'Fortnite', DisplayName: 'Some Game', InstallLocation: '/g/some', LaunchExecutable: 'run.exe', InstallSize: 123 }));
  writeFileSync(join(dir, 'b.item'), JSON.stringify({ AppName: 'DlcApp', DisplayName: 'DLC', MainGameAppName: 'Fortnite' }));
  writeFileSync(join(dir, 'c.item'), JSON.stringify({ AppName: 'bad name;calc', DisplayName: 'Bad' }));
  writeFileSync(join(dir, 'd.item'), '{not json');
  const games = await epicAdapter.detectInstalled({ epicManifestDir: dir });
  assert.equal(games.length, 1);
  assert.equal(games[0]!.title, 'Some Game');
  assert.equal(games[0]!.installSizeBytes, 123);
});

test('Epic launch plan encodes id and is marked unsupported for install/update', () => {
  const p = epicAdapter.launchPlan(own({ platform: 'epic', externalId: 'Fortnite' }));
  assert.equal(p.kind, 'uri');
  assert.equal(epicAdapter.installPlan(own({})).kind, 'launcher-only');
  assert.equal(epicAdapter.capabilities.install, false);
});

test('capabilities never overclaim for unimplemented stores', async () => {
  const { ADAPTERS } = await import('../src/core/integrations/registry.ts');
  for (const id of ['riot', 'gog', 'ubisoft', 'ea', 'battlenet', 'xbox', 'amazon', 'itch'] as const) {
    const c = ADAPTERS[id].capabilities;
    assert.equal(c.level, 'library-only', id);
    assert.ok(!c.detectInstalled && !c.launch && !c.install && !c.update && !c.importOwned, id);
  }
});

test('Steam update plan only opens the documented Downloads window (no fake "update now")', () => {
  assert.deepEqual(steamAdapter.updatePlan(own({ externalId: '620' })), { kind: 'uri', uri: 'steam://open/downloads' });
  assert.equal(steamAdapter.updatePlan(own({ externalId: 'abc' })).kind, 'unsupported');
});

test('Epic: real-world manifest shape (CRLF, MainGameAppName empty for base games, DLC points at base game)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'epic-real-'));
  const w = (n: string, o: object) => writeFileSync(join(dir, n + '.item'), JSON.stringify(o, null, 4).replace(/\n/g, '\r\n'));
  w('A', { AppName: 'base1', DisplayName: 'Europa Universalis IV', MainGameAppName: '', InstallLocation: 'C:\\Games\\EU4', LaunchExecutable: 'dowser.exe', InstallSize: 5 });
  w('B', { AppName: 'dlc1', DisplayName: 'EU4: Some Pack', MainGameAppName: 'base1', InstallLocation: 'C:\\Games\\EU4', LaunchExecutable: '', InstallSize: 1 });
  w('C', { AppName: 'base2', DisplayName: 'Fallout: New Vegas', MainGameAppName: 'base2', InstallLocation: 'C:\\Games\\FNV', LaunchExecutable: 'Launcher.exe' });
  const games = await epicAdapter.detectInstalled({ epicManifestDir: dir });
  assert.deepEqual(games.map(g => g.title).sort(), ['Europa Universalis IV', 'Fallout: New Vegas']);
});

test('Epic: finds installed games missing from manifests via LauncherInstalled.dat and flags launcher-queued updates', async () => {
  const root = mkdtempSync(join(tmpdir(), 'epic-pend-'));
  const man = join(root, 'EpicGamesLauncher', 'Data', 'Manifests'); mkdirSync(join(man, 'Pending'), { recursive: true });
  mkdirSync(join(root, 'UnrealEngineLauncher'), { recursive: true });
  writeFileSync(join(man, 'a.item'), JSON.stringify({ AppName: 'base1', DisplayName: 'Base Game', MainGameAppName: '', InstallLocation: 'C:\\G\\Base', LaunchExecutable: 'b.exe', AppVersionString: 'v1' }));
  writeFileSync(join(man, 'dlc.item'), JSON.stringify({ AppName: 'dlc1', DisplayName: 'Pack', MainGameAppName: 'base1', InstallLocation: 'C:\\G\\Base' }));
  writeFileSync(join(man, 'Pending', 'p.item'), JSON.stringify({ AppName: 'Fortnite', DisplayName: 'Fortnite', InstallLocation: 'C:\\G\\Fortnite', LaunchExecutable: 'f.exe', AppVersionString: 'v44', bIsIncompleteInstall: true }));
  writeFileSync(join(man, 'Pending', 'fresh.item'), JSON.stringify({ AppName: 'fresh9', DisplayName: 'Not installed yet', InstallLocation: 'C:\\G\\Fresh', AppVersionString: 'v1' }));
  writeFileSync(join(root, 'UnrealEngineLauncher', 'LauncherInstalled.dat'), '\uFEFF' + JSON.stringify({ InstallationList: [
    { AppName: 'base1', AppVersion: 'v1', InstallLocation: 'C:\\G\\Base' }, { AppName: 'dlc1', AppVersion: 'x', InstallLocation: 'C:\\G\\Base' },
    { AppName: 'Fortnite', AppVersion: 'v43', InstallLocation: 'C:\\G\\Fortnite' }, { AppName: 'orphan', AppVersion: '1', InstallLocation: 'D:\\Games\\Orphan Game' } ] }));
  const games = await epicAdapter.detectInstalled({ epicManifestDir: man });
  const by = Object.fromEntries(games.map(g => [g.externalId, g]));
  assert.deepEqual(Object.keys(by).sort(), ['Fortnite', 'base1', 'orphan']);
  assert.equal(by['Fortnite']!.updateStatus, 'update-available');
  assert.equal(by['base1']!.updateStatus, 'unknown');
  assert.equal(by['orphan']!.title, 'Orphan Game');
});
