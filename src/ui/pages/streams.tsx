import { useEffect, useRef, useState } from 'react';
import { api, fmtAgo } from '../api';
import { Empty, ErrorBox, Icon, useAsync, useToast } from '../components';

const fmtViewers = (n: number) => n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n);

function Star({ on, label, onClick }: { on: boolean; label: string; onClick: () => void }) {
  return <button type="button" className={`star-btn static${on ? ' on' : ''}`} aria-pressed={on} aria-label={on ? `Remove star from ${label}` : `Star ${label}`} onClick={e => { e.preventDefault(); e.stopPropagation(); onClick(); }}>{on ? '★' : '☆'}</button>;
}

export function StreamCard({ s, onChanged }: { s: any; onChanged: () => void }) {
  const toast = useToast();
  const star = async () => { try { await api('/streams/star', { json: { channelId: s.channelId, login: s.login, name: s.name, starred: !s.starred } }); onChanged(); } catch (e: any) { toast(e.message, 'err'); } };
  return (
    <div className="stream">
      <a className="stream-thumb" href={`#/watch/${s.login}`} aria-label={`Watch ${s.name}`}>
        {s.thumbnail ? <img src={s.thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="initials">{s.name.slice(0, 2).toUpperCase()}</span>}
        <span className="live-pill"><span className="live-dot" data-plat="live" aria-hidden="true" />LIVE · {fmtViewers(s.viewers)}</span>
      </a>
      <div className="stream-meta">
        <Star on={s.starred} label={s.name} onClick={star} />
        <div className="stream-text"><b>{s.name}</b><span className="muted small" title={s.title}>{s.title || 'No title'}</span><span className="label">{s.game || 'No category'}</span></div>
      </div>
    </div>
  );
}

function Setup({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const [id, setId] = useState('');
  const save = async () => { try { await api('/twitch/client-id', { method: 'PUT', json: { clientId: id } }); toast('Twitch Client ID saved.', 'ok'); onDone(); } catch (e: any) { toast(e.message, 'err'); } };
  return (
    <div className="panel section"><h2>Set up Twitch (once)</h2>
      <p className="muted">Twitch requires every app to be registered. Until Alload has its own registered app, register one for yourself; it is free and takes two minutes:</p>
      <ol className="steps-list">
        <li>Open <a href="https://dev.twitch.tv/console/apps/create" target="_blank" rel="noreferrer noopener">dev.twitch.tv/console</a> and sign in with Twitch.</li>
        <li>Name: anything (e.g. <code>Alload-yourname</code>). OAuth Redirect URL: <code>http://localhost</code>. Category: <b>Application Integration</b>. Client Type: <b>Public</b>.</li>
        <li>Click Create, open the app, and copy its <b>Client ID</b> here. (No secret is needed.)</li>
      </ol>
      <div className="toolbar"><input className="input" placeholder="Twitch Client ID" aria-label="Twitch Client ID" value={id} onChange={e => setId(e.target.value)} />
        <button className="btn primary" disabled={!id.trim()} onClick={save}>Save</button></div>
    </div>
  );
}

function Connect({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const [code, setCode] = useState<{ userCode: string; uri: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current) clearInterval(timer.current); }, []);
  const start = async () => {
    setBusy(true);
    try {
      const r = await api('/twitch/connect', { json: {} });
      setCode(r);
      timer.current = window.setInterval(async () => {
        try {
          const p = await api('/twitch/poll', { json: {} });
          if (p.state === 'pending') return;
          if (timer.current) clearInterval(timer.current); timer.current = null; setCode(null);
          if (p.state === 'connected') { toast('Twitch connected.', 'ok'); onDone(); }
          else toast(p.state === 'denied' ? 'The sign-in was declined on Twitch.' : 'The code expired. Try again.', 'err');
        } catch (e: any) { if (timer.current) clearInterval(timer.current); timer.current = null; setCode(null); toast(e.message, 'err'); }
      }, 5000);
    } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  };
  return (
    <div className="panel section"><h2>Connect Twitch</h2>
      {!code ? <>
        <p className="muted">You sign in on twitch.tv, not in Alload, so Alload never sees your password. Alload only asks to read who you follow.</p>
        <button className="btn primary" disabled={busy} onClick={start}>Connect Twitch</button></>
        : <>
          <p>Open <a href={code.uri} target="_blank" rel="noreferrer noopener">twitch.tv/activate</a> and enter this code:</p>
          <div className="device-code" aria-live="polite">{code.userCode}</div>
          <p className="muted small">Waiting for you to approve on Twitch… This page updates by itself.</p></>}
    </div>
  );
}

function StarPicker({ starred, onChanged }: { starred: Set<string>; onChanged: () => void }) {
  const toast = useToast();
  const [q, setQ] = useState('');
  const list = useAsync<any[]>(() => api('/streams/followed'), []);
  const items = (list.data ?? []).filter(c => !q.trim() || c.name.toLowerCase().includes(q.trim().toLowerCase()));
  const toggle = async (c: any) => { try { await api('/streams/star', { json: { ...c, starred: !starred.has(c.channelId) } }); onChanged(); } catch (e: any) { toast(e.message, 'err'); } };
  return (
    <div className="panel section"><h2>Star channels you follow</h2>
      <div className="toolbar"><input className="input" placeholder="Filter channels" aria-label="Filter channels" value={q} onChange={e => setQ(e.target.value)} /></div>
      {list.error ? <ErrorBox message={list.error} retry={list.reload} /> : !list.data ? <p className="muted">Loading…</p>
        : <div className="chan-list">{items.map(c => <span key={c.channelId} className="chan"><Star on={starred.has(c.channelId)} label={c.name} onClick={() => toggle(c)} />{c.name}</span>)}
          {items.length === 0 && <span className="muted">No channels.</span>}</div>}
    </div>
  );
}

export function StreamsPage() {
  const toast = useToast();
  const [order, setOrder] = useState<'most' | 'least'>(() => { try { return localStorage.getItem('alload.streamOrder') === 'least' ? 'least' : 'most'; } catch { return 'most'; } });
  const [picker, setPicker] = useState(false);
  const data = useAsync<any>(() => api(`/streams?order=${order}`), [order]);
  useEffect(() => { try { localStorage.setItem('alload.streamOrder', order); } catch { /* ignore */ } }, [order]);
  useEffect(() => { const t = setInterval(() => data.reload(), 60000); return () => clearInterval(t); }, [order]);
  const refresh = async () => { try { await api(`/streams?order=${order}&fresh=1`); data.reload(); } catch (e: any) { toast(e.message, 'err'); } };
  const disconnect = async () => { await api('/twitch/disconnect', { json: {} }); toast('Twitch disconnected. Its sign-in was removed from this PC.', 'ok'); data.reload(); };
  const d = data.data;
  const starredIds = new Set<string>([...(d?.live ?? []).filter((s: any) => s.starred).map((s: any) => s.channelId), ...(d?.starredOffline ?? []).map((c: any) => c.channelId)]);

  return (
    <div className="page">
      <h1>Live Streams</h1>
      <p className="sub">See who you follow is live. Starred streamers are always at the top.</p>
      <div className="toolbar platforms-row">
        <span className="chip plat" data-plat="twitch" style={{ ['--pc' as any]: '#9146ff' }}><span className="dot" />Twitch</span>
        <span className="chip" title="Planned">YouTube · later</span>
        <span className="chip" title="Planned">Kick · later</span>
      </div>
      {data.error ? <ErrorBox message={data.error} retry={data.reload} />
        : !d ? <p className="muted">Loading…</p>
        : !d.configured && !d.connected ? <Setup onDone={data.reload} />
        : !d.connected ? <Connect onDone={data.reload} />
        : <>
          <div className="toolbar">
            <select aria-label="Order" value={order} onChange={e => setOrder(e.target.value as any)}>
              <option value="most">Most viewers first</option><option value="least">Fewest viewers first</option></select>
            <button className="btn" onClick={refresh}><Icon n="refresh" size={16} /> Refresh</button>
            <button className="btn" onClick={() => setPicker(p => !p)}>{picker ? 'Done starring' : '☆ Star channels'}</button>
            <span className="muted small" style={{ marginLeft: 'auto' }}>Signed in as <b>{d.login}</b>{d.fetchedAt ? ` · updated ${fmtAgo(d.fetchedAt)}` : ''} · <button className="linklike" onClick={disconnect}>Disconnect</button></span>
          </div>
          {d.error && <ErrorBox message={d.error} retry={refresh} />}
          {picker && <StarPicker starred={starredIds} onChanged={data.reload} />}
          {d.live.length === 0 ? <Empty title="Nobody is live"><p>None of the channels you follow is streaming right now.</p></Empty>
            : <div className="stream-grid">{d.live.map((s: any) => <StreamCard key={s.channelId} s={s} onChanged={data.reload} />)}</div>}
          {d.starredOffline.length > 0 && <div className="section"><div className="section-head"><h2>Starred · offline</h2></div>
            <div className="chan-list">{d.starredOffline.map((c: any) => <span key={c.channelId} className="chan">
              <Star on label={c.name} onClick={async () => { await api('/streams/star', { json: { ...c, starred: false } }); data.reload(); }} />
              <a href={`https://www.twitch.tv/${c.login}`} target="_blank" rel="noreferrer noopener">{c.name}</a></span>)}</div></div>}
        </>}
    </div>
  );
}

/** Twitch's official embedded player. Watch time is reported in 30-second slices while this view is visible. */
export function WatchPage({ login }: { login: string }) {
  const ok = /^[a-z0-9_]{1,25}$/.test(login);
  useEffect(() => {
    if (!ok) return;
    const t = setInterval(() => { if (document.visibilityState === 'visible') api('/streams/watch', { json: { channel: login, seconds: 30 } }).catch(() => {}); }, 30000);
    return () => clearInterval(t);
  }, [login]);
  if (!ok) return <div className="page"><ErrorBox message="Unknown channel." /></div>;
  const parents = ['127.0.0.1', 'localhost'].map(p => `&parent=${p}`).join('');
  return (
    <div className="page">
      <div className="toolbar"><a className="btn" href="#/streams">← Back</a><h1 style={{ margin: 0 }}>{login}</h1>
        <a className="btn" style={{ marginLeft: 'auto' }} href={`https://www.twitch.tv/${login}`} target="_blank" rel="noreferrer noopener"><Icon n="external" size={16} /> Open on Twitch</a></div>
      <div className="player"><iframe title={`${login} on Twitch`} src={`https://player.twitch.tv/?channel=${login}${parents}&autoplay=true`} allowFullScreen allow="autoplay; fullscreen" /></div>
      <p className="muted small">If the player stays black, use “Open on Twitch”. Time is counted only while this view is open and visible.</p>
    </div>
  );
}
