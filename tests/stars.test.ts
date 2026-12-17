import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/core/database/db.ts';
import { AppService } from '../src/core/services/app.ts';

test('library lists starred games first regardless of sort; unstarring restores order', () => {
  const app = new AppService(openDatabase(':memory:'), {});
  const ids = ['Alpha', 'Bravo', 'Charlie'].map(t => app.library.upsertGame({ title: t }, 'user').id);
  assert.deepEqual(app.library.listGames({}).map(g => g.title), ['Alpha', 'Bravo', 'Charlie']);
  app.library.updateUserData(ids[2]!, { favorite: true });
  assert.deepEqual(app.library.listGames({}).map(g => g.title), ['Charlie', 'Alpha', 'Bravo']);
  assert.deepEqual(app.library.listGames({ dir: 'desc' }).map(g => g.title), ['Charlie', 'Bravo', 'Alpha']);
  app.library.updateUserData(ids[2]!, { favorite: false });
  assert.deepEqual(app.library.listGames({}).map(g => g.title), ['Alpha', 'Bravo', 'Charlie']);
});
