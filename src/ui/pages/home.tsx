import { api, fmtAgo, fmtHours, PLATFORM_COLORS } from '../api';
import { Empty, ErrorBox, GameCard, GameRow, Icon, Skeletons, useAsync } from '../components';

export function HomePage({ open }: { open: (id: number) => void }) {
  const games = useAsync<any[]>(() => api('/games?sort=last-played&dir=desc'), []);
  const added = useAsync<any[]>(() => api('/games?sort=added&dir=desc'), []);
  const updates = useAsync<any[]>(() => api('/updates'), []);
  const jobs = useAsync<any[]>(() => api('/jobs'), []);
  const platforms = useAsync<any[]>(() => api('/platforms'), []);

  if (games.error) return <div className="page"><ErrorBox message={games.error} retry={games.reload} /></div>;
  const played = (games.data ?? []).filter(g => g.lastPlayedAt);
  const cont = played.filter(g => g.ownerships.some((o: any) => o.installed)).slice(0, 8);
  const active = (jobs.data ?? []).filter(j => j.status === 'queued' || j.status === 'requested');
  const pendingConfirmed = (updates.data ?? []).filter(u => u.status === 'update-available');
  const empty = games.data && games.data.length === 0;

  return (
    <div className="page">
      <h1>Welcome back</h1>
      <p className="sub">Every game. One library. One place to manage it all.</p>

      {empty && <Empty title="Nothing here yet">
        <p>Scan your installed Steam or Epic games, add a game manually, or try the demo dataset.</p>
        <a className="btn primary" href="#/platforms">Scan for games</a> <a className="btn" href="#/settings">Load demo data</a></Empty>}

      {!empty && <>
        <div className="section"><div className="section-head"><h2>Continue playing</h2></div>
          {games.loading ? <Skeletons n={6} /> : cont.length === 0 ? <p className="muted">Nothing played yet.</p>
            : <div className="hscroll">{cont.map(g => <GameCard key={g.id} game={g} onOpen={open} starOnHover />)}</div>}</div>

        <div className="stats">
          <div className="stat"><span className="muted">Games in library</span><b>{games.data?.length ?? '—'}</b></div>
          <div className="stat"><span className="muted">Updates reported by stores</span><b>{pendingConfirmed.length}</b></div>
          <div className="stat"><span className="muted">Requests handed to launchers</span><b>{active.length}</b></div>
          <div className="stat"><span className="muted">Total playtime</span><b>{fmtHours((games.data ?? []).reduce((s, g) => s + g.playtimeSeconds, 0))}</b></div>
        </div>

        <div className="section"><div className="section-head"><h2>Games needing updates</h2><a href="#/downloads">Open Downloads &amp; Updates</a></div>
          {pendingConfirmed.length === 0 ? <p className="muted">No updates are currently reported by your launchers. (Alload can only see updates that a launcher itself has flagged.)</p>
            : <div className="list">{pendingConfirmed.slice(0, 5).map(u => <GameRow key={u.game.id + u.platform} game={u.game} onOpen={open} starOnHover right={<span className="chip tag-warn">Update available</span>} />)}</div>}</div>

        <div className="section"><div className="section-head"><h2>Active requests</h2></div>
          {active.length === 0 ? <p className="muted">No install or update requests in progress.</p>
            : <div className="list">{active.map(j => <div key={j.id} className="panel"><b>{j.gameTitle}</b> <span className="chip">{j.kind}</span> <span className="chip tag-exp">{j.status}</span><div className="muted small">{j.message}</div></div>)}</div>}</div>

        <div className="section"><div className="section-head"><h2>Recently added</h2></div>
          <div className="hscroll">{(added.data ?? []).slice(0, 8).map(g => <GameCard key={g.id} game={g} onOpen={open} starOnHover />)}</div></div>
      </>}

      <div className="section"><div className="section-head"><h2>Your stores</h2><a href="#/platforms">Manage</a></div>
        <div className="hscroll" style={{ flexWrap: 'wrap' }}>{(platforms.data ?? []).filter(p => p.id !== 'manual').map(p => (
          <a key={p.id} href="#/platforms" className="panel" style={{ textDecoration: 'none', color: 'inherit', width: 190 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span data-plat={p.id} style={{ width: 10, height: 10, background: PLATFORM_COLORS[p.id] }} /><b>{p.name}</b></div>
            <div className="muted small" style={{ marginTop: 6 }}>{p.launcherInstalled === null ? 'Launcher: unknown' : p.launcherInstalled ? 'Launcher found' : 'Launcher not found'}</div>
            <div className="muted small">{p.gameCount} game{p.gameCount === 1 ? '' : 's'} · synced {fmtAgo(p.lastSyncAt)}</div></a>))}</div></div>
      <span hidden><Icon n="home" /></span>
    </div>
  );
}
