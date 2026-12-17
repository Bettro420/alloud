import { createContext, useCallback, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { api, PLATFORM_COLORS, PLATFORM_SHORT, ApiError } from './api';

/* ---------- Icons (original, simple stroke set) ---------- */
const P: Record<string, string> = {
  home: 'M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10',
  library: 'M4 4h4v16H4zM10 4h4v16h-4zM16 6l4-1 2 15-4 1z',
  discover: 'M12 3a9 9 0 100 18 9 9 0 000-18zM15.5 8.5l-2 5-5 2 2-5z',
  download: 'M12 4v11m0 0l-4-4m4 4l4-4M5 20h14',
  star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z',
  storage: 'M4 7c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zm0 0v5c0 1.7 3.6 3 8 3s8-1.3 8-3V7m-16 5v5c0 1.7 3.6 3 8 3s8-1.3 8-3v-5',
  plug: 'M9 3v5M15 3v5M6 8h12v3a6 6 0 01-12 0zM12 17v4',
  settings: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19 12l2-1.5-2-3.5-2.4.8a7 7 0 00-1.6-.9L14.6 4h-4l-.4 2.9a7 7 0 00-1.6.9L6.2 7 4.2 10.5 6.2 12a7 7 0 000 1.9L4.2 15.5l2 3.5 2.4-.8c.5.4 1 .7 1.6.9l.4 2.9h4l.4-2.9c.6-.2 1.1-.5 1.6-.9l2.4.8 2-3.5-2-1.6c.1-.6.1-1.3 0-1.9z',
  search: 'M11 4a7 7 0 100 14 7 7 0 000-14zM21 21l-4.3-4.3',
  play: 'M7 4l13 8-13 8z', grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z', list: 'M4 6h16M4 12h16M4 18h16',
  plus: 'M12 5v14M5 12h14', folder: 'M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z',
  check: 'M5 12l5 5 9-10', games: 'M6 9h12a3 3 0 013 3v3a3 3 0 01-5.2 2L14 15h-4l-1.8 2A3 3 0 013 15v-3a3 3 0 013-3zM8 11v3M6.5 12.5h3M15.5 12h.01M17.5 13.5h.01',
  live: 'M4 8a2 2 0 012-2h12a2 2 0 012 2v8a2 2 0 01-2 2H6a2 2 0 01-2-2zM10 9.5l4.5 2.5-4.5 2.5z', spark: 'M13 2L5 13h6l-1 9 8-11h-6z',
  pause: 'M8 5v14M16 5v14', user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21a8 8 0 0116 0', eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 100-6 3 3 0 000 6z', eyeoff: 'M3 3l18 18M10.6 10.6a2 2 0 002.8 2.8M9.9 5.2A10 10 0 0112 5c6.5 0 10 7 10 7a17 17 0 01-3.2 4.2M6.6 6.6A17 17 0 002 12s3.5 7 10 7a10 10 0 005.4-1.6', x: 'M6 6l12 12M18 6L6 18', refresh: 'M20 12a8 8 0 10-2.3 5.7M20 5v6h-6', external: 'M14 4h6v6M20 4l-9 9M18 14v5H5V6h5',
};
export const Icon = ({ n, size = 18 }: { n: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={P[n] ?? ''} /></svg>
);

/* ---------- Toasts ---------- */
type Toast = { id: number; msg: string; kind: 'info' | 'ok' | 'err' };
const ToastCtx = createContext<(msg: string, kind?: Toast['kind']) => void>(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((msg: string, kind: Toast['kind'] = 'info') => {
    const id = Date.now() + Math.random();
    setItems(t => [...t, { id, msg, kind }]);
    setTimeout(() => setItems(t => t.filter(x => x.id !== id)), kind === 'err' ? 7000 : 4500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">{items.map(t => <div key={t.id} className={`toast ${t.kind}`}>{t.msg}</div>)}</div>
    </ToastCtx.Provider>
  );
}

/* ---------- Data hook ---------- */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setState(s => ({ ...s, loading: true, error: null }));
    fn().then(d => live && setState({ data: d, error: null, loading: false }))
      .catch((e: ApiError) => live && setState({ data: null, error: e.message, loading: false }));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { ...state, reload: () => setTick(t => t + 1) };
}

/* ---------- Cover art (generated placeholder; never pretends to be official art) ---------- */
function hash(s: string) { let h = 7; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; }
export function artStyle(title: string) {
  // Flat grey tone (varies per title) with a fine diagonal hatch. No gradients, no colour.
  const l = 17 + (hash(title) % 14);
  return { backgroundColor: `hsl(0 0% ${l}%)`, backgroundImage: 'repeating-linear-gradient(135deg, rgba(255,255,255,.05) 0 2px, transparent 2px 10px)' };
}
const initials = (t: string) => t.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]!.toUpperCase()).join('');

/** Image candidates for a game, best first: its stored artwork, then Steam's store artwork for linked Steam games. */
export function artCandidates(game: any, kind: 'cover' | 'hero' = 'cover'): string[] {
  const out: string[] = [];
  const own = kind === 'hero' ? game.backgroundUrl : game.coverUrl;
  const steam = game.origin !== 'demo' ? (game.ownerships ?? []).find((o: any) => o.platform === 'steam' && /^\d{1,10}$/.test(o.externalId ?? '')) : null;
  const userSet = own && !own.startsWith('https://cdn.cloudflare.steamstatic.com/steam/apps/');
  if (userSet) out.push(own);                                   // a URL you set yourself always wins
  if (steam) {
    out.push(`/art/steam/${steam.externalId}/${kind}`);          // art the Steam client already downloaded on this PC
    const base = `https://cdn.cloudflare.steamstatic.com/steam/apps/${steam.externalId}`;
    out.push(kind === 'hero' ? `${base}/library_hero.jpg` : `${base}/library_600x900.jpg`);
  }
  if (own && !userSet) out.push(own);
  if (steam) { out.push(`/art/steam/${steam.externalId}/header`, `https://cdn.cloudflare.steamstatic.com/steam/apps/${steam.externalId}/header.jpg`); }
  else if (own && !out.includes(own)) out.push(own);
  return [...new Set(out)];
}
export const coverSrc = (game: any, kind: 'cover' | 'hero' = 'cover') => artCandidates(game, kind)[0] ?? null;

/** Shows the first image that loads; falls through the candidate list on errors, then to the generated placeholder. */
export function ArtImage({ urls, className }: { urls: string[]; className?: string }) {
  const key = urls.join('|');
  const [i, setI] = useState(0);
  useEffect(() => setI(0), [key]);
  if (i >= urls.length) return null;
  return <img className={className} src={urls[i]} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setI(n => n + 1)} />;
}

export function Cover({ game, children }: { game: any; children?: ReactNode }) {
  const urls = artCandidates(game);
  const key = urls.join('|');
  const [i, setI] = useState(0);
  useEffect(() => { setI(0); }, [key]);
  const show = i < urls.length;
  return (
    <div className="cover" style={artStyle(game.title)}>
      {show ? <img src={urls[i]} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setI(n => n + 1)} /> : <><span className="initials">{initials(game.title)}</span><span className="noart">No artwork</span></>}
      {children}
    </div>
  );
}

export function PlatformChip({ id }: { id: string }) {
  return <span className="chip plat" data-plat={id} style={{ '--pc': PLATFORM_COLORS[id] ?? '#a6a6a6' } as CSSProperties}><span className="dot" />{PLATFORM_SHORT[id] ?? id}</span>;
}

/** Empty star by default; click to star a game (starred games are listed first in the library). */
export function StarButton({ game, onChanged, className = 'star-btn' }: { game: any; onChanged?: () => void; className?: string }) {
  const [on, setOn] = useState(!!game.favorite);
  useEffect(() => setOn(!!game.favorite), [game.favorite]);
  const toggle = async (e: { stopPropagation(): void; preventDefault(): void }) => {
    e.stopPropagation(); e.preventDefault();
    const next = !on; setOn(next);
    try { await api(`/games/${game.id}`, { method: 'PATCH', json: { favorite: next } }); onChanged?.(); } catch { setOn(!next); }
  };
  return <button type="button" className={`${className}${on ? ' on' : ''}`} aria-pressed={on} aria-label={on ? `Remove star from ${game.title}` : `Star ${game.title}`} onClick={toggle}>{on ? '★' : '☆'}</button>;
}

export function GameCard({ game, onOpen, onStarred, starOnHover }: { game: any; onOpen: (id: number) => void; onStarred?: () => void; starOnHover?: boolean }) {
  const installed = game.ownerships.some((o: any) => o.installed);
  const update = game.ownerships.some((o: any) => o.updateStatus === 'update-available');
  return (
    <div className={`card-wrap${starOnHover ? ' hover-star' : ''}`}><StarButton game={game} onChanged={onStarred} />
    <button className="card" onClick={() => onOpen(game.id)} aria-label={`Open ${game.title}`}>
      <Cover game={game}>
        <span className="plat-stripe" data-plat="stripe" aria-hidden="true">{game.ownerships.map((o: any) => <i key={o.id} style={{ background: PLATFORM_COLORS[o.platform] ?? '#a6a6a6' }} />)}</span>
        <span className="corner">
          {game.origin === 'demo' && <span className="pill" style={{ color: 'var(--warn)' }}>DEMO</span>}
          {update && <span className="pill" style={{ color: 'var(--warn)' }}>Update</span>}
          {installed && <span className="pill" style={{ color: 'var(--good)' }}>Installed</span>}
        </span>
      </Cover>
      <div className="card-title">{game.title}</div>
      <div className="card-meta">{game.ownerships.map((o: any) => <PlatformChip key={o.id} id={o.platform} />)}</div>
    </button></div>
  );
}

export function GameRow({ game, onOpen, right, onStarred, starOnHover }: { game: any; onOpen: (id: number) => void; right?: ReactNode; onStarred?: () => void; starOnHover?: boolean }) {
  return (
    <div className={`row-wrap${starOnHover ? ' hover-star' : ''}`}><StarButton game={game} onChanged={onStarred} className="star-btn sm" />
    <button className="row" onClick={() => onOpen(game.id)}>
      <Cover game={game} />
      <div style={{ minWidth: 0 }}>
        <div style={{ fontWeight: 600 }}>{game.title}</div>
        <div className="card-meta">{game.ownerships.map((o: any) => <PlatformChip key={o.id} id={o.platform} />)}
          {game.genres.slice(0, 2).map((g: string) => <span key={g} className="muted small">{g}</span>)}</div>
      </div>
      <div>{right}</div>
    </button></div>
  );
}

export const Skeletons = ({ n = 8 }: { n?: number }) => (
  <div className="grid" aria-busy="true" aria-label="Loading">{Array.from({ length: n }, (_, i) => <div key={i}><div className="skeleton" style={{ aspectRatio: '3/4' }} /><div className="skeleton" style={{ height: 14, marginTop: 10, width: '70%' }} /></div>)}</div>
);

export const Empty = ({ title, children }: { title: string; children?: ReactNode }) => <div className="empty"><h3>{title}</h3><div>{children}</div></div>;
export const ErrorBox = ({ message, retry }: { message: string; retry?: () => void }) => (
  <div className="notice err" role="alert">{message} {retry && <button className="btn sm" onClick={retry} style={{ marginLeft: 10 }}>Retry</button>}</div>
);

/* ---------- Modal / confirm ---------- */
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('input,textarea,select,button')?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('keydown', key); prev?.focus?.(); };
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} ref={ref}><div className="modal-inner"><h3>{title}</h3>{children}</div></div>
    </div>
  );
}

export function Confirm({ title, body, confirmLabel, danger, onYes, onNo }: { title: string; body: ReactNode; confirmLabel: string; danger?: boolean; onYes: () => void; onNo: () => void }) {
  return (
    <Modal title={title} onClose={onNo}>
      <div className="muted">{body}</div>
      <div className="actions"><button className="btn" onClick={onNo}>Cancel</button><button className={`btn ${danger ? 'danger' : 'primary'}`} onClick={onYes}>{confirmLabel}</button></div>
    </Modal>
  );
}
