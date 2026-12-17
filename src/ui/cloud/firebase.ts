import { useEffect, useState } from 'react';
import { initializeApp, type FirebaseApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword, deleteUser, EmailAuthProvider, getAuth, onAuthStateChanged, reauthenticateWithCredential,
  sendEmailVerification, sendPasswordResetEmail, signInWithEmailAndPassword, signOut, type Auth, type User,
} from 'firebase/auth';
import {
  collection, deleteDoc, doc, getDoc, getDocs, initializeFirestore, onSnapshot, query, runTransaction, serverTimestamp, setDoc,
  Timestamp, updateDoc, where, writeBatch, addDoc, type Firestore,
} from 'firebase/firestore';
import { FIREBASE_CONFIG } from './config';
import { afterSend, ageOn, localDay, MAX_IMAGE_CHARS, MIN_AGE, normalizeUsername, pairId, SNAP_TTL_MS, usernameProblem, type StreakState } from './logic';

let fb: { app: FirebaseApp; auth: Auth; db: Firestore } | null = null;
export const cloudConfigured = () => FIREBASE_CONFIG !== null;
function cloud() {
  if (!FIREBASE_CONFIG) throw new Error('Alload accounts are not set up yet.');
  if (!fb) {
    const app = initializeApp(FIREBASE_CONFIG);
    fb = { app, auth: getAuth(app), db: initializeFirestore(app, { experimentalAutoDetectLongPolling: true }) };
  }
  return fb;
}
const me = () => { const u = cloud().auth.currentUser; if (!u) throw new Error('Sign in first.'); return u; };

const friendlyAuth = (e: any): Error => {
  const c = String(e?.code ?? '');
  const map: Record<string, string> = {
    'auth/email-already-in-use': 'An account with this e-mail already exists.',
    'auth/invalid-email': 'That e-mail address is not valid.',
    'auth/weak-password': 'Choose a stronger password (at least 8 characters).',
    'auth/invalid-credential': 'Wrong e-mail or password.', 'auth/wrong-password': 'Wrong e-mail or password.', 'auth/user-not-found': 'Wrong e-mail or password.',
    'auth/too-many-requests': 'Too many attempts. Wait a moment and try again.',
    'auth/network-request-failed': 'No connection to the Alload account service.',
    'auth/requires-recent-login': 'For safety, enter your password again.',
  };
  return new Error(map[c] ?? e?.message ?? 'Something went wrong.');
};

// ---------- auth ----------
export interface Profile { uid: string; username: string }
export function useCloudUser(): { ready: boolean; user: User | null; profile: Profile | null } {
  const [st, setSt] = useState<{ ready: boolean; user: User | null; profile: Profile | null }>({ ready: !cloudConfigured(), user: null, profile: null });
  useEffect(() => {
    if (!cloudConfigured()) return;
    const { auth, db } = cloud();
    let stopProfile: (() => void) | null = null;
    let poll: number | null = null;
    const stopAll = () => { stopProfile?.(); stopProfile = null; if (poll) clearInterval(poll); poll = null; };
    const off = onAuthStateChanged(auth, u => {
      stopAll();
      if (!u) { setSt({ ready: true, user: null, profile: null }); return; }
      setSt(s => ({ ready: true, user: u, profile: s.user?.uid === u.uid ? s.profile : null }));
      // Live profile: right after sign-up it is written a moment after the account exists.
      stopProfile = onSnapshot(doc(db, 'users', u.uid), p => setSt(s => ({ ...s, profile: p.exists() ? { uid: u.uid, username: String(p.data().username) } : null })), () => {});
      // Notice the e-mail confirmation without a restart, and refresh the token so the server sees it too.
      const check = async () => {
        try {
          await u.reload();
          if (u.emailVerified) { await u.getIdToken(true); if (poll) clearInterval(poll); poll = null; setSt(s => ({ ...s, user: auth.currentUser })); }
        } catch { /* offline: try again later */ }
      };
      if (!u.emailVerified) { void check(); poll = window.setInterval(check, 8000); }
    });
    return () => { off(); stopAll(); };
  }, []);
  return st;
}

export async function signUp(email: string, password: string, username: string, birthDate: string, acceptedTerms: boolean): Promise<void> {
  const problem = usernameProblem(username); if (problem) throw new Error(problem);
  const age = ageOn(birthDate);
  if (age === null) throw new Error('Enter your date of birth.');
  if (age < MIN_AGE) throw new Error(`You must be at least ${MIN_AGE} to create an Alload account.`);
  if (!acceptedTerms) throw new Error('Please accept the privacy policy.');
  if (password.length < 8) throw new Error('Choose a password with at least 8 characters.');
  const { auth, db } = cloud();
  const name = normalizeUsername(username);
  if ((await getDoc(doc(db, 'usernames', name)).catch(() => null))?.exists()) throw new Error('That username is taken.');
  let cred;
  try { cred = await createUserWithEmailAndPassword(auth, email.trim(), password); } catch (e) { throw friendlyAuth(e); }
  const uid = cred.user.uid;
  try {
    // The birth date itself is not stored; only that the age check passed.
    await runTransaction(db, async t => {
      const ref = doc(db, 'usernames', name);
      if ((await t.get(ref)).exists()) throw new Error('That username is taken.');
      t.set(ref, { uid });
      t.set(doc(db, 'users', uid), { username: name, createdAt: serverTimestamp(), ageConfirmed: true });
    });
  } catch (e) { await deleteUser(cred.user).catch(() => {}); throw e; }
  await sendEmailVerification(cred.user).catch(() => {});
}
export async function signIn(email: string, password: string) { try { await signInWithEmailAndPassword(cloud().auth, email.trim(), password); } catch (e) { throw friendlyAuth(e); } }
export async function logOut() { await signOut(cloud().auth); }
export async function resetPassword(email: string) { try { await sendPasswordResetEmail(cloud().auth, email.trim()); } catch (e) { throw friendlyAuth(e); } }
export async function resendVerification() { await sendEmailVerification(me()); }

/** Deletes everything Alload stores about the user, then the account itself. */
export async function deleteAccount(password: string): Promise<void> {
  const u = me(); const { db } = cloud();
  try { await reauthenticateWithCredential(u, EmailAuthProvider.credential(u.email ?? '', password)); } catch (e) { throw friendlyAuth(e); }
  const prof = await getDoc(doc(db, 'users', u.uid));
  const batch = writeBatch(db);
  for (const f of (await getDocs(query(collection(db, 'friendships'), where('members', 'array-contains', u.uid)))).docs) batch.delete(f.ref);
  for (const s of (await getDocs(query(collection(db, 'snaps'), where('from', '==', u.uid)))).docs) { batch.delete(s.ref); batch.delete(doc(db, 'snapData', s.id)); }
  for (const s of (await getDocs(query(collection(db, 'snaps'), where('to', '==', u.uid)))).docs) { batch.delete(s.ref); batch.delete(doc(db, 'snapData', s.id)); }
  for (const b of (await getDocs(collection(db, 'users', u.uid, 'blocked'))).docs) batch.delete(b.ref);
  if (prof.exists()) batch.delete(doc(db, 'usernames', String(prof.data().username)));
  batch.delete(doc(db, 'users', u.uid));
  await batch.commit();
  try { await deleteUser(u); } catch (e) { throw friendlyAuth(e); }
}

// ---------- friends ----------
export interface Friendship { id: string; other: string; otherName: string; status: 'pending' | 'accepted'; incoming: boolean; streak: StreakState }

export function useFriendships(uid: string | null): { list: Friendship[]; error: string | null } {
  const [st, setSt] = useState<{ list: Friendship[]; error: string | null }>({ list: [], error: null });
  useEffect(() => {
    if (!uid || !cloudConfigured()) { setSt({ list: [], error: null }); return; }
    const { db } = cloud();
    const names = new Map<string, string>();
    return onSnapshot(query(collection(db, 'friendships'), where('members', 'array-contains', uid)), async snap => {
      const out: Friendship[] = [];
      for (const d of snap.docs) {
        const x = d.data() as any;
        const other = (x.members as string[]).find(m => m !== uid)!;
        if (!names.has(other)) { const p = await getDoc(doc(db, 'users', other)).catch(() => null); names.set(other, p?.exists() ? String(p.data().username) : 'deleted user'); }
        out.push({ id: d.id, other, otherName: names.get(other)!, status: x.status, incoming: x.status === 'pending' && x.requestedBy !== uid,
          streak: { lastSent: x.lastSent ?? {}, streak: x.streak ?? 0, streakDay: x.streakDay ?? null } });
      }
      out.sort((a, b) => a.otherName.localeCompare(b.otherName));
      setSt({ list: out, error: null });
    }, e => setSt({ list: [], error: e.message }));
  }, [uid]);
  return st;
}

export async function addFriend(username: string): Promise<string> {
  const u = me(); const { db } = cloud();
  const name = normalizeUsername(username);
  const target = await getDoc(doc(db, 'usernames', name));
  if (!target.exists()) throw new Error('No Alload user has that username.');
  const other = String(target.data().uid);
  if (other === u.uid) throw new Error('That is you.');
  const id = pairId(u.uid, other);
  const ex = await getDoc(doc(db, 'friendships', id));
  if (ex.exists()) throw new Error(ex.data().status === 'accepted' ? 'You are already friends.' : 'A friend request is already waiting.');
  try {
    await setDoc(doc(db, 'friendships', id), { members: [u.uid, other].sort(), requestedBy: u.uid, status: 'pending', createdAt: serverTimestamp(), lastSent: {}, streak: 0, streakDay: null });
  } catch { throw new Error('Could not send the request.'); }
  return name;
}
export async function acceptFriend(id: string) { await updateDoc(doc(cloud().db, 'friendships', id), { status: 'accepted' }); }
export async function removeFriend(id: string) { await deleteDoc(doc(cloud().db, 'friendships', id)); }
export async function blockUser(otherUid: string) {
  const u = me(); const { db } = cloud();
  await setDoc(doc(db, 'users', u.uid, 'blocked', otherUid), { at: serverTimestamp() });
  await deleteDoc(doc(db, 'friendships', pairId(u.uid, otherUid))).catch(() => {});
}
export async function report(aboutUid: string, reason: string, snapId?: string) {
  const u = me();
  await addDoc(collection(cloud().db, 'reports'), { from: u.uid, about: aboutUid, reason: reason.slice(0, 500), snapId: snapId ?? null, createdAt: serverTimestamp() });
}

// ---------- Sparks ----------
export interface SnapMeta { id: string; from: string; to: string; createdAt: Date | null; opened: boolean; width: number; height: number }

/** Sends one Spark per friend. Each Spark is two documents: small metadata (listed) and the image (read once). */
export async function sendSpark(dataUrl: string, size: { width: number; height: number }, friends: Friendship[]): Promise<number> {
  const u = me(); const { db } = cloud();
  if (!u.emailVerified) throw new Error('Confirm your e-mail address first (check your inbox).');
  const image = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
  if (!/^[A-Za-z0-9+/=]+$/.test(image) || image.length > MAX_IMAGE_CHARS) throw new Error('The image is too large.');
  const today = localDay();
  let sent = 0;
  for (const f of friends.filter(x => x.status === 'accepted')) {
    const ref = doc(collection(db, 'snaps'));
    const expiresAt = Timestamp.fromMillis(Date.now() + SNAP_TTL_MS);
    await setDoc(doc(db, 'snapData', ref.id), { from: u.uid, to: f.other, image, expiresAt });
    await setDoc(ref, { from: u.uid, to: f.other, createdAt: serverTimestamp(), expiresAt, opened: false, width: size.width, height: size.height });
    await runTransaction(db, async t => {
      const fr = doc(db, 'friendships', f.id); const cur = await t.get(fr);
      if (!cur.exists()) return;
      const x = cur.data() as any;
      const next = afterSend({ lastSent: x.lastSent ?? {}, streak: x.streak ?? 0, streakDay: x.streakDay ?? null }, u.uid, f.other, today);
      t.update(fr, { lastSent: next.lastSent, streak: next.streak, streakDay: next.streakDay });
    });
    sent++;
  }
  return sent;
}

export function useInbox(uid: string | null): { received: SnapMeta[]; sent: SnapMeta[] } {
  const [received, setR] = useState<SnapMeta[]>([]); const [sent, setS] = useState<SnapMeta[]>([]);
  useEffect(() => {
    if (!uid || !cloudConfigured()) return;
    const { db } = cloud();
    const map = (d: any): SnapMeta => { const x = d.data(); return { id: d.id, from: x.from, to: x.to, createdAt: x.createdAt?.toDate?.() ?? null, opened: !!x.opened, width: x.width, height: x.height }; };
    const live = (m: SnapMeta) => !m.createdAt || Date.now() - m.createdAt.getTime() < SNAP_TTL_MS;
    const a = onSnapshot(query(collection(db, 'snaps'), where('to', '==', uid)), s => setR(s.docs.map(map).filter(live).sort((x, y) => (y.createdAt?.getTime() ?? 0) - (x.createdAt?.getTime() ?? 0))));
    const b = onSnapshot(query(collection(db, 'snaps'), where('from', '==', uid)), s => setS(s.docs.map(map).filter(live).sort((x, y) => (y.createdAt?.getTime() ?? 0) - (x.createdAt?.getTime() ?? 0))));
    return () => { a(); b(); };
  }, [uid]);
  return { received, sent };
}

/** Opens a received Spark once: returns the image, then deletes it. */
export async function openSpark(id: string): Promise<string> {
  const { db } = cloud();
  const d = await getDoc(doc(db, 'snapData', id));
  if (!d.exists()) throw new Error('This Spark has already been opened or expired.');
  const img = `data:image/jpeg;base64,${String(d.data().image)}`;
  await deleteDoc(doc(db, 'snapData', id)).catch(() => {});
  await updateDoc(doc(db, 'snaps', id), { opened: true }).catch(() => {});
  return img;
}

/** Removes my own expired Sparks (and their images). Runs when the Spark page opens. */
export async function cleanupExpired(uid: string): Promise<void> {
  const { db } = cloud();
  // One equality filter only (no composite index needed); expiry is checked here.
  const mine = await getDocs(query(collection(db, 'snaps'), where('from', '==', uid)));
  const old = mine.docs.filter(d => (d.data().expiresAt?.toMillis?.() ?? 0) < Date.now());
  if (!old.length) return;
  const b = writeBatch(db);
  for (const s of old) { b.delete(s.ref); b.delete(doc(db, 'snapData', s.id)); }
  await b.commit();
}
