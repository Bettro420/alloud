import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/core/database/db.ts';
import { AppService } from '../src/core/services/app.ts';
import { loadEpicCatalog, steamArt } from '../src/core/services/artwork.ts';

const img = (type: string, url: string) => ({ type, url, width: 1, height: 1 });
function epicTree() {
  const root = mkdtempSync(join(tmpdir(), 'art-')); const man = join(root, 'EpicGamesLauncher', 'Data', 'Manifests'); const cat = join(root, 'EpicGamesLauncher', 'Data', 'Catalog');
  mkdirSync(man, { recursive: true }); mkdirSync(cat, { recursive: true });
  const items = [
    { id: 'c1', title: 'Fallout: New Vegas', developer: 'Obsidian', description: 'Desc', releaseInfo: [{ appId: 'fnvapp' }], keyImages: [img('DieselGameBox', 'https://cdn1.epicgames.com/item/x/wide.jpg'), img('DieselGameBoxTall', 'https://cdn1.epicgames.com/item/x/tall.jpg')] },
    { id: 'c2', title: 'Evil', releaseInfo: [{ appId: 'evil' }], keyImages: [img('DieselGameBoxTall', 'https://evil.example.com/a.jpg')] },
    { id: 'c3', title: 'Hades', releaseInfo: [{ appId: 'hadesapp' }], keyImages: [img('DieselGameBoxTall', 'https://cdn1.epicgames.com/item/h/tall.jpg')] },
  ];
  writeFileSync(join(cat, 'catcache.bin'), Buffer.from(JSON.stringify(items)).toString('base64'));
  return { man, cat };
}

test('steamArt only accepts numeric app ids', () => {
  assert.match(steamArt('620')!.cover!, /\/apps\/620\/library_600x900\.jpg$/);
  assert.equal(steamArt('../x'), null);
});

test('Epic catalog cache: parses, matches by app id and title, ignores non-Epic hosts, tolerates garbage', () => {
  const { cat } = epicTree();
  const c = loadEpicCatalog(join(cat, 'catcache.bin'))!;
  assert.equal(c.byAppId.get('fnvapp')!.hero, 'https://cdn1.epicgames.com/item/x/wide.jpg');
  assert.equal(c.byAppId.get('evil'), undefined);
  assert.ok(c.byTitle.get('fallout new vegas'));
  const bad = join(cat, 'bad.bin'); writeFileSync(bad, 'not base64 json !!');
  assert.equal(loadEpicCatalog(bad), null); assert.equal(loadEpicCatalog(join(cat, 'missing.bin')), null);
});

test('fillArtwork gives Steam, Epic and title-matched games artwork, never overwrites, skips demo and unknown', () => {
  const { man } = epicTree();
  const app = new AppService(openDatabase(':memory:'), { adapterOptions: { epicManifestDir: man } });
  const lib = app.library;
  const steam = lib.upsertGame({ title: 'Portal 2' }, 'detected').id; lib.upsertOwnership(steam, { platform: 'steam', externalId: '620' }, 'detected');
  const epic = lib.upsertGame({ title: 'Fallout: New Vegas' }, 'detected').id; lib.upsertOwnership(epic, { platform: 'epic', externalId: 'fnvapp' }, 'detected');
  const other = lib.upsertGame({ title: 'Hades' }, 'user').id; // GOG-owned or manual: matched by exact title in the Epic catalog
  const own = lib.upsertGame({ title: 'My Game', coverUrl: 'https://example.com/mine.jpg' }, 'user').id;
  const none = lib.upsertGame({ title: 'Totally Unknown Indie' }, 'user').id;
  const r = app.fillArtwork();
  const row = (id: number) => app.db.prepare('SELECT cover_url c, background_url b, developer d FROM games WHERE id = ?').get(id) as any;
  assert.match(row(steam).c, /620\/library_600x900/); assert.match(row(steam).b, /620\/library_hero/);
  assert.equal(row(epic).c, 'https://cdn1.epicgames.com/item/x/tall.jpg'); assert.equal(row(epic).d, 'Obsidian');
  assert.equal(row(other).c, 'https://cdn1.epicgames.com/item/h/tall.jpg');
  assert.equal(row(own).c, 'https://example.com/mine.jpg', 'user-set cover is kept');
  assert.equal(row(none).c, null);
  assert.equal(app.fillArtwork().updated, 0, 'second run changes nothing');
});
