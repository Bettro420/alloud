import { useState } from 'react';
import { Confirm, Empty, Modal, useToast } from '../components';
import { PRIVACY_URL } from '../cloud/config';
import {
  acceptFriend, addFriend, blockUser, cloudConfigured, deleteAccount, logOut, removeFriend, report, resendVerification, resetPassword,
  signIn, signUp, useCloudUser, useFriendships, type Friendship,
} from '../cloud/firebase';
import { activeStreak, localDay, MIN_AGE } from '../cloud/logic';

export function NotConfigured() {
  return <Empty title="Alload accounts are not available yet"><p>Accounts, friends and Spark are being set up. Everything else in Alload works without an account.</p></Empty>;
}

function AuthForms() {
  const toast = useToast();
  const [mode, setMode] = useState<'in' | 'up' | 'reset'>('in');
  const [f, setF] = useState({ email: '', password: '', username: '', birth: '', terms: false });
  const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF(x => ({ ...x, [k]: v }));
  const go = async () => {
    setBusy(true);
    try {
      if (mode === 'in') await signIn(f.email, f.password);
      else if (mode === 'up') { await signUp(f.email, f.password, f.username, f.birth, f.terms); toast('Account created. We sent you an e-mail to confirm your address.', 'ok'); }
      else { await resetPassword(f.email); toast('If that e-mail has an account, a reset link is on its way.', 'ok'); setMode('in'); }
    } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  };
  return (
    <div className="panel section auth">
      <div className="seg" role="tablist">
        <button role="tab" aria-selected={mode === 'in'} className={mode === 'in' ? 'on' : ''} onClick={() => setMode('in')}>Sign in</button>
        <button role="tab" aria-selected={mode === 'up'} className={mode === 'up' ? 'on' : ''} onClick={() => setMode('up')}>Create account</button>
      </div>
      <form onSubmit={e => { e.preventDefault(); go(); }} className="form">
        {mode === 'up' && <label>Username<input className="input" autoComplete="username" value={f.username} onChange={e => set('username', e.target.value)} placeholder="3–20 letters, digits or _" /></label>}
        <label>E-mail<input className="input" type="email" autoComplete="email" value={f.email} onChange={e => set('email', e.target.value)} /></label>
        {mode !== 'reset' && <label>Password<input className="input" type="password" autoComplete={mode === 'up' ? 'new-password' : 'current-password'} value={f.password} onChange={e => set('password', e.target.value)} /></label>}
        {mode === 'up' && <>
          <label>Date of birth<input className="input" type="date" value={f.birth} onChange={e => set('birth', e.target.value)} /></label>
          <p className="muted small">You must be {MIN_AGE} or older. Your date of birth is only checked, never stored.</p>
          <label className="check"><input type="checkbox" checked={f.terms} onChange={e => set('terms', e.target.checked)} /> I have read the <a href={PRIVACY_URL} target="_blank" rel="noreferrer noopener">privacy policy</a>.</label>
        </>}
        <div className="toolbar">
          <button className="btn primary" type="submit" disabled={busy}>{mode === 'in' ? 'Sign in' : mode === 'up' ? 'Create account' : 'Send reset link'}</button>
          {mode === 'in' && <button type="button" className="linklike" onClick={() => setMode('reset')}>Forgot password?</button>}
          {mode === 'reset' && <button type="button" className="linklike" onClick={() => setMode('in')}>Back</button>}
        </div>
      </form>
      <p className="muted small">Passwords are handled by Google Firebase Authentication; Alload never sees or stores them.</p>
    </div>
  );
}

function FriendRow({ f, onReport }: { f: Friendship; onReport: (f: Friendship) => void }) {
  const toast = useToast();
  const [confirm, setConfirm] = useState<'remove' | 'block' | null>(null);
  const run = async (fn: () => Promise<unknown>, msg?: string) => { try { await fn(); if (msg) toast(msg, 'ok'); } catch (e: any) { toast(e.message, 'err'); } };
  const streak = activeStreak(f.streak, localDay());
  return (
    <div className="row friend">
      <b>{f.otherName}</b>
      {f.status === 'accepted' ? <span className="spark-count" title="Sparks: days in a row you both sent a Spark">⚡ {streak}</span>
        : f.incoming ? <span className="chip">Wants to be friends</span> : <span className="chip">Request sent</span>}
      <span className="row-actions">
        {f.incoming && <button className="btn sm primary" onClick={() => run(() => acceptFriend(f.id), `You and ${f.otherName} are friends.`)}>Accept</button>}
        <button className="btn sm" onClick={() => setConfirm('remove')}>{f.status === 'accepted' ? 'Remove' : f.incoming ? 'Decline' : 'Cancel'}</button>
        <button className="btn sm" onClick={() => setConfirm('block')}>Block</button>
        <button className="btn sm" onClick={() => onReport(f)}>Report</button>
      </span>
      {confirm === 'remove' && <Confirm title={`Remove ${f.otherName}?`} confirmLabel="Remove" danger body="Your Sparks streak with them ends." onNo={() => setConfirm(null)} onYes={() => { setConfirm(null); run(() => removeFriend(f.id)); }} />}
      {confirm === 'block' && <Confirm title={`Block ${f.otherName}?`} confirmLabel="Block" danger body="They are removed from your friends and can't send you requests or Sparks." onNo={() => setConfirm(null)} onYes={() => { setConfirm(null); run(() => blockUser(f.other), `${f.otherName} is blocked.`); }} />}
    </div>
  );
}

export function ReportDialog({ about, snapId, onClose }: { about: { uid: string; name: string }; snapId?: string; onClose: () => void }) {
  const toast = useToast();
  const [reason, setReason] = useState('');
  const send = async () => { try { await report(about.uid, reason, snapId); toast('Thanks. The report was sent to the Alload team.', 'ok'); onClose(); } catch (e: any) { toast(e.message, 'err'); } };
  return (
    <Modal title={`Report ${about.name}`} onClose={onClose}>
      <p className="muted">Tell us what happened. You can also block them.</p>
      <textarea className="input" rows={4} maxLength={500} value={reason} onChange={e => setReason(e.target.value)} aria-label="Reason" />
      <div className="toolbar" style={{ marginTop: 12 }}><button className="btn primary" disabled={!reason.trim()} onClick={send}>Send report</button><button className="btn" onClick={onClose}>Cancel</button></div>
    </Modal>
  );
}

export function AccountPage() {
  const toast = useToast();
  const { ready, user, profile } = useCloudUser();
  const friends = useFriendships(user?.uid ?? null);
  const [add, setAdd] = useState('');
  const [reporting, setReporting] = useState<Friendship | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [pw, setPw] = useState('');
  if (!cloudConfigured()) return <div className="page"><h1>Account</h1><NotConfigured /></div>;
  if (!ready) return <div className="page"><h1>Account</h1><p className="muted">Loading…</p></div>;
  if (!user) return <div className="page"><h1>Account</h1><p className="sub">An Alload account lets you add friends and send Sparks. Your game library stays on this PC.</p><AuthForms /></div>;

  const doAdd = async () => { try { const n = await addFriend(add); setAdd(''); toast(`Friend request sent to ${n}.`, 'ok'); } catch (e: any) { toast(e.message, 'err'); } };
  const incoming = friends.list.filter(f => f.incoming);
  const others = friends.list.filter(f => !f.incoming);
  return (
    <div className="page">
      <h1>Account</h1>
      <div className="panel section">
        <h2>{profile?.username ?? 'Your account'}</h2>
        {!profile && <p className="muted small">Your username could not be loaded. If this stays, check that the Firestore rules are published.</p>}
        <p className="muted">{user.email} · {user.emailVerified ? 'e-mail confirmed' : 'e-mail not confirmed yet'}</p>
        {!user.emailVerified && <p className="muted small">Confirm your e-mail to add friends and send Sparks. <button className="linklike" onClick={async () => { await resendVerification(); toast('Sent again. Check your inbox.', 'ok'); }}>Send the e-mail again</button> (also check your spam folder). Alload notices the confirmation by itself.</p>}
        <div className="toolbar"><button className="btn" onClick={() => logOut()}>Sign out</button><button className="btn" onClick={() => setDeleting(true)}>Delete account</button></div>
      </div>
      <div className="panel section"><h2>Friends</h2>
        <div className="toolbar"><input className="input" placeholder="Friend's username" aria-label="Friend's username" value={add} onChange={e => setAdd(e.target.value)} onKeyDown={e => e.key === 'Enter' && add.trim() && doAdd()} />
          <button className="btn primary" disabled={!add.trim()} onClick={doAdd}>Add friend</button></div>
        {friends.error && <p className="muted small">{friends.error}</p>}
        {incoming.length > 0 && <><h3 className="mini">Requests</h3><div className="list">{incoming.map(f => <FriendRow key={f.id} f={f} onReport={setReporting} />)}</div></>}
        {others.length === 0 && incoming.length === 0 ? <p className="muted">No friends yet. Ask them for their Alload username.</p>
          : <div className="list">{others.map(f => <FriendRow key={f.id} f={f} onReport={setReporting} />)}</div>}
      </div>
      {reporting && <ReportDialog about={{ uid: reporting.other, name: reporting.otherName }} onClose={() => setReporting(null)} />}
      {deleting && <Modal title="Delete your Alload account?" onClose={() => setDeleting(false)}>
        <p>Your profile, friends and Sparks are deleted for good. Your game library on this PC is not touched.</p>
        <input className="input" type="password" placeholder="Your password" aria-label="Password" value={pw} onChange={e => setPw(e.target.value)} />
        <div className="toolbar" style={{ marginTop: 12 }}>
          <button className="btn danger" disabled={!pw} onClick={async () => { try { await deleteAccount(pw); setDeleting(false); toast('Your account was deleted.', 'ok'); } catch (e: any) { toast(e.message, 'err'); } }}>Delete for good</button>
          <button className="btn" onClick={() => setDeleting(false)}>Cancel</button></div>
      </Modal>}
    </div>
  );
}
