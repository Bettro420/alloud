import { StrictMode, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api } from './api';
import { Icon, ToastProvider, useAsync } from './components';
import { HomePage } from './pages/home';
import { LibraryPage } from './pages/library';
import { GameDetailPage } from './pages/detail';
import { UpdateBanner } from './updates';
import { DiscoverPage, DownloadsPage, PlatformsPage, ReviewsPage, SettingsPage, StoragePage } from './pages/misc';

const NAV: [string, string, string][] = [
  ['/', 'Home', 'home'], ['/library', 'My Library', 'library'], ['/discover', 'Discover', 'discover'],
  ['/downloads', 'Downloads & Updates', 'download'], ['/reviews', 'Reviews', 'star'], ['/storage', 'Storage', 'storage'],
  ['/platforms', 'Connected Platforms', 'plug'], ['/settings', 'Settings', 'settings'],
];

function useRoute(): [string, (to: string) => void] {
  const get = () => location.hash.replace(/^#/, '') || '/';
  const [r, setR] = useState(get);
  useEffect(() => { const f = () => setR(get()); window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f); }, []);
  return [r, (to: string) => { location.hash = to; }];
}

function App() {
  const [route, go] = useRoute();
  const [search, setSearch] = useState('');
  const [rev, setRev] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const meta = useAsync<any>(() => api('/meta'), [rev]);
  const updates = useAsync<any[]>(() => api('/updates'), [rev, route]);
  const open = useCallback((id: number) => go(`/game/${id}`), []);
  const badge = (updates.data ?? []).filter(u => u.status === 'update-available').length;

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(t.tagName)) { e.preventDefault(); input.current?.focus(); }
    };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, []);

  const gameMatch = route.match(/^\/game\/(\d+)$/);
  let page;
  if (gameMatch) page = <GameDetailPage id={Number(gameMatch[1])} back={() => history.length > 1 ? history.back() : go('/library')} />;
  else if (route === '/library') page = <LibraryPage search={search} open={open} />;
  else if (route === '/discover') page = <DiscoverPage open={open} />;
  else if (route === '/downloads') page = <DownloadsPage open={open} />;
  else if (route === '/reviews') page = <ReviewsPage open={open} />;
  else if (route === '/storage') page = <StoragePage open={open} />;
  else if (route === '/platforms') page = <PlatformsPage />;
  else if (route === '/settings') page = <SettingsPage onChanged={() => setRev(r => r + 1)} />;
  else page = <HomePage open={open} />;

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand"><img className="logo-full" src="/logo-full.png" alt="Alload" /><img className="logo-mark" src="/logo-mark.png" alt="Alload" /><div className="brand-tag">All in one</div><div className="hazard" aria-hidden="true" /></div>
        <nav className="nav" aria-label="Main">
          {NAV.map(([path, label, icon]) => {
            const active = path === '/' ? route === '/' : route === path || (path === '/library' && gameMatch !== null);
            return <a key={path} href={`#${path}`} className={active ? 'active' : ''} aria-current={active ? 'page' : undefined}>
              <Icon n={icon} /><span className="label">{label}</span>
              {path === '/downloads' && badge > 0 && <span className="badge" aria-label={`${badge} updates`}>{badge}</span>}</a>;
          })}
        </nav>
        <div className="sidebar-foot">{meta.data?.demo && <div className="demo-pill" style={{ marginBottom: 8 }}>DEMO MODE</div>}<div>Alload {meta.data?.version ?? ''}</div></div>
      </aside>
      <main className="main">
        <div className="topbar">
          <div className="search"><Icon n="search" size={16} />
            <input ref={input} type="search" placeholder="Search your library" aria-label="Search your library" value={search}
              onChange={e => { setSearch(e.target.value); if (route !== '/library') go('/library'); }}
              onKeyDown={e => { if (e.key === 'Escape') { setSearch(''); input.current?.blur(); } }} /></div>
          <span className="kbd" aria-hidden="true">/</span>
        </div>
        <UpdateBanner />
        {page}
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><ToastProvider><App /></ToastProvider></StrictMode>);
