import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import type { AppService } from '../core/services/app.ts';
import type { LibraryQuery, PlatformId } from '../core/types.ts';
import { ADAPTERS } from '../core/integrations/registry.ts';
import { log } from '../core/services/log.ts';
import { findSteamArt, readArt, type SteamArtKind } from '../core/services/steamcache.ts';
import { steamRoots } from '../core/integrations/steam.ts';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon',
};

class HttpError extends Error {
  status: number;
  constructor(status: number, msg: string) { super(msg); this.status = status; }
}

export interface ServerOptions { app: AppService; uiDir: string; dataDir: string; port?: number; onRestart?: () => void }

export function createAppServer(opts: ServerOptions): { server: Server; token: string; start(port?: number): Promise<number> } {
  const { app, uiDir, dataDir } = opts;
  const startedAt = new Date().toISOString();
  const token = randomBytes(24).toString('hex');
  let boundPort = 0;

  const send = (res: ServerResponse, status: number, body: unknown) => {
    const data = JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(data);
  };

  const readJson = (req: IncomingMessage): Promise<any> => new Promise((resolve, reject) => {
    const chunks: Buffer[] = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > 1_000_000) { reject(new HttpError(413, 'Body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new HttpError(400, 'Invalid JSON')); } });
    req.on('error', reject);
  });

  const checkAuth = (req: IncomingMessage) => {
    const host = req.headers.host ?? '';
    if (host !== `127.0.0.1:${boundPort}` && host !== `localhost:${boundPort}`) throw new HttpError(403, 'Bad host');
    const origin = req.headers.origin;
    if (origin && origin !== `http://${host}`) throw new HttpError(403, 'Cross-origin request blocked');
    const given = Buffer.from(String(req.headers['x-alload-token'] ?? ''));
    const want = Buffer.from(token);
    if (given.length !== want.length || !timingSafeEqual(given, want)) throw new HttpError(401, 'Missing or invalid token');
  };

  const int = (s: string | undefined, what: string) => {
    const n = Number(s); if (!Number.isInteger(n) || n < 0) throw new HttpError(400, `Invalid ${what}`); return n;
  };
  const platformId = (s: unknown): PlatformId => {
    if (typeof s !== 'string' || !(s in ADAPTERS)) throw new HttpError(400, 'Unknown platform'); return s as PlatformId;
  };

  async function api(req: IncomingMessage, res: ServerResponse, url: URL) {
    checkAuth(req);
    const m = req.method ?? 'GET';
    const p = url.pathname.replace(/^\/api/, '').split('/').filter(Boolean);
    const q = url.searchParams;

    if (p[0] === 'meta' && m === 'GET') {
      return send(res, 200, { version: app.buildInfo().version, build: app.buildInfo(), demo: app.isDemo(), genres: app.library.genres(), collections: app.library.listCollections(), dataDir });
    }
    if (p[0] === 'games') {
      if (p.length === 1 && m === 'GET') {
        const query: LibraryQuery = {
          search: q.get('search') ?? undefined, platform: q.get('platform') ? platformId(q.get('platform')) : undefined,
          genre: q.get('genre') ?? undefined,
          installed: (q.get('installed') as LibraryQuery['installed']) ?? undefined,
          favorite: q.get('favorite') === '1' ? true : undefined,
          collectionId: q.get('collection') ? int(q.get('collection')!, 'collection') : undefined,
          sort: (q.get('sort') as LibraryQuery['sort']) ?? undefined, dir: (q.get('dir') as LibraryQuery['dir']) ?? undefined,
          hidden: q.get('hidden') === 'only' ? 'only' : undefined,
        };
        return send(res, 200, app.listGames(query));
      }
      if (p.length === 1 && m === 'POST') {
        const b = await readJson(req);
        try { return send(res, 201, { id: app.addManualGame(b) }); } catch (e) { throw new HttpError(400, (e as Error).message); }
      }
      const id = int(p[1], 'game id');
      if (p.length === 2 && m === 'GET') {
        const g = app.library.getGame(id); if (!g) throw new HttpError(404, 'Game not found'); return send(res, 200, g);
      }
      if (p.length === 2 && m === 'PATCH') {
        const b = await readJson(req);
        try {
          if (typeof b.hidden === 'boolean') app.library.setHidden(id, b.hidden);
          app.library.updateUserData(id, { favorite: b.favorite, userRating: b.userRating, notes: b.notes, completion: b.completion });
        }
        catch (e) { throw new HttpError(400, (e as Error).message); }
        return send(res, 200, app.library.getGame(id));
      }
      if (p.length === 2 && m === 'DELETE') {
        if (q.get('confirm') !== '1') throw new HttpError(400, 'Deleting requires explicit confirmation (confirm=1).');
        app.library.deleteGame(id); return send(res, 200, { ok: true }); // removes Alload's entry only, never game files
      }
      if (p.length === 2 && m === 'PUT') {
        const b = await readJson(req);
        try { app.updateGame(id, { title: b.title, developer: b.developer, publisher: b.publisher, releaseDate: b.releaseDate, genres: b.genres, description: b.description, coverUrl: b.coverUrl, officialUrl: b.officialUrl }); }
        catch (e) { throw new HttpError(400, (e as Error).message); }
        return send(res, 200, app.library.getGame(id));
      }
      if (p[2] === 'stores' && p[3]) {
        const plat = platformId(p[3]);
        try {
          if (m === 'PUT') { const b = await readJson(req); app.setOwnership(id, plat, { externalId: b.externalId, executable: b.executable, installPath: b.installPath }); }
          else if (m === 'DELETE') { if (q.get('confirm') !== '1') throw new Error('Removing a store requires confirmation (confirm=1).'); app.removeOwnership(id, plat); }
          else throw new HttpError(404, 'Not found');
        } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, (e as Error).message); }
        return send(res, 200, app.library.getGame(id));
      }
      if (p[2] === 'measure' && m === 'POST') {
        const b = await readJson(req);
        try { return send(res, 200, { bytes: await app.measureInstall(id, platformId(b.platform)) }); } catch (e) { throw new HttpError(400, (e as Error).message); }
      }
      if (p[2] === 'reviews' && p[3] === 'refresh' && m === 'POST') {
        const b = await readJson(req);
        try { return send(res, 200, await app.refreshReviews(id, b.force === true)); } catch (e) { throw new HttpError(404, (e as Error).message); }
      }
      if (p[2] === 'launch' && m === 'POST') {
        const b = await readJson(req);
        return send(res, 200, await app.launch(id, b.platform ? platformId(b.platform) : undefined));
      }
    }
    if (p[0] === 'collections') {
      if (p.length === 1 && m === 'GET') return send(res, 200, app.library.listCollections());
      if (p.length === 1 && m === 'POST') {
        const b = await readJson(req);
        try { return send(res, 201, { id: app.library.createCollection(String(b.name ?? '')) }); } catch (e) { throw new HttpError(400, (e as Error).message); }
      }
      const cid = int(p[1], 'collection id');
      if (p.length === 2 && m === 'DELETE') { app.library.deleteCollection(cid); return send(res, 200, { ok: true }); }
      if (p[2] === 'games' && (m === 'PUT' || m === 'DELETE')) {
        app.library.setInCollection(cid, int(p[3], 'game id'), m === 'PUT'); return send(res, 200, { ok: true });
      }
    }
    if (p[0] === 'home' && m === 'GET') return send(res, 200, app.homeSummary());
    if (p[0] === 'news' && m === 'GET') return send(res, 200, await app.news());
    if (p[0] === 'tracking') {
      if (m === 'PUT') { const b = await readJson(req); app.setTracking(b.enabled === true); }
      return send(res, 200, { enabled: app.trackingEnabled(), error: app.tracker.lastError });
    }
    if (p[0] === 'streams') {
      const bad = (e: unknown) => new HttpError(400, (e as Error).message);
      if (p.length === 1 && m === 'GET') return send(res, 200, await app.streams(q.get('order') === 'least' ? 'least' : 'most', q.get('fresh') === '1'));
      if (p[1] === 'star' && m === 'POST') { const b = await readJson(req); try { app.setStreamStar({ channelId: String(b.channelId ?? ''), login: String(b.login ?? ''), name: String(b.name ?? '') }, b.starred === true); } catch (e) { throw bad(e); } return send(res, 200, { ok: true }); }
      if (p[1] === 'followed' && m === 'GET') { try { return send(res, 200, await app.twitch.followedChannels()); } catch (e) { throw bad(e); } }
      if (p[1] === 'watch' && m === 'POST') { const b = await readJson(req); try { app.recordWatch(String(b.channel ?? ''), Number(b.seconds)); } catch (e) { throw bad(e); } return send(res, 200, { ok: true }); }
    }
    if (p[0] === 'twitch') {
      const bad = (e: unknown) => new HttpError(400, (e as Error).message);
      if (p.length === 1 && m === 'GET') return send(res, 200, { ...(await app.twitch.status()), clientId: app.twitchClientId(), tokenStorage: app.secrets.kind });
      if (p[1] === 'client-id' && m === 'PUT') { const b = await readJson(req); try { app.setTwitchClientId(String(b.clientId ?? '')); } catch (e) { throw bad(e); } return send(res, 200, { ok: true }); }
      if (p[1] === 'connect' && m === 'POST') { try { return send(res, 200, await app.twitch.startSignIn()); } catch (e) { throw bad(e); } }
      if (p[1] === 'poll' && m === 'POST') { try { return send(res, 200, { state: await app.twitch.pollSignIn() }); } catch (e) { throw bad(e); } }
      if (p[1] === 'disconnect' && m === 'POST') { await app.twitch.disconnect(); return send(res, 200, { ok: true }); }
    }
    if (p[0] === 'downloads') {
      const bad = (e: unknown) => new HttpError(400, (e as Error).message);
      if (p.length === 1 && m === 'GET') return send(res, 200, { dir: app.downloadDir(), items: app.downloads.list() });
      if (p.length === 1 && m === 'POST') { const b = await readJson(req); try { return send(res, 201, { id: app.downloads.add(String(b.url ?? ''), b.fileName ? String(b.fileName) : undefined) }); } catch (e) { throw bad(e); } }
      if (p[1] === 'dir' && m === 'PUT') { const b = await readJson(req); try { app.setDownloadDir(String(b.dir ?? '')); } catch (e) { throw bad(e); } return send(res, 200, { dir: app.downloadDir() }); }
      if (p[1] === 'clear' && m === 'POST') return send(res, 200, { removed: app.downloads.clearFinished() });
      const did = int(p[1], 'download id');
      if (!app.downloads.get(did)) throw new HttpError(404, 'Download not found');
      if (p.length === 3 && m === 'POST') {
        if (p[2] === 'pause') app.downloads.pause(did);
        else if (p[2] === 'resume') app.downloads.resume(did);
        else if (p[2] === 'cancel') app.downloads.cancel(did);
        else if (p[2] === 'reveal') return send(res, 200, await app.revealDownload(did));
        else throw new HttpError(404, 'Not found');
        return send(res, 200, app.downloads.get(did));
      }
      if (p.length === 2 && m === 'DELETE') {
        const del = q.get('deleteFile') === '1';
        if (del && q.get('confirm') !== '1') throw new HttpError(400, 'Deleting the file requires explicit confirmation (confirm=1).');
        app.downloads.remove(did, del); return send(res, 200, { ok: true });
      }
    }
    if (p[0] === 'store-accounts') {
      const bad = (e: unknown) => new HttpError(400, (e as Error).message);
      if (p.length === 1 && m === 'GET') return send(res, 200, app.listStoreAccounts());
      if (p.length === 1 && m === 'POST') { const b = await readJson(req); try { return send(res, 201, { id: app.addStoreAccount(String(b.platform ?? ''), String(b.name ?? ''), String(b.login ?? '')) }); } catch (e) { throw bad(e); } }
      if (p.length === 2 && m === 'DELETE') { try { app.removeStoreAccount(int(p[1], 'account id')); } catch (e) { throw bad(e); } return send(res, 200, { ok: true }); }
    }
    if (p[0] === 'drives' && m === 'GET') return send(res, 200, app.drives());
    if (p[0] === 'templates') {
      const bad = (e: unknown) => new HttpError(400, (e as Error).message);
      if (p.length === 1 && m === 'GET') return send(res, 200, app.listTemplates());
      if (p.length === 1 && m === 'POST') { const b = await readJson(req); try { return send(res, 201, { id: app.saveTemplate(b) }); } catch (e) { throw bad(e); } }
      const tid = int(p[1], 'template id');
      if (p.length === 2 && m === 'PUT') { const b = await readJson(req); try { return send(res, 200, { id: app.saveTemplate({ ...b, id: tid }) }); } catch (e) { throw bad(e); } }
      if (p.length === 2 && m === 'DELETE') { app.deleteTemplate(tid); return send(res, 200, { ok: true }); }
      if (p[2] === 'plan' && m === 'GET') { try { return send(res, 200, app.templatePlan(tid)); } catch (e) { throw new HttpError(404, (e as Error).message); } }
      if (p[2] === 'install' && m === 'POST') {
        const b = await readJson(req);
        const plan = app.templatePlan(tid);
        const g = plan.games.find(x => x.gameId === Number(b.gameId));
        if (!g) throw new HttpError(400, 'That game is not in this template.');
        try { const job = app.requestJob(g.gameId, plan.template.platform as any, 'install'); return send(res, 201, await app.startJob(job.id)); }
        catch (e) { throw new HttpError(409, (e as Error).message); }
      }
    }
    if (p[0] === 'steam-account') {
      if (m === 'GET') return send(res, 200, app.steamAccountInfo());
      if (m === 'PUT') { const b = await readJson(req); try { app.setSteamAccountMode(String(b.mode ?? '')); } catch (e) { throw new HttpError(400, (e as Error).message); } return send(res, 200, app.steamAccountInfo()); }
    }
    if (p[0] === 'platforms' && p[1] === 'sync-all' && m === 'POST') return send(res, 200, await app.syncAll());
    if (p[0] === 'platforms') {
      if (p.length === 1 && m === 'GET') return send(res, 200, app.listPlatforms());
      if (p[2] === 'open' && m === 'POST') return send(res, 200, await app.openLauncher(platformId(p[1])));
      if (p[1] === 'steam' && p[2] === 'import' && m === 'POST') {
        const b = await readJson(req);
        if (typeof b.steamId === 'string' && b.steamId.trim()) app.setSetting('steam_id', b.steamId.trim());
        return send(res, 200, await app.importSteamOwned());
      }
      if (p[2] === 'sync' && m === 'POST') return send(res, 200, await app.syncPlatform(platformId(p[1])));
    }
    if (p[0] === 'updates' && m === 'GET') return send(res, 200, app.pendingUpdates());
    if (p[0] === 'jobs') {
      if (p.length === 1 && m === 'GET') return send(res, 200, app.listJobs());
      if (p.length === 1 && m === 'POST') {
        const b = await readJson(req);
        if (b.kind !== 'install' && b.kind !== 'update') throw new HttpError(400, 'kind must be install or update');
        try { const job = app.requestJob(Number(b.gameId), platformId(b.platform), b.kind); return send(res, 201, await app.startJob(job.id)); }
        catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(409, (e as Error).message); }
      }
      const jid = int(p[1], 'job id');
      try {
        if (p[2] === 'cancel' && m === 'POST') return send(res, 200, app.cancelJob(jid));
        if (p[2] === 'complete' && m === 'POST') return send(res, 200, app.markJobCompletedByUser(jid));
      } catch (e) { throw new HttpError(409, (e as Error).message); }
    }
    if (p[0] === 'update') {
      if (p.length === 1 && m === 'GET') return send(res, 200, app.updateState());
      if (p[1] === 'url' && m === 'PUT') {
        const b = await readJson(req);
        try { return send(res, 200, { url: app.setUpdateUrl(String(b.url ?? '')) }); } catch (e) { throw new HttpError(400, (e as Error).message); }
      }
      if (p[1] === 'check' && m === 'POST') return send(res, 200, await app.checkUpdate());
      if (p[1] === 'install' && m === 'POST') return send(res, 200, await app.installUpdate());
    }
    if (p[0] === 'restart' && m === 'POST') {
      if (!opts.onRestart) throw new HttpError(409, 'Alload was not started by its launcher, so it cannot restart itself. Close it and start it again.');
      send(res, 200, { ok: true }); setTimeout(opts.onRestart, 250); return;
    }
    if (p[0] === 'storage' && m === 'GET') return send(res, 200, app.storage());
    if (p[0] === 'open-folder' && m === 'POST') { const b = await readJson(req); return send(res, 200, await app.openFolder(String(b.path ?? ''))); }
    if (p[0] === 'demo' && m === 'POST') {
      const b = await readJson(req);
      if (b.enabled) { return send(res, 200, { demo: true, added: app.enableDemo() }); }
      app.disableDemo(); return send(res, 200, { demo: false });
    }
    if (p[0] === 'import' && m === 'POST') {
      const b = await readJson(req);
      try { return send(res, 200, app.importLibrary(b)); } catch (e) { throw new HttpError(400, (e as Error).message); }
    }
    if (p[0] === 'export' && m === 'GET') return send(res, 200, app.exportLibrary());
    if (p[0] === 'backup' && m === 'POST') {
      const file = join(dataDir, 'backups', `alload-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`);
      app.backup(file); return send(res, 200, { ok: true, file });
    }
    throw new HttpError(404, 'Not found');
  }

  async function serveStatic(res: ServerResponse, pathname: string) {
    const rel = normalize(decodeURIComponent(pathname === '/' ? '/index.html' : pathname)).replace(/^([/\\])+/, '');
    const full = join(uiDir, rel);
    if (!full.startsWith(uiDir + sep)) throw new HttpError(403, 'Forbidden');
    try {
      let body: Buffer | string = await readFile(full);
      if (rel === 'index.html') body = body.toString('utf8').replace('__ALLOAD_TOKEN__', token).replace('__ALLOAD_UI_ID__', app.uiId());
      res.writeHead(200, { 'content-type': MIME[extname(full)] ?? 'application/octet-stream', 'cache-control': 'no-store',
        'content-security-policy': "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; connect-src 'self' https://firestore.googleapis.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com; frame-src https://player.twitch.tv; frame-ancestors 'none'" });
      res.end(body);
    } catch { throw new HttpError(404, 'Not found'); }
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname === '/health') return send(res, 200, { app: 'alload', version: app.buildInfo().version, startedAt });
      const art = url.pathname.match(/^\/art\/steam\/(\d{1,10})\/(cover|hero|header)$/);
      if (art) {
        // Game artwork the Steam client already cached on this PC. No token (an <img> cannot send one), but the Host check still applies and only these fixed shapes are served.
        const host = req.headers.host ?? '';
        if (host !== `127.0.0.1:${boundPort}` && host !== `localhost:${boundPort}`) throw new HttpError(403, 'Bad host');
        let data: Buffer | null = null;
        for (const root of steamRoots(app.adapterOptions())) { const f = findSteamArt(root, art[1]!, art[2] as SteamArtKind); if (f) { data = readArt(f); if (data) break; } }
        if (!data) throw new HttpError(404, 'No local artwork');
        res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff' });
        return void res.end(data);
      }
      if (url.pathname.startsWith('/api/')) await api(req, res, url); else await serveStatic(res, url.pathname);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) log.error('request failed', { path: req.url, error: (e as Error).message });
      if (!res.headersSent) send(res, status, { error: status === 500 ? 'Internal error' : (e as Error).message });
    }
  });

  return {
    server, token,
    start: (port = opts.port ?? 0) => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => { server.off('error', reject); boundPort = (server.address() as { port: number }).port; resolve(boundPort); });
    }),
  };
}
