import { useState } from 'react';
import { api, fmtAgo, fmtBytes, PLATFORM_COLORS } from '../api';
import { CheckForGames } from '../sync';
import { Confirm, Empty, ErrorBox, GameCard, GameRow, Icon, PlatformChip, Skeletons, useAsync, useToast } from '../components';

/* ---------------- Discover ---------------- */
import { UpdatesPanel } from '../updates';

export function DiscoverPage({ open }: { open: (id: number) => void }) {
  const games = useAsync<any[]>(() => api('/games?sort=rating&dir=desc'), []);
  const lib = games.data ?? [];
  const owned = lib.filter(g => g.origin !== 'demo' || true);
  const genreCount = new Map<string, number>();
  for (const g of owned) { const w = 1 + (g.favorite ? 2 : 0) + Math.min(3, g.playtimeSeconds / 36000); for (const x of g.genres) genreCount.set(x, (genreCount.get(x) ?? 0) + w); }
  const top = [...genreCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(x => x[0]);
  // Local-only recommendation: unplayed owned games that share your top genres. Nothing leaves this device.
  const backlog = owned.filter(g => g.playtimeSeconds === 0 && g.genres.some((x: string) => top.includes(x)));
  return (
    <div className="page">
      <h1>Discover</h1>
      <p className="sub">Recommendations are computed on this device from your own library. Nothing is uploaded.</p>
      <div className="notice warn"><b>External game catalog: not connected.</b> Popular, recently released and upcoming games, similar-game search and wishlist/price tracking need an authorised metadata source (for example IGDB, which requires a free Twitch developer account). That integration is planned and not built yet, so none of those sections are shown with made-up data.</div>
      <div className="section"><div className="section-head"><h2>From your backlog</h2><span className="muted small">{top.length ? `Based on your interest in ${top.join(', ')}` : ''}</span></div>
        {games.loading ? <Skeletons n={5} /> : backlog.length === 0 ? <Empty title="No suggestions yet">Add games with genre info and play some to get backlog suggestions.</Empty>
          : <div className="grid">{backlog.slice(0, 12).map(g => <GameCard key={g.id} game={g} onOpen={open} />)}</div>}</div>
      <div className="section"><h2>Wishlist &amp; price tracking</h2><Empty title="Not available">Requires an authorised store or price API. Not implemented.</Empty></div>
    </div>
  );
}

/* ---------------- Downloads & Updates ---------------- */
export function DownloadsPage({ open }: { open: (id: number) => void }) {
  const toast = useToast();
  const updates = useAsync<any[]>(() => api('/updates'), []);
  const jobs = useAsync<any[]>(() => api('/jobs'), []);
  const storage = useAsync<any>(() => api('/storage'), []);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const key = (u: any) => `${u.game.id}:${u.platform}`;
  const confirmed = (updates.data ?? []).filter(u => u.status === 'update-available');
  const unknown = (updates.data ?? []).filter(u => u.status === 'unknown');

  const run = async () => {
    const picks = confirmed.filter(u => sel.has(key(u)));
    let ok = 0;
    for (const u of picks) {
      try { await api('/jobs', { json: { gameId: u.game.id, platform: u.platform, kind: 'update' } }); ok++; }
      catch (e: any) { toast(`${u.game.title}: ${e.message}`, 'err'); }
    }
    if (ok) toast(`Opened the launcher's downloads page for ${ok} game(s). Alload cannot start the updates itself: start them there.`, 'ok');
    setSel(new Set()); updates.reload(); jobs.reload();
  };
  const jobAction = async (id: number, action: 'cancel' | 'complete') => {
    try { await api(`/jobs/${id}/${action}`, { json: {} }); jobs.reload(); } catch (e: any) { toast(e.message, 'err'); }
  };

  return (
    <div className="page">
      <h1>Game updates</h1>
      <p className="sub">One place to see which games need updates and jump to the launcher that installs them. Launchers do the downloading.</p>
      <div className="toolbar"><CheckForGames onDone={() => { updates.reload(); jobs.reload(); }} /></div>
      <div className="notice">Alload cannot see download progress or speed inside other launchers, and will never report an update as finished unless <i>you</i> confirm it. Requests show as <b>requested</b> until then.</div>
      {storage.data && <div className="stats"><div className="stat"><span className="muted">Free disk space (Alload data drive)</span><b>{fmtBytes(storage.data.freeBytes)}</b>{storage.data.lowSpace && <span className="chip tag-bad">Low space</span>}</div></div>}

      <div className="section"><div className="section-head"><h2>Updates reported by launchers</h2>
        <button className="btn primary" disabled={sel.size === 0} onClick={run}><Icon n="external" size={16} />Open launcher updates{sel.size ? ` (${sel.size})` : ''}</button></div>
        {updates.error ? <ErrorBox message={updates.error} retry={updates.reload} /> : updates.loading ? <Skeletons n={3} />
          : confirmed.length === 0 ? <Empty title="No updates reported">Only updates that a launcher has itself flagged appear here (currently Steam). Sync from Connected Platforms to refresh.</Empty>
          : <div className="list">{confirmed.map(u => (
            <label key={key(u)} className="row" style={{ cursor: 'pointer' }}>
              <input type="checkbox" checked={sel.has(key(u))} disabled={!u.canRequest} onChange={e => { const n = new Set(sel); e.target.checked ? n.add(key(u)) : n.delete(key(u)); setSel(n); }} aria-label={`Select ${u.game.title}`} />
              <div><b>{u.game.title}</b> <PlatformChip id={u.platform} />{!u.canRequest && <span className="muted small"> — this store can't be updated from Alload; open its launcher</span>}</div>
              <button className="btn sm" onClick={e => { e.preventDefault(); open(u.game.id); }}>Details</button></label>))}</div>}</div>

      <div className="section"><div className="section-head"><h2>Requests</h2></div>
        {(jobs.data ?? []).length === 0 ? <p className="muted">No requests yet.</p> : <div className="list">{jobs.data!.map(j => (
          <div key={j.id} className="panel" style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 220 }}><b>{j.gameTitle}</b> <PlatformChip id={j.platform} /> <span className="chip">{j.kind}</span>
              <span className={`chip ${j.status === 'failed' ? 'tag-bad' : j.status === 'completed' ? 'tag-good' : 'tag-exp'}`} style={{ marginLeft: 6 }}>{j.status}</span>
              <div className="muted small" style={{ marginTop: 4 }}>{j.message} · {fmtAgo(j.updatedAt)}</div></div>
            {(j.status === 'queued' || j.status === 'requested') && <>
              <button className="btn sm" onClick={() => jobAction(j.id, 'complete')}>I confirm it finished</button>
              <button className="btn sm" onClick={() => jobAction(j.id, 'cancel')}>Dismiss</button></>}
          </div>))}</div>}</div>

      <div className="section"><h2>Update status can't be determined</h2>
        <p className="muted small">Installed games from stores that don't expose update information to Alload. This is not the same as "up to date".</p>
        {unknown.length === 0 ? <p className="muted">None.</p> : <div className="list">{unknown.map(u => <GameRow key={key(u)} game={u.game} onOpen={open} right={<span className="chip">Unknown</span>} />)}</div>}</div>
    </div>
  );
}

/* ---------------- Reviews ---------------- */
const SOURCES = [
  { id: 'steam', name: 'Steam user reviews', how: 'Steam\'s public appreviews endpoint, for games with a known Steam app id. Use Refresh on a game page. Implemented; tested with mocked responses only.', status: 'Available' },
  { id: 'opencritic', name: 'OpenCritic', how: 'Needs an API key (via RapidAPI) and attribution per their terms.', status: 'Planned' },
  { id: 'igdb', name: 'IGDB', how: 'Needs a free Twitch developer client id/secret.', status: 'Planned' },
  { id: 'metacritic', name: 'Metacritic', how: 'No public API; scraping is not permitted, so only a licensed feed would work.', status: 'Not available' },
];
export function ReviewsPage({ open }: { open: (id: number) => void }) {
  const games = useAsync<any[]>(() => api('/games'), []);
  const withReviews = (games.data ?? []).filter(g => g.reviews.length);
  return (
    <div className="page">
      <h1>Reviews</h1>
      <p className="sub">Scores from different sources are shown side by side and are never blended into one invented number.</p>
      <div className="section"><h2>Review sources</h2>
        <table className="table"><thead><tr><th>Source</th><th>Status</th><th>What it needs</th></tr></thead><tbody>
          {SOURCES.map(s => <tr key={s.id}><td><b>{s.name}</b></td><td><span className={`chip ${s.status === 'Available' ? 'tag-exp' : 'tag-warn'}`}>{s.status === 'Available' ? 'Available (on demand)' : `${s.status} — not connected`}</span></td><td className="muted">{s.how}</td></tr>)}
        </tbody></table></div>
      <div className="section"><h2>Games with review data</h2>
        {withReviews.length === 0 ? <Empty title="No review data">No scores fetched yet. Open a Steam game and press Refresh under Reviews.</Empty>
          : <div className="list">{withReviews.map(g => <GameRow key={g.id} game={g} onOpen={open} right={<div className="small">{g.reviews.map((r: any) => (
            <div key={r.source}>{r.sourceName}: <b>{r.score}</b> {r.scaleLabel}{r.origin === 'demo' && <span className="chip tag-warn" style={{ marginLeft: 6 }}>demo</span>}</div>))}</div>} />)}</div>}</div>
    </div>
  );
}

/* ---------------- Storage ---------------- */
export function StoragePage({ open }: { open: (id: number) => void }) {
  const toast = useToast();
  const s = useAsync<any>(() => api('/storage'), []);
  if (s.error) return <div className="page"><ErrorBox message={s.error} retry={s.reload} /></div>;
  if (!s.data) return <div className="page"><Skeletons n={4} /></div>;
  const d = s.data; const max = Math.max(1, ...d.items.map((i: any) => i.sizeBytes ?? 0));
  const missing = d.items.filter((i: any) => i.pathStatus === 'missing' && !i.demo);
  return (
    <div className="page">
      <h1>Storage</h1><p className="sub">Installed games Alload knows about.</p>
      {d.lowSpace && <div className="notice warn">Free space is under 10 GB on a drive that holds installed games. Large installs may fail.</div>}
      {missing.length > 0 && <div className="notice err">{missing.length} install folder(s) are missing or have moved. Re-scan the store or fix the path.</div>}
      <div className="stats">
        <div className="stat"><span className="muted">Detected installs</span><b>{fmtBytes(d.totalBytes)}</b></div>
        <div className="stat"><span className="muted">Lowest free space on a drive with installs</span><b>{fmtBytes(d.freeBytes)}</b></div>
        <div className="stat"><span className="muted">Drive size</span><b>{fmtBytes(d.diskBytes)}</b></div>
      </div>
      {d.items.length === 0 ? <Empty title="No install locations recorded">Scan a store or add a game with an install folder.</Empty> :
        <div className="list">{d.items.map((i: any) => (
          <div key={i.gameId + i.platform} className="panel">
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
              <button className="btn ghost sm" onClick={() => open(i.gameId)}><b>{i.title}</b></button><PlatformChip id={i.platform} />
              {i.demo && <span className="chip tag-warn">demo</span>}{i.pathStatus === 'missing' && !i.demo && <span className="chip tag-bad">Missing</span>}
              <span className="right"><b>{fmtBytes(i.sizeBytes)}</b></span>
              {!i.demo && <button className="btn sm" onClick={async () => { const r = await api('/open-folder', { json: { path: i.path } }); toast(r.message, r.ok ? 'ok' : 'err'); }}><Icon n="folder" size={14} />Open</button>}</div>
            <div className="bar" style={{ margin: '8px 0 4px' }}><i style={{ width: `${((i.sizeBytes ?? 0) / max) * 100}%` }} /></div>
            <div className="muted small" style={{ wordBreak: 'break-all' }}>{i.path}</div></div>))}</div>}
      <p className="muted small" style={{ marginTop: 16 }}>Alload never deletes game files. To uninstall, use the store's own launcher.</p>
    </div>
  );
}

/* ---------------- Connected Platforms ---------------- */
const LEVELS: Record<string, [string, string]> = {
  'native': ['Native', 'tag-good'], 'official-client': ['Official client', 'tag-exp'], 'library-only': ['Library only', 'tag-warn'], 'manual': ['Manual', ''],
};
export function PlatformsPage() {
  const toast = useToast();
  const p = useAsync<any[]>(() => api('/platforms'), []);
  const [busy, setBusy] = useState<string | null>(null);
  const [steamId, setSteamId] = useState('');
  const importSteam = async () => {
    setBusy('steam-import');
    try { const r = await api('/platforms/steam/import', { json: { steamId } }); toast(r.message, r.ok ? 'ok' : 'err'); p.reload(); }
    catch (e: any) { toast(e.message, 'err'); } finally { setBusy(null); }
  };
  const sync = async (id: string) => {
    setBusy(id);
    try { const r = await api(`/platforms/${id}/sync`, { json: {} }); toast(r.message, r.status === 'ok' ? 'ok' : 'err'); p.reload(); }
    catch (e: any) { toast(e.message, 'err'); } finally { setBusy(null); }
  };
  return (
    <div className="page">
      <h1>Connected Platforms</h1>
      <p className="sub">What Alload can really do with each store — no more, no less.</p>
      <div className="notice">Account sign-in (OAuth) is not built yet, so no store account is connected. Today Alload reads <b>locally installed</b> games from your PC and talks to launchers installed on it. Nothing is sent to any store.</div>
      {p.error ? <ErrorBox message={p.error} retry={p.reload} /> : !p.data ? <Skeletons n={4} /> :
        <div className="platform-grid">{p.data.map(x => { const [lv, cls] = LEVELS[x.capabilities.level]!; const c = x.capabilities; return (
          <div key={x.id} className="panel">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><span data-plat={x.id} style={{ width: 12, height: 12, background: PLATFORM_COLORS[x.id] }} /><h2 style={{ margin: 0 }}>{x.name}</h2><span className={`chip ${cls} right`}>{lv}</span></div>
            <div className="muted small" style={{ margin: '8px 0' }}>Launcher: {x.launcherInstalled === null ? 'cannot be determined on this OS' : x.launcherInstalled ? `found${x.launcherPath ? ' at ' + x.launcherPath : ''}` : 'not found'}<br />
              Account: not connected · {x.gameCount} game{x.gameCount === 1 ? '' : 's'} · last sync {fmtAgo(x.lastSyncAt)}{x.lastSyncMessage && <> — {x.lastSyncMessage}</>}</div>
            <div className="caps">{[['detectInstalled', 'Detect installed'], ['importOwned', 'Import owned'], ['launch', 'Launch'], ['install', 'Install'], ['update', 'Update'], ['verifyUpdateStatus', 'Verify updates']].map(([k, l]) =>
              <span key={k} className={`chip ${c[k as string] ? 'tag-good' : ''}`} style={c[k as string] ? undefined : { opacity: .55 }}>{c[k as string] ? '✓' : '✗'} {l}</span>)}</div>
            <details><summary className="small muted" style={{ cursor: 'pointer' }}>Details &amp; limitations</summary><ul className="cap-list">{c.notes.map((n: string, i: number) => <li key={i}>{n}</li>)}</ul></details>
            <div className="toolbar" style={{ margin: '12px 0 0' }}>
              <button className="btn sm" disabled={!c.detectInstalled || busy === x.id} onClick={() => sync(x.id)}><Icon n="refresh" size={14} />{busy === x.id ? 'Scanning…' : 'Scan installed games'}</button>
              <button className="btn sm" disabled={x.launcherInstalled !== true || x.id === 'manual'} onClick={async () => { const r = await api(`/platforms/${x.id}/open`, { json: {} }); toast(r.message, r.ok ? 'ok' : 'err'); }}>Open launcher</button>
              <button className="btn sm" disabled title="Account sign-in is not implemented yet">Connect account</button></div>
            {x.id === 'steam' && <div className="toolbar" style={{ margin: '10px 0 0' }}>
              <input className="input" style={{ flex: 1, minWidth: 180 }} placeholder="SteamID64 (17 digits)" value={steamId} onChange={e => setSteamId(e.target.value)} aria-label="SteamID64" />
              <button className="btn sm" disabled={busy === 'steam-import'} onClick={importSteam}>{busy === 'steam-import' ? 'Importing…' : 'Import owned games'}</button>
              <div className="muted small" style={{ width: '100%' }}>Uses the official Steam Web API. Needs your own key in the <code>ALLOAD_STEAM_API_KEY</code> environment variable and a public "Game details" profile.</div></div>}
          </div>); })}</div>}
    </div>
  );
}

/* ---------------- Settings ---------------- */

function SteamAccountPanel({ onChanged }: { onChanged: () => void }) {
  const toast = useToast();
  const info = useAsync<any>(() => api('/steam-account'), []);
  const set = async (mode: string) => { try { await api('/steam-account', { method: 'PUT', json: { mode } }); info.reload(); onChanged(); toast('Saved.', 'ok'); } catch (e: any) { toast(e.message, 'err'); } };
  const d = info.data;
  return (
    <div className="section panel"><h2>Steam account</h2>
      <p className="muted">Steam keeps one list of installed games for the whole PC. Alload shows only the games of the chosen account, so games installed by someone else on another Steam account stay out of your library. Games owned on other stores too are always shown.</p>
      {!d ? <p className="muted">Loading…</p> : <div className="toolbar">
        <select aria-label="Steam account" value={d.mode} onChange={e => set(e.target.value)}>
          <option value="auto">Signed-in account{d.accounts.find((a: any) => a.mostRecent) ? ` (${d.accounts.find((a: any) => a.mostRecent).name})` : ''}</option>
          {d.accounts.map((a: any) => <option key={a.id} value={a.id}>Always {a.name}</option>)}
          <option value="all">All accounts on this PC</option>
        </select>
        {d.accounts.length === 0 && <span className="muted small">No Steam accounts found on this PC.</span>}
      </div>}
      <p className="muted small">Steam stores the owner of each install from the next scan on: run “Scan installed games” for Steam once after changing this.</p>
    </div>
  );
}

function HiddenGamesPanel({ onChanged }: { onChanged: () => void }) {
  const list = useAsync<any[]>(() => api('/games?hidden=only'), []);
  const unhide = async (id: number) => { await api(`/games/${id}`, { method: 'PATCH', json: { hidden: false } }); list.reload(); onChanged(); };
  return (
    <div className="section panel"><h2>Hidden games</h2>
      <p className="muted">Games you hid with “Not my game” on a game's page. They stay hidden after rescans.</p>
      {!list.data ? <p className="muted">Loading…</p> : list.data.length === 0 ? <p className="muted small">No hidden games.</p>
        : list.data.map(g => <div key={g.id} className="row" style={{ gridTemplateColumns: '1fr auto', marginBottom: 6 }}><span>{g.title}</span><button className="btn sm" onClick={() => unhide(g.id)}>Show again</button></div>)}
    </div>
  );
}

function TrackingPanel() {
  const t = useAsync<any>(() => api('/tracking'), []);
  const set = async (enabled: boolean) => { await api('/tracking', { method: 'PUT', json: { enabled } }); t.reload(); };
  return (
    <div className="section panel"><h2>Playtime</h2>
      <p className="muted">Alload measures how long you play by checking every 30 seconds whether a program from a game's install folder is running. Only matches with your games are kept; nothing about other programs is stored or sent.</p>
      {t.data && <label className="check"><input type="checkbox" checked={t.data.enabled} onChange={e => set(e.target.checked)} /> Measure playtime</label>}
      {t.data?.error && <p className="muted small">Last check failed: {t.data.error}</p>}
    </div>
  );
}

export function SettingsPage({ onChanged }: { onChanged: () => void }) {
  const toast = useToast();
  const meta = useAsync<any>(() => api('/meta'), []);
  const [confirmDemo, setConfirmDemo] = useState(false);
  const [newCol, setNewCol] = useState('');
  const demo = meta.data?.demo;
  const toggleDemo = async (enabled: boolean) => {
    const r = await api('/demo', { json: { enabled } });
    toast(enabled ? `Loaded ${r.added} fictional demo games.` : 'Demo data removed. Your own games were not touched.', 'ok'); meta.reload(); onChanged();
  };
  const backup = async () => { try { const r = await api('/backup', { json: {} }); toast(`Backup saved: ${r.file}`, 'ok'); } catch (e: any) { toast(e.message, 'err'); } };
  const exportJson = async () => {
    try { const d = await api('/export'); const url = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a'); a.href = url; a.download = 'alload-library.json'; a.click(); URL.revokeObjectURL(url); toast(`Exported ${d.games.length} game(s) (demo data excluded).`, 'ok'); }
    catch (e: any) { toast(e.message, 'err'); }
  };
  const importJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; e.target.value = '';
    if (!file) return;
    if (file.size > 20_000_000) { toast('That file is too large to be an Alload export.', 'err'); return; }
    try { const r = await api('/import', { json: JSON.parse(await file.text()) }); toast(`Imported: ${r.added} new, ${r.merged} merged, ${r.skipped} skipped. Existing data was not overwritten.`, 'ok'); meta.reload(); onChanged(); }
    catch (x: any) { toast(x instanceof SyntaxError ? 'That file is not valid JSON.' : x.message, 'err'); }
  };
  const addCol = async () => { try { await api('/collections', { json: { name: newCol } }); setNewCol(''); meta.reload(); } catch (e: any) { toast(e.message, 'err'); } };
  return (
    <div className="page">
      <h1>Settings</h1><p className="sub">Everything is stored locally on this computer.</p>
      <div className="section panel"><h2>Demo mode</h2>
        <p className="muted">Loads fictional games with fabricated scores so you can explore the interface. Every demo item is labelled and can't be launched or installed.</p>
        {demo ? <button className="btn" onClick={() => setConfirmDemo(true)}>Remove demo data</button> : <button className="btn primary" onClick={() => toggleDemo(true)}>Load demo data</button>}</div>
      <SteamAccountPanel onChanged={onChanged} />
      <HiddenGamesPanel onChanged={onChanged} />
      <TrackingPanel />
      <div className="section panel"><h2>Collections</h2>
        <div className="toolbar"><input className="input" placeholder="New collection name" value={newCol} onChange={e => setNewCol(e.target.value)} onKeyDown={e => e.key === 'Enter' && newCol.trim() && addCol()} /><button className="btn" disabled={!newCol.trim()} onClick={addCol}>Create</button></div>
        {meta.data?.collections.map((c: any) => <div key={c.id} className="row" style={{ gridTemplateColumns: '1fr auto', marginBottom: 6 }}><span>{c.name} <span className="muted small">({c.gameCount})</span></span>
          <button className="btn sm danger" onClick={async () => { await api(`/collections/${c.id}`, { method: 'DELETE' }); meta.reload(); }}>Delete</button></div>)}</div>
      <div className="section panel"><h2>Backup</h2><p className="muted">Saves a consistent copy of your library database (ratings, notes, collections, playtime).</p>
        <button className="btn" onClick={backup}>Back up library now</button> <button className="btn" onClick={exportJson}>Export as JSON</button> <label className="btn" style={{ cursor: 'pointer' }}>Import JSON…<input type="file" accept="application/json,.json" hidden onChange={importJson} /></label><p className="muted small">Data folder: {meta.data?.dataDir}</p></div>
      <UpdatesPanel />
      <div className="section panel"><h2>About</h2><p className="muted">Alload {meta.data?.version} · See the capability matrix in the README for what works.</p></div>
      {confirmDemo && <Confirm title="Remove demo data?" confirmLabel="Remove" danger body="Only the fictional demo games are removed. Games you added or scanned stay." onNo={() => setConfirmDemo(false)} onYes={() => { setConfirmDemo(false); toggleDemo(false); }} />}
    </div>
  );
}
