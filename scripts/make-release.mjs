// Builds a signed update folder:  node scripts/make-release.mjs [outDir] [notes...]
// Needs the PRIVATE release key (never shipped). Path: env ALLOAD_RELEASE_KEY, else ~/.alload-release/private.pem
// Upload the whole outDir to any static HTTPS host; put its address into Alload > Settings > Updates.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(process.argv[2] ?? join(root, 'release'));
const notes = process.argv.slice(3).join(' ');
const keyPath = process.env.ALLOAD_RELEASE_KEY ?? join(homedir(), '.alload-release/private.pem');
let pem;
try { pem = readFileSync(keyPath, 'utf8'); } catch { console.error(`Release key not found at ${keyPath}`); process.exit(1); }

execFileSync(process.execPath, [join(root, 'scripts/build-ui.mjs')], { stdio: 'inherit' });
const { buildRelease } = await import(join(root, 'src/core/services/release.ts'));
const m = buildRelease(root, out, pem, notes);
console.log(`Release ${m.version}: ${m.files.length} files -> ${out}`);
