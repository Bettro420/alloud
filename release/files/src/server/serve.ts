import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../core/database/db.ts';
import { AppService } from '../core/services/app.ts';
import { createAppServer } from './server.ts';
import { log } from '../core/services/log.ts';

function defaultDataDir(): string {
  if (process.env['ALLOAD_DATA_DIR']) return resolve(process.env['ALLOAD_DATA_DIR']);
  if (process.platform === 'win32') return join(process.env['APPDATA'] ?? join(homedir(), 'AppData', 'Roaming'), 'Alload');
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Alload');
  return join(process.env['XDG_DATA_HOME'] ?? join(homedir(), '.local', 'share'), 'alload');
}

const dataDir = defaultDataDir();
const here = fileURLToPath(new URL('.', import.meta.url));
const uiDir = resolve(here, '../../dist/ui');

const db = openDatabase(join(dataDir, 'alload.sqlite'));
const app = new AppService(db, { dataDir });
try { app.fillArtwork(); } catch { /* artwork is optional */ }
if ((process.env['ALLOAD_DEMO'] === '1' || process.argv.includes('--demo')) && !app.isDemo()) app.enableDemo();

if (app.trackingEnabled() && process.env['ALLOAD_NO_TRACK'] !== '1') app.tracker.start();

const supervised = process.env['ALLOAD_SUPERVISED'] === '1';
const { start } = createAppServer({ app, uiDir, dataDir, onRestart: supervised ? () => { db.close(); process.exit(42); } : undefined });

// Fixed default port keeps the page's origin (and its saved view preferences) stable between runs.
const wanted = process.env['ALLOAD_PORT'] !== undefined ? Number(process.env['ALLOAD_PORT']) : 47800;
let port: number;
for (let attempt = 0; ; attempt++) {
  try { port = await start(wanted); break; }
  catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'EADDRINUSE' && attempt < 25) { await new Promise(r => setTimeout(r, 200)); continue; } // old instance may still be exiting (restart)
    if (code === 'EADDRINUSE') { port = await start(0); break; }
    throw e;
  }
}
log.info('Alload running', { url: `http://127.0.0.1:${port}/`, dataDir });
console.log(`ALLOAD_READY ${port}`);

// Background update check (only if an update address is configured). Never blocks or crashes the app.
const checkSoon = () => { if (app.updateUrl()) void app.checkUpdate().catch(() => {}); };
setTimeout(checkSoon, 5000);
setInterval(checkSoon, 6 * 3600_000).unref();

for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { db.close(); process.exit(0); });
