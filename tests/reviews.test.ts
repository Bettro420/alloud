import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/core/database/db.ts';
import { AppService } from '../src/core/services/app.ts';
import { fetchSteamReviews, type Fetch } from '../src/core/reviews/steam.ts';
import { fetchOwnedGames } from '../src/core/integrations/steam-web.ts';

const json = (body: unknown, status = 200): Fetch => async () => ({ ok: status < 400, status, json: async () => body });
const boom: Fetch = async () => { throw new Error('network down'); };

test('Steam reviews: computes % positive with count and attribution link', async () => {
  const r = await fetchSteamReviews('620', json({ success: 1, query_summary: { total_positive: 90, total_negative: 10 } }));
  assert.ok(r.ok && r.score.score === 90 && r.score.reviewCount === 100 && r.score.scaleLabel === '% positive');
  assert.ok(r.ok && r.score.url!.includes('/app/620'));
});

test('Steam reviews: no reviews / bad shape / HTTP error / network error are explicit, never a fake score', async () => {
  const none = await fetchSteamReviews('620', json({ success: 1, query_summary: { total_positive: 0, total_negative: 0 } }));
  assert.ok(!none.ok && none.reason === 'no-data');
  assert.ok(!(await fetchSteamReviews('620', json({ success: 0 }))).ok);
  assert.ok(!(await fetchSteamReviews('620', json({}, 503))).ok);
  const net = await fetchSteamReviews('620', boom);
  assert.ok(!net.ok && /network down/.test(net.message));
  assert.ok(!(await fetchSteamReviews('620; evil', json({}))).ok);
});

test('owned games: validates input, maps playtime minutes->seconds, never leaks the key', async () => {
  assert.ok(!(await fetchOwnedGames('', '76561198000000000', json({}))).ok);
  assert.ok(!(await fetchOwnedGames('k', 'not-an-id', json({}))).ok);
  const ok = await fetchOwnedGames('k', '76561198000000000', json({ response: { games: [
    { appid: 10, name: 'Counter', playtime_forever: 60, rtime_last_played: 1700000000 }, { appid: 'x', name: 'bad' }, { appid: 20, name: '  ' }] } }));
  assert.ok(ok.ok && ok.games.length === 1 && ok.games[0]!.playtimeSeconds === 3600);
  const priv = await fetchOwnedGames('SECRETKEY', '76561198000000000', json({ response: {} }));
  assert.ok(!priv.ok && /public/.test(priv.message));
  const net = await fetchOwnedGames('SECRETKEY', '76561198000000000', async () => { throw new Error('GET https://x?key=SECRETKEY failed'); });
  assert.ok(!net.ok && !net.message.includes('SECRETKEY'));
  assert.ok(!(await fetchOwnedGames('k', '76561198000000000', json({}, 403))).ok);
});

function svc(fetch: Fetch, env: Record<string, string> = {}) { return new AppService(openDatabase(':memory:'), { fetch, env }); }

test('import: adds owned-not-installed games, merges with installed, keeps user data, replaces (not doubles) playtime', async () => {
  const body = { response: { games: [{ appid: 620, name: 'Portal 2', playtime_forever: 120, rtime_last_played: 1700000000 }, { appid: 730, name: 'Other', playtime_forever: 0 }] } };
  const app = svc(json(body), { ALLOAD_STEAM_API_KEY: 'k' });
  app.library.applyDetected([{ platform: 'steam', externalId: '620', title: 'Portal 2', installPath: '/x' }]);
  const g = app.library.listGames({ search: 'portal' })[0]!;
  app.library.updateUserData(g.id, { favorite: true, notes: 'keep' });
  app.setSetting('steam_id', '76561198000000000');
  const r1 = await app.importSteamOwned();
  assert.ok(r1.ok); assert.equal(r1.added, 1);
  await app.importSteamOwned(); // second run must not double playtime or duplicate games
  const all = app.library.listGames();
  assert.equal(all.length, 2);
  const portal = app.library.getGame(g.id)!;
  assert.equal(portal.playtimeSeconds, 7200); assert.equal(portal.favorite, true); assert.equal(portal.notes, 'keep');
  assert.equal(portal.ownerships[0]!.installed, true);
  const other = all.find(x => x.title === 'Other')!;
  assert.equal(other.ownerships[0]!.installed, false);
});

test('import without a key fails clearly and changes nothing', async () => {
  const app = svc(json({}));
  app.setSetting('steam_id', '76561198000000000');
  const r = await app.importSteamOwned();
  assert.ok(!r.ok && /ALLOAD_STEAM_API_KEY/.test(r.message));
  assert.equal(app.library.listGames().length, 0);
});

test('review refresh: stores score, caches 24h, keeps old score when Steam later fails', async () => {
  let calls = 0; let mode: 'ok' | 'fail' = 'ok';
  const f: Fetch = async () => { calls++; return mode === 'ok' ? { ok: true, status: 200, json: async () => ({ success: 1, query_summary: { total_positive: 3, total_negative: 1 } }) } : { ok: false, status: 500, json: async () => ({}) }; };
  const app = svc(f);
  app.library.applyDetected([{ platform: 'steam', externalId: '620', title: 'Portal 2', installPath: '/x' }]);
  const id = app.library.listGames()[0]!.id;
  assert.deepEqual((await app.refreshReviews(id)).updated, ['steam']);
  await app.refreshReviews(id); assert.equal(calls, 1);          // cached
  mode = 'fail';
  const r = await app.refreshReviews(id, true);                   // forced, fails
  assert.equal(r.updated.length, 0); assert.ok(r.messages.some(m => /HTTP 500/.test(m)));
  assert.equal(app.library.getGame(id)!.reviews[0]!.score, 75);   // old score preserved
});

test('review refresh for a game with no Steam id says so', async () => {
  const app = svc(boom); const id = app.library.addManualGame({ title: 'Mine' });
  const r = await app.refreshReviews(id);
  assert.equal(r.updated.length, 0); assert.ok(r.messages.some(m => /no known Steam app id/.test(m)));
});
