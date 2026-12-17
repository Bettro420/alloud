import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import { openDatabase } from '../src/core/database/db.ts';
import { AppService, DEFAULT_UPDATE_URL } from '../src/core/services/app.ts';
import { buildRelease, canonical, signManifest } from '../src/core/services/release.ts';
import { isNewer, validateUpdateUrl } from '../src/core/services/updater.ts';

const keys = () => { const k = generateKeyPairSync('ed25519'); return { priv: k.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, pub: k.publicKey.export({ type: 'spki', format: 'pem' }) as string }; };
const KEY = keys(), OTHER = keys();
const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));
const put = (root: string, rel: string, text: string) => { const f = join(root, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
const pkg = (v: string) => JSON.stringify({ name: 'alload', version: v });

/** A fake installed app (v0.1.0) and a fake newer source tree (v0.2.0). */
function makeApp(version: string, tag: string) {
  const root = tmp('app-');
  put(root, 'package.json', pkg(version)); put(root, 'src/core/a.ts', `export const a = '${tag}';`);
  put(root, 'src/server/s.ts', `export const s = '${tag}';`); put(root, 'dist/ui/app.js', `/*${tag}*/`); put(root, 'dist/ui/index.html', `<html>${tag}</html>`);
  return root;
}

// Static file server for a release folder.
const servers: ReturnType<typeof createServer>[] = [];
async function host(dir: string): Promise<string> {
  const srv = createServer((req, res) => {
    const f = join(dir, normalize(decodeURIComponent(new URL(req.url!, 'http://x').pathname)));
    if (!f.startsWith(dir) || !existsSync(f)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200); res.end(readFileSync(f));
  });
  servers.push(srv);
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
}
after(() => servers.forEach(s => s.close()));

function appFor(root: string, pub = KEY.pub) {
  const dataDir = tmp('data-');
  const svc = new AppService(openDatabase(':memory:'), { root, dataDir, updatePublicKeyPem: pub });
  return { svc, dataDir };
}
async function release(version: string, tag: string, priv = KEY.priv) {
  const src = makeApp(version, tag); const out = tmp('rel-');
  buildRelease(src, out, priv, `notes for ${version}`);
  return { out, url: await host(out) };
}

test('end to end: check, install, files replaced, backup kept, staleness detected', async () => {
  const root = makeApp('0.1.0', 'old');
  const { svc, dataDir } = appFor(root);
  const rel = await release('0.2.0', 'new');
  svc.setUpdateUrl(rel.url);
  assert.equal(svc.buildInfo().loadedServer, svc.buildInfo().diskServer);
  const st = await svc.checkUpdate();
  assert.deepEqual([st.available, st.availableVersion, st.notes, st.error], [true, '0.2.0', 'notes for 0.2.0', null]);
  const uiBefore = svc.buildInfo().diskUi;
  const r = await svc.installUpdate();
  assert.equal(r.ok, true); assert.ok(r.changed >= 4, `changed ${r.changed}`);
  assert.equal(readFileSync(join(root, 'src/core/a.ts'), 'utf8'), "export const a = 'new';");
  assert.equal(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version, '0.2.0');
  assert.equal(readFileSync(join(dataDir, 'update-backup/0.1.0/src/core/a.ts'), 'utf8'), "export const a = 'old';");
  const bi = svc.buildInfo();
  assert.notEqual(bi.loadedServer, bi.diskServer, 'running code is now older than disk -> restart needed');
  assert.notEqual(bi.diskUi, uiBefore, 'UI on disk changed -> page should reload');
  assert.equal((await svc.checkUpdate()).available, false);
  assert.match((await svc.installUpdate()).message, /newest/);
});

test('an update signed with the wrong key is rejected and nothing changes', async () => {
  const root = makeApp('0.1.0', 'old'); const { svc } = appFor(root);
  const rel = await release('0.2.0', 'evil', OTHER.priv);
  svc.setUpdateUrl(rel.url);
  assert.match((await svc.checkUpdate()).error!, /NOT signed/);
  const r = await svc.installUpdate();
  assert.equal(r.ok, false); assert.match(r.message, /NOT signed/);
  assert.equal(readFileSync(join(root, 'src/core/a.ts'), 'utf8'), "export const a = 'old';");
});

test('a tampered file fails its hash check and nothing is installed', async () => {
  const root = makeApp('0.1.0', 'old'); const { svc } = appFor(root);
  const rel = await release('0.2.0', 'new');
  writeFileSync(join(rel.out, 'files/src/server/s.ts'), "export const s = 'TAMPERED';");
  svc.setUpdateUrl(rel.url);
  const r = await svc.installUpdate();
  assert.equal(r.ok, false); assert.match(r.message, /failed verification/);
  for (const [f, want] of [['src/core/a.ts', "export const a = 'old';"], ['src/server/s.ts', "export const s = 'old';"]] as const) assert.equal(readFileSync(join(root, f), 'utf8'), want);
});

test('manifest paths outside the allowed set (traversal, other folders) are refused even when correctly signed', async () => {
  for (const bad of ['../evil.ts', 'src/core/../../x.ts', 'scripts/run.mjs', '/etc/passwd', 'src/core/x.sh']) {
    const out = tmp('rel-'); mkdirSync(out, { recursive: true });
    const base = { version: '0.2.0', notes: '', files: [{ path: bad, sha256: 'a'.repeat(64), size: 1 }] };
    writeFileSync(join(out, 'manifest.json'), JSON.stringify({ ...base, signature: signManifest(base, KEY.priv) }));
    const root = makeApp('0.1.0', 'old'); const { svc } = appFor(root);
    svc.setUpdateUrl(await host(out));
    const st = await svc.checkUpdate();
    assert.match(st.error!, /not allowed/, bad);
  }
});

test('a failure half-way through installing rolls everything back', async () => {
  const root = makeApp('0.1.0', 'old'); const { svc } = appFor(root);
  put(root, 'src/core/sub', 'I am a file, so src/core/sub/c.ts cannot be created'); // blocks the last file
  const src = makeApp('0.2.0', 'new'); put(src, 'src/core/sub/c.ts', 'export const c = 1;');
  const out = tmp('rel-'); buildRelease(src, out, KEY.priv);
  svc.setUpdateUrl(await host(out));
  const r = await svc.installUpdate();
  assert.equal(r.ok, false); assert.match(r.message, /rolled back/);
  assert.equal(readFileSync(join(root, 'src/core/a.ts'), 'utf8'), "export const a = 'old';");
  assert.equal(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version, '0.1.0');
  assert.equal(readFileSync(join(root, 'dist/ui/app.js'), 'utf8'), '/*old*/');
});

test('older or equal versions are never offered', async () => {
  const root = makeApp('0.1.0', 'old'); const { svc } = appFor(root);
  const rel = await release('0.0.9', 'older'); svc.setUpdateUrl(rel.url);
  assert.equal((await svc.checkUpdate()).available, false);
  assert.ok(isNewer('0.10.0', '0.9.9') && !isNewer('0.1.0', '0.1.0') && !isNewer('0.1.0', '1.0.0'));
});

test('update address validation and persistence; unreachable server is reported, not fatal', async () => {
  assert.throws(() => validateUpdateUrl('http://example.com/x'), /https/);
  assert.throws(() => validateUpdateUrl('https://user:pw@example.com/x'), /user name/);
  assert.throws(() => validateUpdateUrl('not a url'), /valid URL/);
  assert.equal(validateUpdateUrl('https://example.com/app/updates/?x=1#y'), 'https://example.com/app/updates');
  const root = makeApp('0.1.0', 'old'); const { svc } = appFor(root);
  assert.equal(svc.updateUrl(), DEFAULT_UPDATE_URL, 'official channel is used until the user sets another');
  svc.setUpdateUrl('http://127.0.0.1:1/updates');
  assert.equal(svc.updateUrl(), 'http://127.0.0.1:1/updates');
  const st = await svc.checkUpdate();
  assert.match(st.error!, /Could not check/); assert.equal(st.available, false);
  assert.equal(svc.setUpdateUrl('  '), null); assert.equal(svc.updateUrl(), DEFAULT_UPDATE_URL);
});

test('signature covers version, notes and file list', () => {
  const m = { version: '0.2.0', notes: 'n', files: [{ path: 'package.json', sha256: 'b'.repeat(64), size: 3 }] };
  const sig = signManifest(m, KEY.priv);
  assert.ok(canonical(m).includes('0.2.0'));
  assert.notEqual(sig, signManifest({ ...m, notes: 'changed' }, KEY.priv));
});
