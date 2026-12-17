import { useState } from 'react';
import { api, fmtAgo, fmtBytes, fmtDate, fmtHours, PLATFORM_SHORT } from '../api';
import { artStyle, artCandidates, ArtImage, Confirm, Cover, ErrorBox, Icon, Modal, PlatformChip, useAsync, useToast } from '../components';

const STORE_IDS = ['steam', 'epic', 'riot', 'gog', 'ubisoft', 'ea', 'battlenet', 'xbox', 'amazon', 'itch', 'manual'];

function EditModal({ game, onClose, onDone }: { game: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ title: game.title, developer: game.developer ?? '', publisher: game.publisher ?? '', releaseDate: game.releaseDate ?? '', genres: game.genres.join(', '), description: game.description ?? '', coverUrl: game.coverUrl ?? '', officialUrl: game.officialUrl ?? '' });
  const [err, setErr] = useState<string | null>(null);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(null);
    try { await api(`/games/${game.id}`, { method: 'PUT', json: { ...f, genres: f.genres.split(',').map((x: string) => x.trim()).filter(Boolean) } }); toast('Saved', 'ok'); onDone(); }
    catch (x: any) { setErr(x.message); }
  };
  return (
    <Modal title="Edit game details" onClose={onClose}>
      <form className="form" onSubmit={save}>
        <label>Title<input className="input" value={f.title} onChange={set('title')} required /></label>
        <label>Developer<input className="input" value={f.developer} onChange={set('developer')} /></label>
        <label>Publisher<input className="input" value={f.publisher} onChange={set('publisher')} /></label>
        <label>Release date (YYYY, YYYY-MM or YYYY-MM-DD)<input className="input" value={f.releaseDate} onChange={set('releaseDate')} /></label>
        <label>Genres (comma separated)<input className="input" value={f.genres} onChange={set('genres')} /></label>
        <label>Description<textarea rows={3} value={f.description} onChange={set('description')} /></label>
        <label>Cover image URL (https only)<input className="input" value={f.coverUrl} onChange={set('coverUrl')} /></label>
        <label>Official page URL (https only)<input className="input" value={f.officialUrl} onChange={set('officialUrl')} /></label>
        {err && <div className="notice err" role="alert">{err}</div>}
        <div className="actions"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary">Save</button></div>
      </form>
    </Modal>
  );
}

function StoreModal({ game, onClose, onDone }: { game: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ platform: 'manual', externalId: '', executable: '', installPath: '' });
  const [err, setErr] = useState<string | null>(null);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(null);
    try { await api(`/games/${game.id}/stores/${f.platform}`, { method: 'PUT', json: { externalId: f.externalId || undefined, executable: f.executable || undefined, installPath: f.installPath || undefined } }); toast('Store saved', 'ok'); onDone(); }
    catch (x: any) { setErr(x.message); }
  };
  return (
    <Modal title="Add or update a store" onClose={onClose}>
      <form className="form" onSubmit={save}>
        <label>Store<select value={f.platform} onChange={set('platform')}>{STORE_IDS.map(p => <option key={p} value={p}>{PLATFORM_SHORT[p]}</option>)}</select></label>
        <label>Store id (e.g. Steam app id; optional)<input className="input" value={f.externalId} onChange={set('externalId')} /></label>
        <label>Executable (full path; optional)<input className="input" value={f.executable} onChange={set('executable')} /></label>
        <label>Install folder (optional)<input className="input" value={f.installPath} onChange={set('installPath')} /></label>
        {err && <div className="notice err" role="alert">{err}</div>}
        <div className="actions"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary">Save</button></div>
      </form>
    </Modal>
  );
}

export function GameDetailPage({ id, back }: { id: number; back: () => void }) {
  const toast = useToast();
  const g = useAsync<any>(() => api(`/games/${id}`), [id]);
  const meta = useAsync<any>(() => api('/meta'), []);
  const [store, setStore] = useState<string>('');
  const [confirmDel, setConfirmDel] = useState(false);
  const [notes, setNotes] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [storing, setStoring] = useState(false);
  const [removeStore, setRemoveStore] = useState<string | null>(null);

  if (g.error) return <div className="page"><button className="btn" onClick={back}>← Library</button><ErrorBox message={g.error} retry={g.reload} /></div>;
  if (!g.data) return <div className="page"><div className="skeleton" style={{ height: 280 }} /></div>;
  const game = g.data;
  const demo = game.origin === 'demo';
  const chosen = game.ownerships.find((o: any) => o.platform === store) ?? game.ownerships.find((o: any) => o.installed) ?? game.ownerships[0];
  const patch = async (body: any) => { try { await api(`/games/${id}`, { method: 'PATCH', json: body }); g.reload(); } catch (e: any) { toast(e.message, 'err'); } };
  const play = async () => {
    const r = await api(`/games/${id}/launch`, { json: { platform: chosen?.platform } }).catch((e: any) => ({ ok: false, message: e.message }));
    toast(r.message, r.ok ? 'ok' : 'err'); setTimeout(g.reload, 600);
  };
  const request = async (kind: 'install' | 'update') => {
    try { const j = await api('/jobs', { json: { gameId: id, platform: chosen.platform, kind } }); toast(j.message ?? 'Requested', j.status === 'failed' ? 'err' : 'ok'); }
    catch (e: any) { toast(e.message, 'err'); }
  };
  const refreshReviews = async () => {
    try { const r = await api(`/games/${id}/reviews/refresh`, { json: { force: true } }); toast(r.updated.length ? `Updated: ${r.updated.join(', ')}` : r.messages[0], r.updated.length ? 'ok' : 'info'); g.reload(); }
    catch (e: any) { toast(e.message, 'err'); }
  };
  const measure = async () => {
    try { const r = await api(`/games/${id}/measure`, { json: { platform: chosen.platform } }); toast(r.bytes === null ? 'Folder too large to measure here.' : `Measured ${fmtBytes(r.bytes)}`, r.bytes === null ? 'info' : 'ok'); g.reload(); }
    catch (e: any) { toast(e.message, 'err'); }
  };
  const toggleCol = async (cid: number, on: boolean) => { await api(`/collections/${cid}/games/${id}`, { method: on ? 'PUT' : 'DELETE' }); g.reload(); };
  const openFolder = async () => { const r = await api('/open-folder', { json: { path: chosen.installPath } }); toast(r.message, r.ok ? 'ok' : 'err'); };
  const canPlay = !!chosen && !demo;
  const needsLauncherNote = chosen && chosen.platform !== 'manual';

  return (
    <div className="page">
      <button className="btn ghost sm" onClick={back} style={{ position: 'relative', zIndex: 2 }}>← Back</button>
      <div className="hero" style={{ marginTop: 10 }}>
        <div className="hero-art cover" style={artStyle(game.title)}><ArtImage urls={artCandidates(game, 'hero')} /></div>
        <div className="detail-layout">
          <Cover game={game} />
          <div>
            {demo && <span className="chip tag-warn" style={{ marginBottom: 8 }}>DEMO DATA — fictional</span>}
            <h1 style={{ fontSize: 34 }}>{game.title}</h1>
            <div className="card-meta" style={{ margin: '6px 0 14px' }}>{game.ownerships.map((o: any) => <PlatformChip key={o.id} id={o.platform} />)}
              {game.genres.map((x: string) => <span key={x} className="chip">{x}</span>)}</div>
            <div className="toolbar" style={{ marginBottom: 0 }}>
              {game.ownerships.length > 1 && (
                <select aria-label="Choose store" value={chosen?.platform} onChange={e => setStore(e.target.value)}>
                  {game.ownerships.map((o: any) => <option key={o.id} value={o.platform}>Use {PLATFORM_SHORT[o.platform]}</option>)}</select>)}
              <button className="btn primary" disabled={!canPlay || !chosen?.installed && chosen?.platform === 'manual'} onClick={play} title={demo ? 'Demo entries cannot launch' : undefined}><Icon n="play" size={15} />Play</button>
              {chosen && !chosen.installed && chosen.platform !== 'manual' && <button className="btn" disabled={demo} onClick={() => request('install')}>Install</button>}
              {chosen?.updateStatus === 'update-available' && <button className="btn" disabled={demo} onClick={() => request('update')} title="Alload cannot start the update itself. This opens the launcher's downloads page.">Open {PLATFORM_SHORT[chosen.platform]} updates</button>}
              {chosen?.storeUrl && <a className="btn" href={chosen.storeUrl} target="_blank" rel="noreferrer noopener"><Icon n="external" size={15} />Open store page</a>}
              <button className={`btn ${game.favorite ? 'primary' : ''}`} onClick={() => patch({ favorite: !game.favorite })} aria-pressed={game.favorite}>{game.favorite ? '★ Starred' : '☆ Star'}</button>
              <button className="btn" title="Hide this game from your library (for example a game from someone else's account)" onClick={async () => { await patch({ hidden: !game.hidden }); toast(game.hidden ? 'The game is shown again.' : 'Hidden. You can show it again in Settings → Hidden games.', 'ok'); }}>{game.hidden ? 'Show in library' : 'Not my game'}</button>
            </div>
            {needsLauncherNote && <p className="muted small" style={{ marginTop: 10 }}>Alload hands launch, install and update requests to the official launcher. It cannot confirm the game actually started or finished updating.</p>}
          </div>
        </div>
      </div>

      <div className="detail-grid">
        <div>
          <div className="section panel"><h2>About</h2>
            <p>{game.description ?? <span className="muted">No description available. Metadata providers are not configured yet.</span>}</p>
            <dl className="kv">
              <dt>Developer</dt><dd>{game.developer ?? <span className="muted">Unknown</span>}</dd>
              <dt>Publisher</dt><dd>{game.publisher ?? <span className="muted">Unknown</span>}</dd>
              <dt>Release date</dt><dd>{fmtDate(game.releaseDate)}</dd>
              <dt>Added</dt><dd>{fmtDate(game.addedAt)}</dd>
              <dt>System requirements</dt><dd className="muted">Not available</dd>
              <dt>Editions / DLC</dt><dd className="muted">Not available</dd>
            </dl>
          </div>
          <div className="section panel"><h2>Where you own it</h2>
            <table className="table"><thead><tr><th>Store</th><th>Status</th><th>Location</th><th>Size</th><th>Update</th></tr></thead><tbody>
              {game.ownerships.map((o: any) => (
                <tr key={o.id}><td><PlatformChip id={o.platform} /></td>
                  <td>{o.installed ? <span className="chip tag-good">Installed</span> : <span className="chip">Not installed</span>}{o.pathStatus === 'missing' && <span className="chip tag-bad" style={{ marginLeft: 6 }}>Folder missing</span>}</td>
                  <td className="small" style={{ wordBreak: 'break-all' }}>{o.installPath ?? <span className="muted">—</span>}</td>
                  <td>{fmtBytes(o.installSizeBytes)}</td>
                  <td>{o.updateStatus === 'update-available' ? <span className="chip tag-warn">Update available</span> : <span className="chip" title="Alload cannot verify this for this store">Unknown</span>}</td></tr>))}
            </tbody></table>
            {chosen?.installPath && !demo && <><button className="btn sm" style={{ marginTop: 12 }} onClick={openFolder}><Icon n="folder" size={15} />Open install folder</button> <button className="btn sm" style={{ marginTop: 12 }} onClick={measure}>Measure size</button></>}
            <div style={{ marginTop: 12, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="btn sm" onClick={() => setStoring(true)}><Icon n="plus" size={14} />Add / update store</button>
              {game.ownerships.length > 1 && game.ownerships.map((o: any) => <button key={o.id} className="btn sm danger" onClick={() => setRemoveStore(o.platform)}>Remove {PLATFORM_SHORT[o.platform]}</button>)}</div>
          </div>
          <div className="section panel"><div className="section-head"><h2>Reviews</h2>
            <button className="btn sm" disabled={demo} onClick={refreshReviews}><Icon n="refresh" size={14} />Refresh</button></div>
            {game.reviews.length === 0 ? <p className="muted">No review data yet. Press Refresh to fetch Steam user reviews (needs a Steam app id). See <a href="#/reviews">Reviews</a> for other sources. Alload never invents scores.</p>
              : <table className="table"><thead><tr><th>Source</th><th>Score</th><th>Reviews</th></tr></thead><tbody>
                {game.reviews.map((r: any) => (
                  <tr key={r.source}><td>{r.url ? <a href={r.url} target="_blank" rel="noreferrer noopener">{r.sourceName}</a> : r.sourceName}{r.origin === 'demo' && <span className="chip tag-warn" style={{ marginLeft: 6 }}>demo</span>}</td>
                    <td><b>{r.score}</b> <span className="muted">{r.scaleLabel}</span></td><td>{r.reviewCount?.toLocaleString() ?? '—'}</td></tr>))}
              </tbody></table>}
          </div>
        </div>
        <div>
          <div className="section panel"><h2>Your activity</h2>
            <dl className="kv"><dt>Playtime</dt><dd>{fmtHours(game.playtimeSeconds)}</dd><dt>Last played</dt><dd>{game.lastPlayedAt ? fmtAgo(game.lastPlayedAt) : 'Never'}</dd>
              <dt>Status</dt><dd><select value={game.completion ?? ''} onChange={e => patch({ completion: e.target.value || null })} aria-label="Completion status">
                <option value="">Not set</option><option value="not-started">Not started</option><option value="playing">Playing</option><option value="completed">Completed</option><option value="dropped">Dropped</option></select></dd></dl>
            <p className="muted small">Playtime for manually added games is tracked by Alload. For store games it only counts imported values; launcher-run sessions are not tracked.</p>
          </div>
          <div className="section panel"><h2>Your rating</h2>
            <div className="stars" role="radiogroup" aria-label="Your rating out of 10">{Array.from({ length: 10 }, (_, i) => (
              <button key={i} className={(game.userRating ?? 0) > i ? 'on' : ''} onClick={() => patch({ userRating: game.userRating === i + 1 ? null : i + 1 })} aria-label={`${i + 1} of 10`}>★</button>))}</div>
            <label className="form" style={{ marginTop: 14 }}><span className="muted small">Notes</span>
              <textarea rows={4} value={notes ?? game.notes ?? ''} onChange={e => setNotes(e.target.value)} onBlur={() => notes !== null && notes !== (game.notes ?? '') && patch({ notes })} placeholder="Private notes, saved on this device" /></label>
          </div>
          <div className="section panel"><h2>Collections</h2>
            {meta.data?.collections.length ? meta.data.collections.map((c: any) => (
              <label key={c.id} style={{ display: 'flex', gap: 8, margin: '6px 0' }}><input type="checkbox" checked={game.collections.includes(c.id)} onChange={e => toggleCol(c.id, e.target.checked)} />{c.name}</label>))
              : <p className="muted small">No collections yet. Create one from Settings.</p>}
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}><button className="btn" onClick={() => setEditing(true)} disabled={demo} title={demo ? 'Demo entries are read-only' : undefined}>Edit details</button>
            <button className="btn danger" onClick={() => setConfirmDel(true)}>Remove from Alload…</button></div>
        </div>
      </div>
      {editing && <EditModal game={game} onClose={() => setEditing(false)} onDone={() => { setEditing(false); g.reload(); }} />}
      {storing && <StoreModal game={game} onClose={() => setStoring(false)} onDone={() => { setStoring(false); g.reload(); }} />}
      {removeStore && <Confirm danger title={`Remove ${PLATFORM_SHORT[removeStore]} from ${game.title}?`} confirmLabel="Remove store" body="Only Alload's link to that store is removed. Nothing is uninstalled."
        onNo={() => setRemoveStore(null)} onYes={async () => { const sp = removeStore; setRemoveStore(null); try { await api(`/games/${id}/stores/${sp}?confirm=1`, { method: 'DELETE' }); g.reload(); } catch (e: any) { toast(e.message, 'err'); } }} />}
      {confirmDel && <Confirm danger title={`Remove ${game.title}?`} confirmLabel="Remove from Alload"
        body={<>This removes the entry, your notes and rating from Alload. <b>Game files and save data are not touched.</b></>}
        onNo={() => setConfirmDel(false)} onYes={async () => { await api(`/games/${id}?confirm=1`, { method: 'DELETE' }); toast('Removed', 'ok'); back(); }} />}
    </div>
  );
}
