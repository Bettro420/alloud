import { useEffect } from 'react';
import { api, fmtAgo, fmtHours } from '../api';
import { Empty, ErrorBox, GameCard, GameRow, Skeletons, useAsync } from '../components';
import { StreamCard } from './streams';
import { useCloudUser, useFriendships } from '../cloud/firebase';
import { activeStreak, localDay } from '../cloud/logic';

export function HomePage({ open }: { open: (id: number) => void }) {
  const sum = useAsync<any>(() => api('/home'), []);
  const games = useAsync<any[]>(() => api('/games?sort=last-played&dir=desc'), []);
  const added = useAsync<any[]>(() => api('/games?sort=added&dir=desc'), []);
  const updates = useAsync<any[]>(() => api('/updates'), []);
  const streams = useAsync<any>(() => api('/streams'), []);
  const news = useAsync<any[]>(() => api('/news'), []);
  const cloudUser = useCloudUser();
  const friends = useFriendships(cloudUser.user?.uid ?? null);
  const sparks = cloudUser.user ? friends.list.filter(f => f.status === 'accepted').reduce((a, f) => a + activeStreak(f.streak, localDay()), 0) : null;
  // Keep "playing now" and the hour counters fresh while Home is open.
  useEffect(() => { const t = setInterval(() => sum.reload(), 30000); return () => clearInterval(t); }, []);

  if (games.error) return <div className="page"><ErrorBox message={games.error} retry={games.reload} /></div>;
  const s = sum.data;
  const played = (games.data ?? []).filter(g => g.lastPlayedAt);
  const cont = played.filter(g => g.ownerships.some((o: any) => o.installed)).slice(0, 8);
  const pending = (updates.data ?? []).filter(u => u.status === 'update-available');
  const empty = games.data && games.data.length === 0;
  const live = streams.data?.live ?? [];

  return (
    <div className="page">
      <h1>Welcome back</h1>
      <p className="sub">Every game. One library. One place to manage it all.</p>

      <div className="stats home-stats">
        <a className="stat" href="#/library"><span>Hours in games</span><b>{s ? fmtHours(s.gameSeconds) : '—'}</b>
          <em>{s ? (s.gameSecondsWeek > 0 ? `${fmtHours(s.gameSecondsWeek)} this week` : 'Measured by Alload while games run') : ''}</em></a>
        <a className="stat" href="#/streams"><span>Hours watching streams</span><b>{s ? fmtHours(s.streamSeconds) : '—'}</b>
          <em>{s && s.streamSecondsWeek > 0 ? `${fmtHours(s.streamSecondsWeek)} this week` : 'Counted in Alload’s player'}</em></a>
        <a className="stat" href="#/spark"><span>Sparks</span><b>{sparks === null ? '—' : `⚡ ${sparks}`}</b><em>{sparks === null ? 'Sign in to use Spark' : 'Days in a row with friends'}</em></a>
        <a className="stat" href="#/library"><span>Games</span><b>{s?.games ?? '—'}</b><em>{s ? `${s.installed} installed · ${s.starred} starred` : ''}</em></a>
        <a className="stat" href="#/downloads"><span>Updates waiting</span><b>{s?.updates ?? '—'}</b><em>Reported by your launchers</em></a>
        <a className="stat" href="#/dm"><span>Downloads</span><b>{s?.activeDownloads ?? '—'}</b><em>In progress or queued</em></a>
      </div>

      {s?.playingNow?.length > 0 && <div className="section"><div className="section-head"><h2>Playing now</h2></div>
        <div className="list">{s.playingNow.map((p: any) => <button key={p.gameId} className="row now-playing" onClick={() => open(p.gameId)}>
          <span className="live-dot" data-plat="live" aria-hidden="true" /><b>{p.title}</b><span className="muted">{fmtHours(p.seconds)} this session</span></button>)}</div></div>}

      <div className="section"><div className="section-head"><h2>Live now</h2><a href="#/streams">Open Live Streams</a></div>
        {!streams.data ? <p className="muted">Loading…</p>
          : !streams.data.connected ? <p className="muted">Connect Twitch in <a href="#/streams">Live Streams</a> to see who you follow is live.</p>
          : live.length === 0 ? <p className="muted">Nobody you follow is live right now.</p>
          : <div className="stream-grid">{live.slice(0, 4).map((x: any) => <StreamCard key={x.channelId} s={x} onChanged={streams.reload} />)}</div>}</div>

      <div className="section"><div className="section-head"><h2>News</h2></div>
        {!news.data ? <p className="muted">Loading…</p> : news.data.length === 0
          ? <p className="muted">No news yet. News comes from Steam for your starred, recently played and installed Steam games.</p>
          : <div className="news">{news.data.map((n: any) => (
            <a key={n.url} className="news-item panel" href={n.url} target="_blank" rel="noreferrer noopener">
              <span className="label">{n.game} · {n.source} · {fmtAgo(n.date)}</span><b>{n.title}</b>{n.summary && <span className="muted small">{n.summary}</span>}</a>))}</div>}</div>

      {empty && <Empty title="No games yet">
        <p>Scan your installed Steam or Epic games, add a game manually, or try the demo dataset.</p>
        <a className="btn primary" href="#/platforms">Scan for games</a> <a className="btn" href="#/settings">Load demo data</a></Empty>}

      {!empty && <>
        <div className="section"><div className="section-head"><h2>Continue playing</h2></div>
          {games.loading ? <Skeletons n={6} /> : cont.length === 0 ? <p className="muted">Nothing played yet.</p>
            : <div className="hscroll">{cont.map(g => <GameCard key={g.id} game={g} onOpen={open} starOnHover />)}</div>}</div>

        <div className="section"><div className="section-head"><h2>Games needing updates</h2><a href="#/downloads">Open Game updates</a></div>
          {pending.length === 0 ? <p className="muted">No updates are currently reported by your launchers. (Alload can only see updates that a launcher itself has flagged.)</p>
            : <div className="list">{pending.slice(0, 5).map(u => <GameRow key={u.game.id + u.platform} game={u.game} onOpen={open} starOnHover right={<span className="chip tag-warn">Update available</span>} />)}</div>}</div>

        <div className="section"><div className="section-head"><h2>Recently added</h2></div>
          <div className="hscroll">{(added.data ?? []).slice(0, 8).map(g => <GameCard key={g.id} game={g} onOpen={open} starOnHover />)}</div></div>
      </>}
    </div>
  );
}
