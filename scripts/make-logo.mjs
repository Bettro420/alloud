// Turns assets/logo-source.png (white logo on dark grey) into flat, transparent white PNGs for the UI.
// Flattening to pure white on purpose: the source has soft grey shading, the UI style allows no shadows/glow.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const sharp = require(join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'sharp'));

const LO = Number(process.env.LO ?? 70), HI = Number(process.env.HI ?? 130); // luminance ramp -> alpha
const { data, info } = await sharp(join(root, 'assets/logo-source.png')).greyscale().raw().toBuffer({ resolveWithObject: true });
const { width: W, height: H } = info;
const alpha = new Uint8Array(W * H);
for (let i = 0; i < alpha.length; i++) { const t = Math.min(1, Math.max(0, (data[i] - LO) / (HI - LO))); alpha[i] = Math.round(t * t * (3 - 2 * t) * 255); }

// ---- Fix the wordmark: the supplied logo spells "ALLOUD"; the product is "ALLOAD". ----
// Replace the 5th letter (U) with a copy of the 1st letter (A), re-spacing the D so gaps stay even.
const rowsTop = 300, rowsBot = 600, markRight = 600;
const occupied = (x) => { for (let y = rowsTop; y < rowsBot; y++) if (alpha[y * W + x] > 128) return true; return false; };
const runs = []; let cur = null, empty = 0;
for (let x = markRight; x < W; x++) {
  if (occupied(x)) { if (!cur) cur = { x0: x, x1: x }; cur.x1 = x; empty = 0; }
  else if (cur && ++empty >= 2) { runs.push(cur); cur = null; }
}
if (cur) runs.push(cur);
console.log('letter runs', runs.map(r => `${r.x0}-${r.x1}`).join(' '));
if (process.env.NOFIX !== '1') {
  // The 2nd L touches the O in the source, so the wordmark is detected as 5 runs: A | L | L+O | U | D.
  if (runs.length !== 5) throw new Error(`Expected 5 column runs in the wordmark, found ${runs.length}; refusing to patch.`);
  const A = runs[0], U = runs[3], D = runs[4], M = 3; // M = anti-alias margin
  const orig = Uint8Array.from(alpha);
  const copy = (src, dx) => { // paste columns [src.x0-M, src.x1+M] at dx (src.x0 maps to dx)
    for (let x = src.x0 - M; x <= src.x1 + M; x++) for (let y = 0; y < H; y++) {
      const t = x - src.x0 + dx; if (t >= 0 && t < W) alpha[y * W + t] = Math.max(alpha[y * W + t], orig[y * W + x]);
    }
  };
  for (let x = U.x0 - M - 2; x < W; x++) for (let y = 0; y < H; y++) alpha[y * W + x] = 0; // clear old U and D
  const tweakOA = Number(process.env.OA ?? 0);          // O->A optical tightening (diagonal next to a round)
  const gapUD = D.x0 - U.x1;                            // U->D gap in the original, reused for A->D
  const newA = U.x0 + tweakOA;
  copy(A, newA);
  const newD = newA + (A.x1 - A.x0) + gapUD + Number(process.env.AD ?? -4);
  copy(D, newD);
  console.log({ newA, newD, shiftD: newD - D.x0 });
}

const rgba = Buffer.alloc(W * H * 4);
for (let i = 0; i < alpha.length; i++) { rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = 255; rgba[i * 4 + 3] = alpha[i]; }

const bbox = (x0, y0, x1, y1) => { // tight bounds of visible pixels inside a region
  let minX = x1, minY = y1, maxX = x0, maxY = y0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (alpha[y * W + x] > 128) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
  return { left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
};

const full = bbox(0, 0, W, H);
const mark = bbox(0, 0, Math.round(W * 0.37), H); // everything left of the wordmark
console.log({ W, H, full, mark });
const img = () => sharp(rgba, { raw: { width: W, height: H, channels: 4 } });
const out = (name) => join(root, 'src/ui', name);
const pad = 4;
await img().extract(full).resize({ width: 640 }).png({ compressionLevel: 9 }).toFile(out('logo-full.png'));
await img().extract(mark).resize({ width: 220 }).png({ compressionLevel: 9 }).toFile(out('logo-mark.png'));
const m = await img().extract(mark).resize({ width: 44 }).png().toBuffer();
await sharp({ create: { width: 64, height: 64, channels: 4, background: '#171717' } }).composite([{ input: m, gravity: 'centre' }]).png().toFile(out('favicon.png'));
// Full-size corrected logos for the user: transparent (cropped) and on the original dark background.
await img().extract(full).png({ compressionLevel: 9 }).toFile(join(root, 'assets/logo-alload-transparent.png'));
const dark = Buffer.alloc(W * H * 3);
for (let i = 0; i < alpha.length; i++) { const v = Math.round(23 + (255 - 23) * alpha[i] / 255); dark[i * 3] = dark[i * 3 + 1] = dark[i * 3 + 2] = v; }
await sharp(dark, { raw: { width: W, height: H, channels: 3 } }).png({ compressionLevel: 9 }).toFile(join(root, 'assets/logo-alload-dark.png'));
console.log('logo assets written');
