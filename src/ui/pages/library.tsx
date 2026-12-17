import { useState } from 'react';
import { api } from '../api';
import { CheckForGames } from '../sync';
import { Confirm, Empty, ErrorBox, GameCard, GameRow, Icon, Modal, Skeletons, useAsync, useToast, PlatformChip } from '../components';

export function AddGameModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ title: '', executable: '', installPath: '', developer: '', genres: '' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      await api('/games', { json: {
        title: f.title, executable: f.executable || undefined, installPath: f.installPath || undefined,
        developer: f.developer || undefined, genres: f.genres.split(',').map(s => s.trim()).filter(Boolean),
      } });
      toast(`Added ${f.title}`, 'ok'); onDone();
    } catch (x: any) { setErr(x.message); } finally { setBusy(false); }
  };
  return (
    <Modal title="Add a game manually" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label>Title *<input className="input" value={f.title} onChange={set('title')} required /></label>
        <label>Executable path (full path to the game's .exe)<input className="input" placeholder="C:\Games\MyGame\game.exe" value={f.executable} onChange={set('executable')} /></label>
        <label>Install folder (optional)<input className="input" placeholder="C:\Games\MyGame" value={f.installPath} onChange={set('installPath')} /></label>
        <label>Developer<input className="input" value={f.developer} onChange={set('developer')} /></label>
        <label>Genres (comma separated)<input className="input" value={f.genres} onChange={set('genres')} /></label>
        {err && <div className="notice err" role="alert">{err}</div>}
        <div className="actions"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !f.title.trim()}>Add game</button></div>
      </form>
    </Modal>
  );
}

export function LibraryPage({ search, open }: { search: string; open: (id: number) => void }) {
  const [view, setView] = useState<'grid' | 'list'>(() => (localStorage.getItem('alload.view') as any) ?? 'grid');
  const [platform, setPlatform] = useState(''); const [genre, setGenre] = useState(''); const [installed, setInstalled] = useState('');
  const [collection, setCollection] = useState(''); const [sort, setSort] = useState('name');
  const [dir, setDir] = useState<'asc' | 'desc'>('asc');
  const [adding, setAdding] = useState(false);
  const meta = useAsync(() => api('/meta'), []);
  const qs = new URLSearchParams();
  if (search) qs.set('search', search); if (platform) qs.set('platform', platform); if (genre) qs.set('genre', genre);
  if (installed) qs.set('installed', installed); if (collection) qs.set('collection', collection);
  qs.set('sort', sort); qs.set('dir', dir);
  const games = useAsync<any[]>(() => api('/games?' + qs.toString()), [qs.toString()]);
  const platforms = useAsync<any[]>(() => api('/platforms'), []);
  const setViewP = (v: 'grid' | 'list') => { setView(v); try { localStorage.setItem('alload.view', v); } catch { /* ignore */ } };
  const filtered = !!(search || platform || genre || installed || collection);

  return (
    <div className="page">
      <h1>Games</h1>
      <p className="sub">{games.data ? `${games.data.length} game${games.data.length === 1 ? '' : 's'}` : ' '}{filtered ? ' match your filters' : ''}</p>
      <div className="toolbar">
        <select aria-label="Platform" value={platform} onChange={e => setPlatform(e.target.value)}><option value="">All stores</option>
          {platforms.data?.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <select aria-label="Genre" value={genre} onChange={e => setGenre(e.target.value)}><option value="">All genres</option>
          {meta.data?.genres.map((g: string) => <option key={g}>{g}</option>)}</select>
        <select aria-label="Install status" value={installed} onChange={e => setInstalled(e.target.value)}>
          <option value="">Any status</option><option value="installed">Installed</option><option value="not-installed">Not installed</option></select>
        <select aria-label="Collection" value={collection} onChange={e => setCollection(e.target.value)}><option value="">All collections</option>
          {meta.data?.collections.map((c: any) => <option key={c.id} value={c.id}>{c.name} ({c.gameCount})</option>)}</select>
        <select aria-label="Sort by" value={sort} onChange={e => setSort(e.target.value)}>
          <option value="name">Name</option><option value="last-played">Last played</option><option value="playtime">Playtime</option>
          <option value="added">Recently added</option><option value="rating">Rating</option><option value="release">Release date</option></select>
        <button className="btn" onClick={() => setDir(dir === 'asc' ? 'desc' : 'asc')} aria-label="Toggle sort direction">{dir === 'asc' ? '↑ Asc' : '↓ Desc'}</button>
        <div className="seg right" role="group" aria-label="View">
          <button className={view === 'grid' ? 'on' : ''} onClick={() => setViewP('grid')} aria-label="Grid view"><Icon n="grid" size={16} /></button>
          <button className={view === 'list' ? 'on' : ''} onClick={() => setViewP('list')} aria-label="List view"><Icon n="list" size={16} /></button>
        </div>
        <CheckForGames onDone={games.reload} />
        <button className="btn primary" onClick={() => setAdding(true)}><Icon n="plus" size={16} />Add game</button>
      </div>

      {games.error ? <ErrorBox message={games.error} retry={games.reload} />
        : games.loading && !games.data ? <Skeletons />
        : games.data && games.data.length === 0 ? (filtered
          ? <Empty title="No games match">Try clearing a filter or the search.</Empty>
          : <Empty title="Your library is empty">Add a game manually, scan a store from <a href="#/platforms">Connected Platforms</a>, or load the demo dataset in <a href="#/settings">Settings</a>.</Empty>)
        : view === 'grid'
          ? <div className="grid">{games.data!.map(g => <GameCard key={g.id} game={g} onOpen={open} onStarred={games.reload} />)}</div>
          : <div className="list">{games.data!.map(g => <GameRow key={g.id} game={g} onOpen={open} onStarred={games.reload}
              right={<span className="muted small">{g.ownerships.some((o: any) => o.installed) ? 'Installed' : 'Not installed'}</span>} />)}</div>}
      {adding && <AddGameModal onClose={() => setAdding(false)} onDone={() => { setAdding(false); games.reload(); meta.reload(); }} />}
    </div>
  );
}
export { Confirm, PlatformChip };
