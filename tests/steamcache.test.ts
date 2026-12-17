import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findSteamArt, jpegSize } from '../src/core/services/steamcache.ts';

/** Smallest byte sequence our parser needs: SOI + a baseline SOF0 header with the given size. */
const jpeg = (w: number, h: number) => Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
function put(root: string, rel: string, data: Buffer) { const f = join(root, 'appcache', 'librarycache', rel); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, data); }

test('jpegSize reads dimensions and rejects non-JPEG', () => {
  const d = mkdtempSync(join(tmpdir(), 'jp-')); writeFileSync(join(d, 'a.jpg'), jpeg(1920, 620)); writeFileSync(join(d, 'b.jpg'), 'nope');
  assert.deepEqual(jpegSize(join(d, 'a.jpg')), { w: 1920, h: 620 }); assert.equal(jpegSize(join(d, 'b.jpg')), null); assert.equal(jpegSize(join(d, 'missing.jpg')), null);
});

test('Steam library cache: named files, hash sub-folders, shape-based hash files, blur ignored, bad ids rejected', () => {
  const root = mkdtempSync(join(tmpdir(), 'steam-'));
  put(root, '10/library_600x900.jpg', jpeg(300, 450));
  put(root, '10/aaa/library_hero.jpg', jpeg(1920, 620)); put(root, '10/aaa/library_hero_blur.jpg', jpeg(1920, 620)); put(root, '10/bbb/library_header.jpg', jpeg(460, 215));
  put(root, '20/hash1.jpg', jpeg(32, 32)); put(root, '20/hash2.jpg', jpeg(600, 900)); put(root, '20/hash3.jpg', jpeg(1920, 620)); put(root, '20/hash4.jpg', jpeg(460, 215));
  put(root, '30/icon.jpg', jpeg(32, 32)); put(root, '30/hash.jpg', jpeg(1000, 1000));
  assert.match(findSteamArt(root, '10', 'cover')!, /library_600x900\.jpg$/);
  assert.match(findSteamArt(root, '10', 'hero')!, /library_hero\.jpg$/);
  assert.match(findSteamArt(root, '10', 'header')!, /library_header\.jpg$/);
  assert.match(findSteamArt(root, '20', 'cover')!, /hash2\.jpg$/);
  assert.match(findSteamArt(root, '20', 'hero')!, /hash3\.jpg$/);
  assert.match(findSteamArt(root, '20', 'header')!, /hash4\.jpg$/);
  assert.match(findSteamArt(root, '30', 'cover')!, /hash\.jpg$/, 'large square image is the last-resort cover');
  assert.equal(findSteamArt(root, '30', 'hero'), null);
  assert.equal(findSteamArt(root, '999', 'cover'), null);
  assert.equal(findSteamArt(root, '../etc', 'cover'), null);
});
