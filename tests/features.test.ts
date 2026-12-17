import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/core/database/db.ts';
import { AppService } from '../src/core/services/app.ts';
import { PlayTracker } from '../src/core/services/playtracker.ts';
import { plainSummary, steamNews } from '../src/core/services/news.ts';
import { memorySecretStore } from '../src/core/services/secrets.ts';
import { TwitchClient, sortStreams } from '../src/core/streams/twitch.ts';
import { fileNameFor, safeFileName, validateDownloadUrl } from '../src/core/downloads/manager.ts';

const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });

// ---------- playtime ----------
test('play tracker: counts a session from a process inside the install folder, case-insensitive on Windows, ends at last sighting', async () => {
  const db = openDatabase(':memory:'); const app = new AppService(db, {});
  const id = app.library.upsertGame({ title: 'Portal 2' }, 'detected').id;
  app.library.upsertOwnership(id, { platform: 'steam', externalId: '620', installed: true, installPath: 'C:\\Steam\\steamapps\\common\\Portal 2' }, 'detected');
  const other = app.library.upsertGame({ title: 'Portal' }, 'detected').id; // prefix of the other folder name
  app.library.upsertOwnership(other, { platform: 'steam', externalId: '400', installed: true, installPath: 'C:\\Steam\\steamapps\\common\\Portal' }, 'detected');
  let procs: string[] = [];
  const t = new PlayTracker(db, async () => procs, 'win32');
  procs = ['C:\\Windows\\explorer.exe', 'c:\\steam\\STEAMAPPS\\common\\portal 2\\portal2.exe'];
  await t.tick(0); assert.deepEqual(t.running().map(r => r.title), ['Portal 2']);
  await t.tick(60_000); await t.tick(120_000);
  procs = [];
  await t.tick(150_000);
  assert.equal(t.running().length, 0);
  assert.equal(app.library.getGame(id)!.playtimeSeconds, 120);
  assert.equal(app.library.getGame(other)!.playtimeSeconds, 0, '"Portal" must not match "Portal 2"');
});

test('play tracker: unreadable process list changes nothing and reports an error', async () => {
  const db = openDatabase(':memory:'); const t = new PlayTracker(db, async () => null);
  await t.tick(); assert.match(t.lastError!, /Could not read/);
});

// ---------- news ----------
test('news: official Steam news API, cleaned summaries, newest first, failures skipped', async () => {
  assert.equal(plainSummary('[b]Big[/b] <i>patch</i> https://x.y/z &amp; more'), 'Big patch & more');
  const urls: string[] = [];
  const f = async (u: string) => { urls.push(u);
    if (u.includes('appid=1')) return json({ appnews: { newsitems: [{ title: 'Old', url: 'https://store.steampowered.com/news/1', date: 1000, contents: 'a', feedlabel: 'Community' }, { title: 'Bad', url: 'javascript:alert(1)', date: 3000 }] } });
    if (u.includes('appid=2')) return json({ appnews: { newsitems: [{ title: 'New', url: 'https://store.steampowered.com/news/2', date: 2000, contents: 'b' }] } });
    throw new Error('offline'); };
  const n = await steamNews([{ appId: '1', gameId: 1, title: 'A' }, { appId: '2', gameId: 2, title: 'B' }, { appId: '3', gameId: 3, title: 'C' }], f as any);
  assert.deepEqual(n.map(x => x.title), ['New', 'Old']);
  assert.ok(urls[0]!.startsWith('https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/'));
});

// ---------- twitch ----------
function fakeTwitch() {
  const calls: { url: string; init: any }[] = [];
  let approved = false; let tokenValid = 'at1';
  const f = async (url: string, init: any = {}) => {
    calls.push({ url, init });
    if (url.endsWith('/oauth2/device')) return json({ device_code: 'dc', user_code: 'ABCD-1234', verification_uri: 'https://www.twitch.tv/activate?device-code=ABCD', expires_in: 1800, interval: 5 });
    if (url.endsWith('/oauth2/token') && /device_code/.test(init.body)) return approved ? json({ access_token: 'at1', refresh_token: 'rt1', expires_in: 3600 }) : json({ status: 400, message: 'authorization_pending' }, 400);
    if (url.endsWith('/oauth2/token') && /refresh_token/.test(init.body)) { tokenValid = 'at2'; return json({ access_token: 'at2', refresh_token: 'rt2', expires_in: 3600 }); }
    if (url.endsWith('/oauth2/validate')) return json({ user_id: '99', login: 'me' });
    if (url.endsWith('/oauth2/revoke')) return json({});
    const auth = init.headers?.Authorization;
    if (auth !== `Bearer ${tokenValid}`) return json({ message: 'Invalid OAuth token' }, 401);
    if (url.includes('/helix/streams/followed')) return json({ data: [
      { user_id: '1', user_login: 'big', user_name: 'Big', title: 't', game_name: 'G', viewer_count: 5000, started_at: 'x', thumbnail_url: 'https://static-cdn.jtvnw.net/x-{width}x{height}.jpg' },
      { user_id: '2', user_login: 'small', user_name: 'Small', viewer_count: 12 }, { user_id: '3', user_login: 'BAD LOGIN', viewer_count: 1 } ], pagination: {} });
    if (url.includes('/helix/channels/followed')) return json({ data: [{ broadcaster_id: '1', broadcaster_login: 'big', broadcaster_name: 'Big' }, { broadcaster_id: '7', broadcaster_login: 'offline', broadcaster_name: 'Offline' }], pagination: {} });
    return json({}, 404);
  };
  return { f, calls, approve: () => { approved = true; }, expire: () => { tokenValid = 'rotated'; } };
}

test('twitch: device-code sign-in (no password, no secret), live list, token refresh, disconnect', async () => {
  const tw = fakeTwitch(); const secrets = memorySecretStore();
  const c = new TwitchClient(tw.f as any, secrets, () => 'abcdefghij1234');
  const start = await c.startSignIn();
  assert.equal(start.userCode, 'ABCD-1234');
  assert.ok(!tw.calls.some(x => /client_secret/.test(x.init.body ?? '')), 'no client secret is ever sent');
  assert.equal(await c.pollSignIn(), 'pending');
  tw.approve(); assert.equal(await c.pollSignIn(), 'connected');
  assert.deepEqual(await c.status(), { configured: true, connected: true, login: 'me', pending: null });
  const live = await c.followedLive();
  assert.deepEqual(live.map(s => s.login), ['big', 'small']);
  assert.equal(live[0]!.thumbnail, 'https://static-cdn.jtvnw.net/x-440x248.jpg');
  tw.expire(); // Twitch rotates the token: client refreshes once and retries
  assert.equal((await c.followedLive()).length, 2);
  await c.disconnect(); assert.equal((await c.status()).connected, false); assert.equal(await secrets.get('twitch'), null);
});

test('twitch: missing client id gives a clear message', async () => {
  const c = new TwitchClient(fakeTwitch().f as any, memorySecretStore(), () => null);
  await assert.rejects(c.startSignIn(), /Client ID/);
});

test('streams: starred first, then viewers most/least; starred offline channels listed; watch time recorded', async () => {
  const tw = fakeTwitch(); tw.approve();
  const app = new AppService(openDatabase(':memory:'), { fetch: tw.f as any, secrets: memorySecretStore(), env: { ALLOAD_TWITCH_CLIENT_ID: 'abcdefghij1234' } });
  assert.equal((await app.streams()).connected, false);
  await app.twitch.startSignIn(); await app.twitch.pollSignIn();
  app.setStreamStar({ channelId: '2', login: 'small', name: 'Small' }, true);
  app.setStreamStar({ channelId: '7', login: 'offline', name: 'Offline' }, true);
  let s = await app.streams('most', true);
  assert.deepEqual(s.live.map(x => [x.login, x.starred]), [['small', true], ['big', false]]);
  assert.deepEqual(s.starredOffline.map(x => x.login), ['offline']);
  app.setStreamStar({ channelId: '2', login: 'small', name: 'Small' }, false);
  s = await app.streams('least'); assert.deepEqual(s.live.map(x => x.login), ['small', 'big']);
  s = await app.streams('most'); assert.deepEqual(s.live.map(x => x.login), ['big', 'small']);
  app.recordWatch('big', 30); app.recordWatch('big', 30);
  assert.equal(app.homeSummary().streamSeconds, 60);
  assert.throws(() => app.recordWatch('big', 5000), /slices/);
  assert.throws(() => app.setStreamStar({ channelId: 'x', login: 'a', name: 'a' }, true), /Unknown/);
  assert.deepEqual(sortStreams([{ starred: false, viewers: 1, name: 'a' }, { starred: false, viewers: 9, name: 'b' }], 'least').map(x => x.viewers), [1, 9]);
});

// ---------- downloads ----------
const servers: Server[] = [];
after(() => servers.forEach(s => s.close()));
const BIG = Buffer.alloc(300_000, 7);
async function fileServer(opts: { ranges?: boolean; slow?: boolean } = {}) {
  const srv = createServer((req, res) => {
    if (req.url === '/redirect') { res.writeHead(302, { location: '/file.bin' }); return res.end(); }
    if (req.url === '/missing') { res.writeHead(404); return res.end(); }
    if (req.url === '/named') { res.writeHead(200, { 'content-length': '3', 'content-disposition': "attachment; filename=\"..\\\\evil.exe\"; filename*=UTF-8''Hra%20%C5%99%C3%ADzen%C3%AD.zip" }); return res.end('abc'); }
    const m = /bytes=(\d+)-/.exec(req.headers.range ?? '');
    const start = opts.ranges && m ? Number(m[1]) : 0;
    const body = BIG.subarray(start);
    res.writeHead(start ? 206 : 200, { 'content-length': String(body.length), ...(opts.ranges ? { 'accept-ranges': 'bytes' } : {}), ...(start ? { 'content-range': `bytes ${start}-${BIG.length - 1}/${BIG.length}` } : {}) });
    if (!opts.slow) return res.end(body);
    let i = 0; const t = setInterval(() => { if (i >= body.length || res.destroyed) { clearInterval(t); return res.end(); } res.write(body.subarray(i, i + 20_000)); i += 20_000; }, 15);
    res.on('close', () => clearInterval(t));
  });
  servers.push(srv); await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(srv.address() as any).port}`;
}
const mkApp = () => { const dir = mkdtempSync(join(tmpdir(), 'dl-')); const app = new AppService(openDatabase(':memory:'), {}); app.setDownloadDir(dir); return { app, dir }; };

test('file names: safe on every OS, Content-Disposition (RFC 6266) wins, no folder parts', () => {
  assert.equal(safeFileName('a<b>:c"/\\|?*.txt'), 'a_b__c______.txt');
  assert.equal(safeFileName('CON.txt'), '_CON.txt'); assert.equal(safeFileName(' ... '), null);
  assert.equal(fileNameFor('https://x.y/a/b/setup%20v2.exe?x=1', null), 'setup v2.exe');
  assert.equal(fileNameFor('https://x.y/', 'attachment; filename="../../etc/passwd"'), 'passwd');
  assert.throws(() => validateDownloadUrl('file:///etc/passwd'), /Only http/); assert.throws(() => validateDownloadUrl('ftp://x'), /Only http/);
  assert.throws(() => validateDownloadUrl('https://u:p@x.y/'), /user name/);
});

test('downloads: completes via redirect, never overwrites, uses the server name, reports errors', async () => {
  const base = await fileServer(); const { app, dir } = mkApp();
  writeFileSync(join(dir, 'file.bin'), 'existing');
  const a = app.downloads.add(base + '/redirect'); const b = app.downloads.add(base + '/named'); const c = app.downloads.add(base + '/missing');
  await app.downloads.idle();
  const d = (id: number) => app.downloads.get(id)!;
  assert.equal(d(a).status, 'completed'); assert.equal(d(a).fileName, 'file (1).bin');
  assert.equal(readFileSync(join(dir, 'file.bin'), 'utf8'), 'existing', 'existing file untouched');
  assert.equal(readFileSync(join(dir, 'file (1).bin')).length, BIG.length);
  assert.equal(d(b).fileName, 'Hra řízení.zip');
  assert.equal(d(c).status, 'failed'); assert.match(d(c).error!, /404/);
  assert.ok(!readdirSync(dir).some(f => f.endsWith('.part')), 'no .part files left');
});

test('downloads: pause and resume with HTTP Range continues where it stopped; cancel removes the partial file', async () => {
  const base = await fileServer({ ranges: true, slow: true }); const { app, dir } = mkApp();
  const id = app.downloads.add(base + '/data.bin');
  await new Promise(r => setTimeout(r, 60));
  app.downloads.pause(id); await app.downloads.idle();
  const paused = app.downloads.get(id)!;
  assert.equal(paused.status, 'paused'); assert.ok(paused.receivedBytes > 0 && paused.receivedBytes < BIG.length, `got ${paused.receivedBytes}`);
  app.downloads.resume(id); await app.downloads.idle();
  const done = app.downloads.get(id)!;
  assert.equal(done.status, 'completed'); assert.ok(readFileSync(done.path).equals(BIG), 'resumed file is byte-identical');

  const id2 = app.downloads.add(base + '/data.bin');
  await new Promise(r => setTimeout(r, 40));
  app.downloads.cancel(id2); await app.downloads.idle();
  assert.equal(app.downloads.get(id2)!.status, 'canceled');
  assert.ok(!readdirSync(dir).some(f => f.endsWith('.part')));
  app.downloads.remove(id, false); assert.ok(existsSync(done.path), 'removing the entry keeps the file');
});

test('downloads: without Range support a paused download restarts cleanly', async () => {
  const base = await fileServer({ slow: true }); const { app } = mkApp();
  const id = app.downloads.add(base + '/x.bin');
  await new Promise(r => setTimeout(r, 50)); app.downloads.pause(id); await app.downloads.idle();
  assert.equal(app.downloads.get(id)!.receivedBytes, 0);
  app.downloads.resume(id); await app.downloads.idle();
  assert.ok(readFileSync(app.downloads.get(id)!.path).equals(BIG));
});
