// Alload desktop app (Electron). Runs the same local Alload server as the browser version (in a separate Node process,
// so the signed self-updater keeps working), shows it in a real app window, lives in the tray, and owns the Spark
// shortcut + screen capture. The web page gets only a tiny, fixed API through preload.cjs.
'use strict';
const { app, BrowserWindow, Tray, Menu, shell, globalShortcut, desktopCapturer, ipcMain, Notification, nativeImage, screen, dialog, session } = require('electron');
const { spawn } = require('node:child_process');
const { appendFileSync, existsSync, mkdirSync } = require('node:fs');
const path = require('node:path');

const ROOT = app.getAppPath();
const IS_WIN = process.platform === 'win32';
const logFile = () => path.join(app.getPath('userData'), 'alload-desktop.log');
function log(...a) { try { mkdirSync(path.dirname(logFile()), { recursive: true }); appendFileSync(logFile(), `[${new Date().toISOString()}] ${a.join(' ')}\n`); } catch { /* ignore */ } }

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

let win = null, tray = null, server = null, port = null, quitting = false, sparkAccel = null, shownTrayHint = false;

function nodeBinary() {
  const bundled = path.join(process.resourcesPath || '', 'node', IS_WIN ? 'node.exe' : 'node');
  if (app.isPackaged && existsSync(bundled)) return bundled;
  return process.env.ALLOAD_NODE || (IS_WIN ? 'node.exe' : 'node');
}

/** Starts the Alload server; resolves with its port. Exit code 42 = "restart me" (after an update). */
function startServer() {
  return new Promise((resolve, reject) => {
    const args = ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', path.join(ROOT, 'src', 'server', 'serve.ts')];
    if (process.argv.includes('--demo')) args.push('--demo');
    const child = spawn(nodeBinary(), args, { cwd: ROOT, windowsHide: true, env: { ...process.env, ALLOAD_SUPERVISED: '1', ALLOAD_DESKTOP: '1' } });
    server = child;
    let done = false, buf = '';
    child.stdout.on('data', d => {
      buf += d.toString();
      const m = buf.match(/ALLOAD_READY (\d+)/);
      if (m && !done) { done = true; port = Number(m[1]); resolve(port); }
    });
    child.stderr.on('data', d => log('server:', d.toString().trim()));
    child.on('error', e => { log('spawn failed', e.message); if (!done) { done = true; reject(e); } });
    child.on('exit', code => {
      log('server exited', String(code));
      if (server === child) server = null;
      if (!done) { done = true; reject(new Error(`Alload server stopped (code ${code}).`)); return; }
      if (quitting) return;
      if (code === 42) { startServer().then(p => { if (win && !win.isDestroyed() && !win.webContents.getURL().includes(`:${p}/`)) win.loadURL(`http://127.0.0.1:${p}/`); }).catch(fatal); return; }
      fatal(new Error(`Alload stopped unexpectedly (code ${code}).`));
    });
  });
}

function fatal(e) {
  log('fatal', e && e.message);
  if (quitting) return;
  dialog.showErrorBox('Alload', `${e.message}\n\nDetails are in:\n${logFile()}`);
  quitting = true; app.quit();
}

const allowed = url => { try { const u = new URL(url); return u.hostname === '127.0.0.1' && Number(u.port) === port; } catch { return false; } };

function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 900, minHeight: 600, backgroundColor: '#121212', title: 'Alload', show: false,
    autoHideMenuBar: true, icon: path.join(ROOT, 'assets', IS_WIN ? 'alload.ico' : 'logo-alload-dark.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win.removeMenu();
  win.once('ready-to-show', () => win.show());
  // Links to the web open in the normal browser; the app window only ever shows Alload itself.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!allowed(url)) { e.preventDefault(); if (/^https:\/\//.test(url)) shell.openExternal(url); } });
  win.on('close', e => {
    if (quitting) return;
    // Keep running in the tray so playtime and the Spark shortcut keep working.
    e.preventDefault(); win.hide();
    if (!shownTrayHint && Notification.isSupported()) { shownTrayHint = true; new Notification({ title: 'Alload is still running', body: 'It keeps measuring playtime and listens for your Spark shortcut. Quit from the tray icon.' }).show(); }
  });
  win.loadURL(`http://127.0.0.1:${port}/`);
}

function show() { if (!win || win.isDestroyed()) createWindow(); else { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } }

function createTray() {
  const icon = nativeImage.createFromPath(path.join(ROOT, 'assets', IS_WIN ? 'alload.ico' : 'logo-alload-dark.png'));
  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon.resize({ width: 16, height: 16 }));
  tray.setToolTip('Alload');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Alload', click: show },
    { type: 'separator' },
    { label: 'Quit Alload', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', show);
}

// ---------- Spark: shortcut + capture ----------
const MAX_JPEG = 600 * 1024; // Spark images are stored inside the database, so keep them small.

async function capture() {
  const point = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(point);
  const scale = Math.min(1, 1600 / (display.size.width * display.scaleFactor));
  const size = { width: Math.round(display.size.width * display.scaleFactor * scale), height: Math.round(display.size.height * display.scaleFactor * scale) };
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
  const src = sources.find(s => String(s.display_id) === String(display.id)) || sources[0];
  if (!src || src.thumbnail.isEmpty()) throw new Error('Windows did not allow a screenshot.');
  let img = src.thumbnail, q = 82, jpg = img.toJPEG(q);
  while (jpg.length > MAX_JPEG && q > 40) { q -= 10; jpg = img.toJPEG(q); }
  while (jpg.length > MAX_JPEG) { const s = img.getSize(); img = img.resize({ width: Math.round(s.width * 0.8) }); jpg = img.toJPEG(q); }
  const s = img.getSize();
  return { dataUrl: `data:image/jpeg;base64,${jpg.toString('base64')}`, width: s.width, height: s.height, bytes: jpg.length };
}

async function onSparkShortcut() {
  try {
    const shot = await capture();
    if (win && !win.isDestroyed()) win.webContents.send('spark:captured', shot);
  } catch (e) {
    log('capture failed', e.message);
    if (Notification.isSupported()) new Notification({ title: 'Spark', body: `Could not take a screenshot: ${e.message}` }).show();
  }
}

ipcMain.handle('spark:setShortcut', (_e, accel) => {
  if (sparkAccel) { globalShortcut.unregister(sparkAccel); sparkAccel = null; }
  if (!accel) return { ok: true, shortcut: null };
  if (typeof accel !== 'string' || accel.length > 40 || !/^[A-Za-z0-9+]+$/.test(accel)) return { ok: false, message: 'Invalid shortcut.' };
  let ok = false;
  try { ok = globalShortcut.register(accel, onSparkShortcut); } catch { ok = false; }
  if (!ok) return { ok: false, message: 'That shortcut is taken by another program or not allowed. Pick another.' };
  sparkAccel = accel;
  return { ok: true, shortcut: accel };
});
ipcMain.handle('spark:capture', () => capture());
ipcMain.handle('app:notify', (_e, title, body) => {
  if (typeof title !== 'string' || typeof body !== 'string') return false;
  if (Notification.isSupported()) new Notification({ title: title.slice(0, 80), body: body.slice(0, 200) }).show();
  return true;
});

// ---------- lifecycle ----------
app.on('second-instance', show);
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => { globalShortcut.unregisterAll(); if (server) server.kill(); });
app.on('window-all-closed', () => { /* stay in tray */ });

app.whenReady().then(async () => {
  // Deny camera/mic/location etc. Only fullscreen (Twitch player) is allowed.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'fullscreen'));
  try { await startServer(); } catch (e) { fatal(e); return; }
  createTray();
  createWindow();
  log('started', `port ${port}`, app.getVersion());
});
