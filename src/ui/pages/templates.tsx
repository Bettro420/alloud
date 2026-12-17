import { useEffect, useState } from 'react';
import { api, fmtBytes, PLATFORM_COLORS } from '../api';
import { Confirm, Empty, ErrorBox, Icon, Modal, useAsync, useToast } from '../components';

const STORES: [string, string][] = [
  ['steam', 'Steam'], ['epic', 'Epic Games Store'], ['riot', 'Riot Client'], ['battlenet', 'Battle.net'], ['ea', 'EA app'],
  ['ubisoft', 'Ubisoft Connect'], ['gog', 'GOG Galaxy'], ['xbox', 'Xbox / PC Game Pass'], ['amazon', 'Amazon Games'], ['itch', 'itch.io'],
];
const storeName = (id: string) => STORES.find(s => s[0] === id)?.[1] ?? id;
const Swatch = ({ p }: { p: string }) => <span data-plat={p} className="swatch" style={{ background: PLATFORM_COLORS[p] ?? '#a6a6a6' }} />;

/* ---------------- Store accounts ---------------- */
export function StoreAccountsPage() {
  const toast = useToast();
  const list = useAsync<any[]>(() => api('/store-accounts'), []);
  const [f, setF] = useState({ platform: 'riot', name: '', login: '' });
  const [removing, setRemoving] = useState<any>(null);
  const add = async () => { try { await api('/store-accounts', { json: f }); setF({ ...f, name: '', login: '' }); list.reload(); } catch (e: any) { toast(e.message, 'err'); } };
  const groups = STORES.map(([id, name]) => ({ id, name, items: (list.data ?? []).filter(a => a.platform === id) })).filter(g => g.items.length);
  return (
    <div className="page">
      <h1>Store accounts</h1>
      <p className="sub">Your accounts on Steam, Epic, Riot and other stores, so templates know which account a game belongs to. Steam accounts are found on this PC automatically.</p>
      <div className="notice">Alload never asks for or stores passwords. Signing in always happens in the store's own app.</div>
      <div className="panel section"><h2>Add an account</h2>
        <div className="toolbar">
          <select aria-label="Store" value={f.platform} onChange={e => setF({ ...f, platform: e.target.value })}>{STORES.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select>
          <input className="input" placeholder="Name (e.g. Main, Smurf, Brother)" aria-label="Account name" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} />
          <input className="input" placeholder="Login or Riot ID (optional)" aria-label="Login or ID" value={f.login} onChange={e => setF({ ...f, login: e.target.value })} />
          <button className="btn primary" disabled={!f.name.trim()} onClick={add}><Icon n="plus" size={16} />Add</button>
        </div></div>
      {list.error ? <ErrorBox message={list.error} retry={list.reload} /> : groups.length === 0 ? <Empty title="No accounts yet"><p>Add the accounts you use in each store.</p></Empty>
        : groups.map(g => <div key={g.id} className="section"><div className="section-head"><h2><Swatch p={g.id} />{g.name}</h2></div>
          <div className="list">{g.items.map(a => <div key={a.id} className="row friend">
            <b>{a.name}</b>{a.accountId !== a.name && <span className="muted small">{a.accountId}</span>}
            {a.signedIn && <span className="chip">Signed in now</span>}{a.source === 'detected' && <span className="chip">Found on this PC</span>}
            <span className="row-actions">{a.source === 'user' && <button className="btn sm" onClick={() => setRemoving(a)}>Remove</button>}</span></div>)}</div></div>)}
      {removing && <Confirm title={`Remove ${removing.name}?`} confirmLabel="Remove" body="Templates that use it keep working without an account." onNo={() => setRemoving(null)} onYes={async () => { await api(`/store-accounts/${removing.id}`, { method: 'DELETE' }); setRemoving(null); list.reload(); }} />}
    </div>
  );
}

/* ---------------- Templates ---------------- */
function Editor({ initial, onClose }: { initial: any | null; onClose: (saved: boolean) => void }) {
  const toast = useToast();
  const accounts = useAsync<any[]>(() => api('/store-accounts'), []);
  const drives = useAsync<any[]>(() => api('/drives'), []);
  const [t, setT] = useState<any>(initial ?? { name: '', platform: 'steam', accountId: null, drive: null, gameIds: [] });
  const games = useAsync<any[]>(() => api(`/games?platform=${t.platform}&sort=name`), [t.platform]);
  const [q, setQ] = useState('');
  const sel = new Set<number>(t.gameIds);
  const toggle = (id: number) => { const n = new Set(sel); n.has(id) ? n.delete(id) : n.add(id); setT({ ...t, gameIds: [...n] }); };
  const save = async () => {
    try { await api(initial ? `/templates/${initial.id}` : '/templates', { method: initial ? 'PUT' : 'POST', json: t }); onClose(true); } catch (e: any) { toast(e.message, 'err'); }
  };
  const shown = (games.data ?? []).filter(g => !q.trim() || g.title.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <Modal title={initial ? 'Edit template' : 'New install template'} onClose={() => onClose(false)}>
      <div className="form">
        <label>Name<input className="input" value={t.name} onChange={e => setT({ ...t, name: e.target.value })} placeholder="e.g. Gaming PC, Laptop" /></label>
        <label>Store (client)<select value={t.platform} onChange={e => setT({ ...t, platform: e.target.value, accountId: null, gameIds: [] })}>{STORES.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select></label>
        <label>Account<select value={t.accountId ?? ''} onChange={e => setT({ ...t, accountId: e.target.value ? Number(e.target.value) : null })}>
          <option value="">Any / not set</option>{(accounts.data ?? []).filter(a => a.platform === t.platform).map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
        {(accounts.data ?? []).filter(a => a.platform === t.platform).length === 0 && <p className="muted small">No {storeName(t.platform)} accounts yet. Add them under <a href="#/store-accounts">Store accounts</a>.</p>}
        <label>Install to drive<select value={t.drive ?? ''} onChange={e => setT({ ...t, drive: e.target.value || null })}>
          <option value="">Let the launcher decide</option>
          {(drives.data ?? []).map(d => <option key={d.id} value={d.id}>{d.id} · {fmtBytes(d.freeBytes)} free of {fmtBytes(d.totalBytes)}{d.steamLibrary ? ' · Steam library' : ''}</option>)}</select></label>
        <label>Games ({sel.size} chosen)<input className="input" placeholder="Filter games" value={q} onChange={e => setQ(e.target.value)} /></label>
        <div className="pick-list">{games.loading ? <p className="muted">Loading…</p> : shown.length === 0 ? <p className="muted small">No {storeName(t.platform)} games in your library. Use “Check for games” or import your owned games first.</p>
          : shown.map(g => <label key={g.id} className={`pick-row${sel.has(g.id) ? ' on' : ''}`}><input type="checkbox" checked={sel.has(g.id)} onChange={() => toggle(g.id)} />{g.title}
            <span className="muted small">{g.ownerships.find((o: any) => o.platform === t.platform)?.installed ? 'installed here' : ''}</span></label>)}</div>
        <div className="toolbar"><button className="btn primary" onClick={save} disabled={!t.name.trim()}>Save template</button><button className="btn" onClick={() => onClose(false)}>Cancel</button></div>
      </div>
    </Modal>
  );
}

function Plan({ id, onEdit }: { id: number; onEdit: () => void }) {
  const toast = useToast();
  const plan = useAsync<any>(() => api(`/templates/${id}/plan`), [id]);
  const [busy, setBusy] = useState<number | null>(null);
  const install = async (gameId: number) => {
    setBusy(gameId);
    try { const r = await api(`/templates/${id}/install`, { json: { gameId } }); toast(r.message ?? 'Handed to the launcher.', r.status === 'failed' ? 'err' : 'ok'); plan.reload(); }
    catch (e: any) { toast(e.message, 'err'); } finally { setBusy(null); }
  };
  const openLauncher = async (p: string) => { try { const r = await api(`/platforms/${p}/open`, { json: {} }); toast(r.message, r.ok ? 'ok' : 'err'); } catch (e: any) { toast(e.message, 'err'); } };
  if (plan.error) return <ErrorBox message={plan.error} retry={plan.reload} />;
  const d = plan.data; if (!d) return <p className="muted">Loading…</p>;
  const missing = d.games.filter((g: any) => !g.installed);
  return (
    <div className="panel section tpl">
      <div className="section-head"><h2><Swatch p={d.template.platform} />{d.template.name}</h2>
        <span className="row-actions"><button className="btn sm" onClick={onEdit}>Edit</button></span></div>
      <p className="muted">{storeName(d.template.platform)}{d.account ? ` · account ${d.account.name}` : ''}{d.template.drive ? ` · drive ${d.template.drive}` : ''} · {d.games.length - missing.length} of {d.games.length} installed on this PC</p>
      {d.warnings.map((w: string) => <div key={w} className="notice">{w}</div>)}
      {d.driveHint && missing.length > 0 && <p className="small">{d.driveHint}</p>}
      {d.note && <p className="small">{d.note} <button className="btn sm" onClick={() => openLauncher(d.template.platform)}>Open launcher</button></p>}
      <div className="list">{d.games.map((g: any) => <div key={g.gameId} className="row friend">
        <span className={`snap-dot${g.installed ? ' new' : ''}`} aria-hidden="true" /><b>{g.title}</b>
        <span className="muted small">{g.installed ? `Installed${g.drive ? ` on ${g.drive}` : ''}` : g.sizeBytes ? `Not installed · ${fmtBytes(g.sizeBytes)}` : 'Not installed'}</span>
        <span className="row-actions">{g.canInstall && <button className="btn sm primary" disabled={busy !== null} onClick={() => install(g.gameId)}>{busy === g.gameId ? 'Opening…' : 'Install'}</button>}</span></div>)}</div>
      {missing.length > 1 && missing.every((g: any) => g.canInstall) && <p className="muted small">Steam opens one install window per game; click Install for each one and confirm it in Steam.</p>}
    </div>
  );
}

export function TemplatesPage() {
  const list = useAsync<any[]>(() => api('/templates'), []);
  const [editing, setEditing] = useState<any | 'new' | null>(null);
  const [del, setDel] = useState<any>(null);
  const [key, setKey] = useState(0);
  useEffect(() => { setKey(k => k + 1); }, [list.data]);
  return (
    <div className="page">
      <h1>Install templates</h1>
      <p className="sub">Choose a store, an account and the games that belong on this device. Open the template on any PC to see what is missing and install it from the store's own app.</p>
      <div className="toolbar"><button className="btn primary" onClick={() => setEditing('new')}><Icon n="plus" size={16} />New template</button></div>
      <div className="notice">Downloads always run in the official launcher. Alload opens the right install window (Steam) or the launcher, and checks the account and free space first. It cannot pick the drive inside the launcher for you; it tells you which one to choose.</div>
      {list.error ? <ErrorBox message={list.error} retry={list.reload} /> : (list.data ?? []).length === 0 ? <Empty title="No templates yet"><p>Make one, for example “Gaming PC: Steam · Main account · drive D:”.</p></Empty>
        : (list.data ?? []).map(t => <div key={`${t.id}-${key}`}><Plan id={t.id} onEdit={() => setEditing(t)} />
          <div className="toolbar" style={{ marginTop: -8, marginBottom: 18 }}><button className="linklike small" onClick={() => setDel(t)}>Delete template</button></div></div>)}
      {editing && <Editor initial={editing === 'new' ? null : editing} onClose={saved => { setEditing(null); if (saved) list.reload(); }} />}
      {del && <Confirm title={`Delete ${del.name}?`} confirmLabel="Delete" danger body="Only the template is deleted. Installed games stay." onNo={() => setDel(null)} onYes={async () => { await api(`/templates/${del.id}`, { method: 'DELETE' }); setDel(null); list.reload(); }} />}
    </div>
  );
}
