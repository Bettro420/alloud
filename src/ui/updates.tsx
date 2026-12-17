import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { useToast } from './components';

const pageUiId = document.querySelector<HTMLMetaElement>('meta[name="alload-ui-id"]')?.content ?? '';

/** Asks the supervisor to restart the server, waits until a NEW process answers, then reloads the page. */
export async function restartAndReload(): Promise<void> {
  const before = (await fetch('/health').then(r => r.json()).catch(() => ({}))).startedAt;
  await api('/restart', { json: {} });
  const t0 = Date.now();
  while (Date.now() - t0 < 30000) {
    await new Promise(r => setTimeout(r, 700));
    const h = await fetch('/health').then(r => r.ok ? r.json() : null).catch(() => null);
    if (h?.startedAt && h.startedAt !== before) { location.reload(); return; }
  }
  throw new Error('Alload did not come back within 30 seconds. Close the window and start it again.');
}

type Build = { version: string; loadedServer: string; diskServer: string; diskUi: string };

export function UpdateBanner() {
  const [build, setBuild] = useState<Build | null>(null);
  const [update, setUpdate] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const poll = useCallback(async () => {
    try { const m = await api('/meta'); setBuild(m.build); setUpdate(await api('/update')); } catch { /* server may be restarting */ }
  }, []);
  useEffect(() => { poll(); const t = setInterval(poll, 10000); return () => clearInterval(t); }, [poll]);

  const run = async (fn: () => Promise<void>) => { setBusy(true); setErr(''); try { await fn(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } };
  const serverStale = build && build.loadedServer !== build.diskServer;
  const uiStale = build && pageUiId && !pageUiId.startsWith('__') && build.diskUi !== pageUiId;

  let msg: string | null = null; let action: [string, () => void] | null = null;
  if (serverStale) { msg = 'New version of Alload is installed. Restart to use it.'; action = ['Restart now', () => run(restartAndReload)]; }
  else if (uiStale) { msg = 'The interface was updated.'; action = ['Reload', () => location.reload()]; }
  else if (update?.available) {
    msg = `Update ${update.availableVersion} is available.`;
    action = ['Install', () => run(async () => { const r = await api('/update/install', { json: {} }); if (!r.ok) throw new Error(r.message); await restartAndReload(); })];
  }
  if (!msg && !err) return null;
  return <div className="update-banner" role="status">
    <span>{msg}{err && <> <strong>{err}</strong></>}</span>
    {action && <button className="btn sm primary" disabled={busy} onClick={action[1]}>{busy ? 'Working…' : action[0]}</button>}
  </div>;
}

export function UpdatesPanel() {
  const toast = useToast();
  const [st, setSt] = useState<any>(null);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const loaded = useRef(false);
  const load = useCallback(async () => { const s = await api('/update'); setSt(s); if (!loaded.current) { setUrl(s.url ?? ''); loaded.current = true; } }, []);
  useEffect(() => { load().catch(() => {}); }, [load]);
  const guard = async (fn: () => Promise<void>) => { setBusy(true); try { await fn(); } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); try { await load(); } catch { /* ignore */ } } };
  const save = () => guard(async () => { await api('/update/url', { method: 'PUT', json: { url } }); toast(url.trim() ? 'Update address saved.' : 'Update address removed.', 'ok'); });
  const check = () => guard(async () => {
    if (url !== (st?.url ?? '')) await api('/update/url', { method: 'PUT', json: { url } });
    const s = await api('/update/check', { json: {} });
    toast(s.error ? s.error : s.available ? `Version ${s.availableVersion} is available.` : 'You have the newest version.', s.error ? 'err' : 'ok');
  });
  const install = () => guard(async () => { const r = await api('/update/install', { json: {} }); if (!r.ok) throw new Error(r.message); toast(r.message, 'ok'); await restartAndReload(); });
  return (
    <div className="section panel"><h2>Updates</h2>
      <p className="muted">Version {st?.currentVersion ?? '…'}. Updates are downloaded from the address below, must be signed with Alload's release key, and are verified file by file before anything is replaced. Your library data is never touched. The previous version is kept in the data folder.</p>
      <div className="toolbar"><input className="input" placeholder="https://example.com/alload-updates" value={url} onChange={e => setUrl(e.target.value)} aria-label="Update address" />
        <button className="btn" disabled={busy} onClick={save}>Save</button>
        <button className="btn" disabled={busy || !url.trim()} onClick={check}>Check now</button></div>
      {st?.error && <p className="muted small">Last check failed: {st.error}</p>}
      {st?.available && <div><p>Version <strong>{st.availableVersion}</strong> is available.{st.notes ? ` ${st.notes}` : ''}</p><button className="btn primary" disabled={busy} onClick={install}>Install and restart</button></div>}
      {st && !st.available && st.lastCheckAt && !st.error && <p className="muted small">Up to date (checked {new Date(st.lastCheckAt).toLocaleTimeString()}).</p>}
    </div>
  );
}
