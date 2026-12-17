import { useEffect, useState } from 'react';
import { fmtAgo } from '../api';
import { Empty, Icon, Modal, useToast } from '../components';
import { cleanupExpired, cloudConfigured, openSpark, sendSpark, useCloudUser, useFriendships, useInbox, type Friendship } from '../cloud/firebase';
import { activeStreak, localDay, streakAtRisk } from '../cloud/logic';
import { NotConfigured, ReportDialog } from './account';

declare global {
  interface Window { alloadDesktop?: {
    isDesktop: true; setSparkShortcut(a: string | null): Promise<{ ok: boolean; shortcut?: string | null; message?: string }>;
    captureNow(): Promise<Shot>; onSparkCapture(cb: (s: Shot) => void): () => void; notify(t: string, b: string): Promise<boolean>;
  } }
}
export interface Shot { dataUrl: string; width: number; height: number; bytes: number }

const KEY_SHORTCUT = 'alload.spark.shortcut', KEY_QUICK = 'alload.spark.quick';
const DEFAULT_SHORTCUT = 'Control+Alt+S';
const load = (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const save = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };
export const quickFriends = (): string[] => { try { return JSON.parse(load(KEY_QUICK, '[]')); } catch { return []; } };

// A capture waiting for the user to pick friends (shortcut pressed with no quick-send friends chosen).
let pending: Shot | null = null;
const listeners = new Set<() => void>();
const setPending = (s: Shot | null) => { pending = s; listeners.forEach(f => f()); };

/** Mounted once in the app: owns the global shortcut in the desktop app. */
export function SparkAgent() {
  const { user } = useCloudUser();
  const friends = useFriendships(user?.uid ?? null);
  const d = window.alloadDesktop;
  useEffect(() => { if (d && user) d.setSparkShortcut(load(KEY_SHORTCUT, DEFAULT_SHORTCUT)); else if (d) d.setSparkShortcut(null); }, [user?.uid]);
  useEffect(() => {
    if (!d || !user) return;
    return d.onSparkCapture(async shot => {
      const quick = new Set(quickFriends());
      const targets = friends.list.filter(f => f.status === 'accepted' && quick.has(f.other));
      if (!targets.length) { setPending(shot); d.notify('Spark captured', 'Open Alload to choose who gets it.'); location.hash = '/spark'; return; }
      try { const n = await sendSpark(shot.dataUrl, shot, targets); d.notify('Spark sent', `Sent to ${n} friend${n === 1 ? '' : 's'}.`); }
      catch (e: any) { d.notify('Spark not sent', e.message); }
    });
  }, [user?.uid, friends.list]);
  return null;
}

function ShortcutBox() {
  const toast = useToast();
  const [value, setValue] = useState(load(KEY_SHORTCUT, DEFAULT_SHORTCUT));
  const [rec, setRec] = useState(false);
  const d = window.alloadDesktop!;
  const apply = async (acc: string) => {
    const r = await d.setSparkShortcut(acc);
    if (!r.ok) { toast(r.message ?? 'Could not use that shortcut.', 'err'); await d.setSparkShortcut(value); return; }
    save(KEY_SHORTCUT, acc); setValue(acc); toast(`Spark shortcut: ${acc.replace(/\+/g, ' + ')}`, 'ok');
  };
  const onKey = (e: React.KeyboardEvent) => {
    e.preventDefault();
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;
    const mods = [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super'].filter(Boolean) as string[];
    const k = /^F\d{1,2}$/.test(e.key) ? e.key : /^[a-z0-9]$/i.test(e.key) ? e.key.toUpperCase() : null;
    if (!k) return;
    if (!mods.length && !/^F\d/.test(k)) { toast('Use a function key (F1–F12) or hold Ctrl / Alt.', 'err'); return; }
    setRec(false); apply([...mods, k].join('+'));
  };
  return (
    <div className="toolbar">
      <span>Shortcut:</span>
      <button className={`btn ${rec ? 'primary' : ''}`} onClick={() => setRec(true)} onKeyDown={rec ? onKey : undefined} onBlur={() => setRec(false)}>{rec ? 'Press keys…' : value.replace(/\+/g, ' + ')}</button>
      <span className="muted small">Works while you play, also when Alload is in the tray. Some games in exclusive full-screen show black; borderless/windowed full-screen works best.</span>
    </div>
  );
}

function FriendPicker({ friends, selected, onChange }: { friends: Friendship[]; selected: Set<string>; onChange: (s: Set<string>) => void }) {
  const ok = friends.filter(f => f.status === 'accepted');
  if (!ok.length) return <p className="muted">Add friends in <a href="#/account">Account</a> first.</p>;
  return <div className="chan-list">{ok.map(f => (
    <label key={f.id} className={`chan pick${selected.has(f.other) ? ' on' : ''}`}>
      <input type="checkbox" checked={selected.has(f.other)} onChange={e => { const n = new Set(selected); e.target.checked ? n.add(f.other) : n.delete(f.other); onChange(n); }} />
      {f.otherName}</label>))}</div>;
}

export function SparkPage() {
  const toast = useToast();
  const { ready, user } = useCloudUser();
  const friends = useFriendships(user?.uid ?? null);
  const inbox = useInbox(user?.uid ?? null);
  const [shot, setShot] = useState<Shot | null>(pending);
  const [to, setTo] = useState<Set<string>>(new Set());
  const [quick, setQuick] = useState<Set<string>>(new Set(quickFriends()));
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState<{ id: string; from: string; img: string } | null>(null);
  const [reporting, setReporting] = useState<{ uid: string; name: string; snapId: string } | null>(null);
  const d = window.alloadDesktop;
  useEffect(() => { const f = () => setShot(pending); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  useEffect(() => { if (user) cleanupExpired(user.uid).catch(() => {}); }, [user?.uid]);

  if (!cloudConfigured()) return <div className="page"><h1>Spark</h1><NotConfigured /></div>;
  if (!ready) return <div className="page"><h1>Spark</h1><p className="muted">Loading…</p></div>;
  if (!user) return <div className="page"><h1>Spark</h1><p className="sub">Snap a moment from your game with one key and send it to friends.</p>
    <Empty title="Sign in to use Spark"><p>Spark needs an Alload account.</p><a className="btn primary" href="#/account">Sign in or create an account</a></Empty></div>;

  const nameOf = (uid: string) => friends.list.find(f => f.other === uid)?.otherName ?? 'someone';
  const today = localDay();
  const total = friends.list.filter(f => f.status === 'accepted').reduce((s, f) => s + activeStreak(f.streak, today), 0);
  const capture = async () => { try { const s = await d!.captureNow(); setPending(s); } catch (e: any) { toast(e.message, 'err'); } };
  const send = async () => {
    if (!shot) return;
    setBusy(true);
    try { const n = await sendSpark(shot.dataUrl, shot, friends.list.filter(f => to.has(f.other))); toast(`Spark sent to ${n} friend${n === 1 ? '' : 's'}.`, 'ok'); setPending(null); setTo(new Set()); }
    catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  };
  const open = async (id: string, from: string) => { try { setViewing({ id, from, img: await openSpark(id) }); } catch (e: any) { toast(e.message, 'err'); } };

  return (
    <div className="page">
      <h1>Spark</h1>
      <p className="sub">Snap a moment from your game and send it to friends. Send each other a Spark every day to grow your Sparks.</p>
      <div className="stats"><div className="stat"><span>Your Sparks</span><b>⚡ {total}</b><em>Days in a row, added up over your friends</em></div>
        <div className="stat"><span>New Sparks</span><b>{inbox.received.filter(s => !s.opened).length}</b><em>Waiting for you</em></div></div>

      {!user.emailVerified && <p className="panel section muted">Confirm your e-mail address to send Sparks (see <a href="#/account">Account</a>).</p>}

      <div className="panel section"><h2>Send a Spark</h2>
        {!d ? <p className="muted">Taking screenshots and the shortcut need the Alload desktop app. Download it from the Alload website.</p> : <>
          <ShortcutBox />
          <div className="toolbar"><span>When you press the shortcut, send it right away to:</span></div>
          <FriendPicker friends={friends.list} selected={quick} onChange={s => { setQuick(s); save(KEY_QUICK, JSON.stringify([...s])); }} />
          <p className="muted small">Nobody chosen? Then the screenshot waits here and you pick friends first.</p>
          <div className="toolbar" style={{ marginTop: 12 }}><button className="btn" onClick={capture}><Icon n="spark" size={16} /> Capture now</button></div>
        </>}
        {shot && <div className="spark-compose">
          <img src={shot.dataUrl} alt="Your screenshot" />
          <div><h3 className="mini">Send to</h3>
            <FriendPicker friends={friends.list} selected={to} onChange={setTo} />
            <div className="toolbar" style={{ marginTop: 12 }}><button className="btn primary" disabled={busy || !to.size} onClick={send}>Send Spark</button><button className="btn" onClick={() => setPending(null)}>Discard</button></div></div>
        </div>}
      </div>

      <div className="section"><div className="section-head"><h2>Received</h2></div>
        {inbox.received.length === 0 ? <p className="muted">No Sparks yet. They disappear after 24 hours or once opened.</p>
          : <div className="list">{inbox.received.map(s => (
            <div key={s.id} className="row friend"><span className={`snap-dot${s.opened ? '' : ' new'}`} aria-hidden="true" /><b>{nameOf(s.from)}</b>
              <span className="muted small">{s.createdAt ? fmtAgo(s.createdAt.toISOString()) : 'just now'}</span>
              <span className="row-actions">{s.opened ? <span className="muted small">Opened</span> : <button className="btn sm primary" onClick={() => open(s.id, s.from)}>Open</button>}</span></div>))}</div>}</div>

      <div className="section"><div className="section-head"><h2>Friends</h2><a href="#/account">Manage friends</a></div>
        {friends.list.filter(f => f.status === 'accepted').length === 0 ? <p className="muted">No friends yet.</p>
          : <div className="list">{friends.list.filter(f => f.status === 'accepted').map(f => (
            <div key={f.id} className="row friend"><b>{f.otherName}</b><span className="spark-count">⚡ {activeStreak(f.streak, today)}</span>
              {streakAtRisk(f.streak, user.uid, today) && <span className="chip">Send today to keep it</span>}
              <span className="muted small row-actions">{inbox.sent.find(x => x.to === f.other) ? `Last Spark ${fmtAgo(inbox.sent.find(x => x.to === f.other)!.createdAt?.toISOString())}${inbox.sent.find(x => x.to === f.other)!.opened ? ' · opened' : ''}` : ''}</span></div>))}</div>}</div>

      {viewing && <Modal title={`Spark from ${nameOf(viewing.from)}`} onClose={() => setViewing(null)}>
        <img src={viewing.img} alt={`Spark from ${nameOf(viewing.from)}`} className="spark-view" />
        <p className="muted small">This Spark is now deleted from the server.</p>
        <div className="toolbar"><button className="btn" onClick={() => { setReporting({ uid: viewing.from, name: nameOf(viewing.from), snapId: viewing.id }); setViewing(null); }}>Report</button><button className="btn primary" onClick={() => setViewing(null)}>Close</button></div>
      </Modal>}
      {reporting && <ReportDialog about={reporting} snapId={reporting.snapId} onClose={() => setReporting(null)} />}
    </div>
  );
}
