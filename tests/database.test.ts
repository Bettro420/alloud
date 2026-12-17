import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase, migrate, backupDatabase } from '../src/core/database/db.ts';
import { Library, normalizeTitle } from '../src/core/database/library.ts';
import { loadDemo } from '../src/core/services/demo.ts';

const mem = () => openDatabase(':memory:');

test('migrations are idempotent and platforms are seeded', () => {
  const db = mem();
  assert.equal(migrate(db), 3);
  assert.equal(migrate(db), 3);
  const n = (db.prepare('SELECT COUNT(*) n FROM platforms').get() as { n: number }).n;
  assert.equal(n, 11);
});

test('same game on two stores yields ONE library entry with two ownerships', () => {
  const lib = new Library(mem());
  const a = lib.upsertGame({ title: 'Hades' }, 'detected').id;
  lib.upsertOwnership(a, { platform: 'steam', externalId: '1145360', installed: true }, 'detected');
  const b = lib.upsertGame({ title: 'HADES™' }, 'detected').id;
  lib.upsertOwnership(b, { platform: 'epic', externalId: 'abc', installed: false }, 'detected');
  assert.equal(a, b);
  assert.equal(lib.listGames().length, 1);
  assert.deepEqual(lib.getGame(a)!.ownerships.map(o => o.platform).sort(), ['epic', 'steam']);
});

test('title normalization ignores case, punctuation, accents and edition suffixes', () => {
  assert.equal(normalizeTitle('Pokémon: Red'), normalizeTitle('pokemon red'));
  assert.equal(normalizeTitle('Doom Complete Edition'), normalizeTitle('Doom'));
});

test('constraints reject bad data', () => {
  const db = mem(); const lib = new Library(db);
  const id = lib.upsertGame({ title: 'X' }, 'user').id;
  assert.throws(() => lib.updateUserData(id, { userRating: 11 }), /between 0 and 10/);
  assert.throws(() => db.prepare("UPDATE games SET user_rating = 99 WHERE id = ?").run(id), /CHECK/);
  assert.throws(() => lib.upsertGame({ title: '   ' }, 'user'), /required/);
  assert.throws(() => lib.upsertReview(id, { source: 's', sourceName: 'S', score: 120, scaleMin: 0, scaleMax: 100, scaleLabel: '/100', reviewCount: null, url: null, origin: 'platform' }), /CHECK/);
});

test('re-syncing never overwrites user data and never deletes entries', () => {
  const lib = new Library(mem());
  lib.applyDetected([{ platform: 'steam', externalId: '1', title: 'Game One', installPath: '/a' }]);
  const id = lib.listGames()[0]!.id;
  lib.updateUserData(id, { favorite: true, userRating: 8, notes: 'mine' });
  lib.applyDetected([]); // sync that finds nothing
  const g = lib.getGame(id)!;
  assert.equal(g.favorite, true); assert.equal(g.userRating, 8); assert.equal(g.notes, 'mine');
  assert.equal(lib.listGames().length, 1);
});

test('demo data is tagged, removable, and never swallows user games', () => {
  const lib = new Library(mem());
  lib.addManualGame({ title: 'Starlit Drifter' }); // collides with a demo title
  const added = loadDemo(lib);
  assert.ok(added > 0);
  assert.ok(lib.listGames().every(g => g.origin === 'demo' || g.title === 'Starlit Drifter'));
  lib.clearDemo();
  const left = lib.listGames();
  assert.equal(left.length, 1); assert.equal(left[0]!.title, 'Starlit Drifter');
});

test('search, filter, sort', () => {
  const lib = new Library(mem()); loadDemo(lib);
  assert.ok(lib.listGames({ search: 'orchard' }).every(g => /orchard/i.test(g.title)));
  assert.ok(lib.listGames({ platform: 'steam' }).length >= 1);
  assert.ok(lib.listGames({ genre: 'rpg' }).length >= 1);
  const byPlay = lib.listGames({ sort: 'playtime', dir: 'desc' });
  assert.ok(byPlay[0]!.playtimeSeconds >= byPlay[1]!.playtimeSeconds);
  assert.ok(lib.listGames({ installed: 'not-installed' }).every(g => !g.ownerships.some(o => o.installed)));
});

test('collections and favourites', () => {
  const lib = new Library(mem());
  const g = lib.addManualGame({ title: 'Solo' });
  const c = lib.createCollection('Co-op');
  assert.throws(() => lib.createCollection('Co-op'), /UNIQUE/);
  lib.setInCollection(c, g, true);
  assert.equal(lib.listGames({ collectionId: c }).length, 1);
  lib.deleteCollection(c);
  assert.equal(lib.getGame(g)!.collections.length, 0);
});

test('backup produces a readable, complete copy', () => {
  const db = mem(); const lib = new Library(db);
  lib.addManualGame({ title: 'Backed Up' });
  const f = join(mkdtempSync(join(tmpdir(), 'alload-')), 'b.sqlite');
  backupDatabase(db, f);
  assert.ok(existsSync(f));
  const copy = new DatabaseSync(f);
  assert.equal((copy.prepare('SELECT COUNT(*) n FROM games').get() as { n: number }).n, 1);
});
