// Bundles the React UI with esbuild into dist/ui. No network needed.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(root, 'package.json'));

function loadEsbuild() {
  for (const p of ['esbuild', join(root, 'node_modules_tools/esbuild')]) {
    try { return require(p); } catch { /* try next */ }
  }
  throw new Error('esbuild not found. Run `npm install` (needs network) first.');
}

const nodePaths = [join(root, 'node_modules')];
// Optional extra dependency folder (used when node_modules is shared/read-only).
if (process.env.ALLOAD_DEPS) nodePaths.unshift(join(process.env.ALLOAD_DEPS, 'node_modules'));
try { nodePaths.push(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim()); } catch { /* ignore */ }

const esbuild = loadEsbuild();
const out = join(root, 'dist/ui');
mkdirSync(out, { recursive: true });

await esbuild.build({
  entryPoints: [join(root, 'src/ui/main.tsx')],
  bundle: true, minify: true, sourcemap: true, target: 'es2022', format: 'esm',
  outfile: join(out, 'app.js'), jsx: 'automatic', nodePaths,
  define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'info',
});
for (const f of ['index.html', 'styles.css', 'favicon.png', 'logo-full.png', 'logo-mark.png']) {
  if (existsSync(join(root, 'src/ui', f))) cpSync(join(root, 'src/ui', f), join(out, f));
}
console.log('UI built ->', out);
