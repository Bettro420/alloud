// Security-rule tests against the official Firestore emulator. Run in CI (see .github/workflows/rules.yml):
//   npx firebase emulators:exec --only firestore --project demo-alload "node --test firebase/rules.test.mjs"
import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, getDoc, updateDoc, deleteDoc, collection, getDocs, query, where, serverTimestamp, Timestamp, writeBatch } from 'firebase/firestore';

let env;
const A = 'aaa', B = 'bbb', C = 'ccc';
const pair = (x, y) => [x, y].sort().join('_');
const db = (uid, verified = true) => env.authenticatedContext(uid, { email_verified: verified }).firestore();
const anon = () => env.unauthenticatedContext().firestore();
const seed = fn => env.withSecurityRulesDisabled(c => fn(c.firestore()));
const friendDoc = (x, y, status = 'accepted', by = x) => ({ members: [x, y].sort(), requestedBy: by, status, createdAt: new Date(), lastSent: {}, streak: 0, streakDay: null });

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-alload', firestore: { rules: readFileSync(new URL('./firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8085 } });
});
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await seed(async d => { for (const u of [A, B, C]) { await setDoc(doc(d, 'users', u), { username: u, createdAt: new Date(), ageConfirmed: true }); await setDoc(doc(d, 'usernames', u), { uid: u }); } });
});

test('sign-up: username + profile in one batch; no stealing names, no extra fields, nothing for signed-out users', async () => {
  const n = db('new1');
  const b = writeBatch(n);
  b.set(doc(n, 'usernames', 'newbie'), { uid: 'new1' });
  b.set(doc(n, 'users', 'new1'), { username: 'newbie', createdAt: serverTimestamp(), ageConfirmed: true });
  await assertSucceeds(b.commit());
  await assertFails(setDoc(doc(db('new2'), 'usernames', 'aaa'), { uid: 'new2' }), 'taken name');
  const x = db('new3'); const b2 = writeBatch(x);
  b2.set(doc(x, 'usernames', 'third'), { uid: 'new3' });
  b2.set(doc(x, 'users', 'new3'), { username: 'third', createdAt: serverTimestamp(), ageConfirmed: true, birthDate: '2001-01-01' });
  await assertFails(b2.commit(), 'birth date must not be stored');
  await assertFails(setDoc(doc(db('new4'), 'users', 'new4'), { username: 'aaa', createdAt: serverTimestamp(), ageConfirmed: true }), 'profile with someone else\'s name');
  await assertFails(getDoc(doc(anon(), 'users', A)));
  await assertFails(getDocs(collection(db(A), 'usernames')), 'usernames cannot be listed');
});

test('friend requests: verified users only, only the invited person accepts, blocked users cannot ask', async () => {
  await assertFails(setDoc(doc(db(A, false), 'friendships', pair(A, B)), friendDoc(A, B, 'pending', A)), 'unverified e-mail');
  await assertFails(setDoc(doc(db(A), 'friendships', pair(A, B)), friendDoc(A, B, 'accepted', A)), 'cannot create as accepted');
  await assertSucceeds(setDoc(doc(db(A), 'friendships', pair(A, B)), { ...friendDoc(A, B, 'pending', A), createdAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(db(A), 'friendships', pair(A, B)), { status: 'accepted' }), 'requester cannot accept');
  await assertFails(getDoc(doc(db(C), 'friendships', pair(A, B))), 'outsider cannot read');
  await assertSucceeds(updateDoc(doc(db(B), 'friendships', pair(A, B)), { status: 'accepted' }));
  await seed(d => setDoc(doc(d, 'users', C, 'blocked', A), { at: new Date() }));
  await assertFails(setDoc(doc(db(A), 'friendships', pair(A, C)), friendDoc(A, C, 'pending', A)), 'C blocked A');
  await assertFails(setDoc(doc(db(A), 'friendships', 'x_y'), friendDoc(A, B, 'pending', A)), 'wrong id');
});

test('streak fields: only between friends, only my own day, at most +1', async () => {
  await seed(d => setDoc(doc(d, 'friendships', pair(A, B)), friendDoc(A, B)));
  const ref = doc(db(A), 'friendships', pair(A, B));
  await assertSucceeds(updateDoc(ref, { [`lastSent.${A}`]: '2026-12-17' }));
  await assertFails(updateDoc(ref, { [`lastSent.${B}`]: '2026-12-17' }), 'cannot set the other person\'s day');
  await assertSucceeds(updateDoc(ref, { streak: 1, streakDay: '2026-12-17' }));
  await assertFails(updateDoc(ref, { streak: 50 }), 'no jumping');
  await assertFails(updateDoc(ref, { members: [A, C].sort() }), 'members fixed');
});

test('Sparks: only to friends, verified, sizes limited, readable only by the two people, view-once', async () => {
  await seed(d => setDoc(doc(d, 'friendships', pair(A, B)), friendDoc(A, B)));
  const exp = Timestamp.fromMillis(Date.now() + 3600_000);
  const a = db(A);
  await assertSucceeds(setDoc(doc(a, 'snapData', 's1'), { from: A, to: B, image: 'AAAA', expiresAt: exp }));
  await assertSucceeds(setDoc(doc(a, 'snaps', 's1'), { from: A, to: B, createdAt: serverTimestamp(), expiresAt: exp, opened: false, width: 10, height: 10 }));
  await assertFails(setDoc(doc(a, 'snapData', 's2'), { from: A, to: C, image: 'AAAA', expiresAt: exp }), 'not friends');
  await assertFails(setDoc(doc(db(A, false), 'snapData', 's3'), { from: A, to: B, image: 'AAAA', expiresAt: exp }), 'unverified');
  await assertFails(setDoc(doc(a, 'snapData', 's4'), { from: B, to: A, image: 'AAAA', expiresAt: exp }), 'cannot send as someone else');
  await assertFails(setDoc(doc(a, 'snapData', 's5'), { from: A, to: B, image: 'A'.repeat(900001), expiresAt: exp }), 'too big');
  await assertFails(setDoc(doc(a, 'snapData', 's6'), { from: A, to: B, image: 'AAAA', expiresAt: Timestamp.fromMillis(Date.now() + 9 * 86400_000) }), 'must expire within a day');
  await assertFails(getDoc(doc(db(C), 'snapData', 's1')), 'outsider cannot see the image');
  await assertFails(getDocs(collection(db(B), 'snapData')), 'images cannot be listed');
  await assertSucceeds(getDocs(query(collection(db(B), 'snaps'), where('to', '==', B))));
  await assertFails(getDocs(collection(db(B), 'snaps')), 'cannot list everyone\'s Sparks');
  await assertSucceeds(getDoc(doc(db(B), 'snapData', 's1')));
  await assertFails(updateDoc(doc(a, 'snaps', 's1'), { opened: true }), 'only the receiver marks opened');
  await assertSucceeds(updateDoc(doc(db(B), 'snaps', 's1'), { opened: true }));
  await assertSucceeds(deleteDoc(doc(db(B), 'snapData', 's1')));
  await assertFails(deleteDoc(doc(db(C), 'snaps', 's1')));
});

test('blocking stops Sparks; reports are write-only', async () => {
  await seed(async d => { await setDoc(doc(d, 'friendships', pair(A, B)), friendDoc(A, B)); await setDoc(doc(d, 'users', B, 'blocked', A), { at: new Date() }); });
  const exp = Timestamp.fromMillis(Date.now() + 3600_000);
  await assertFails(setDoc(doc(db(A), 'snapData', 'z'), { from: A, to: B, image: 'AAAA', expiresAt: exp }));
  await assertSucceeds(setDoc(doc(db(A), 'reports', 'r1'), { from: A, about: B, reason: 'spam', snapId: null, createdAt: serverTimestamp() }));
  await assertFails(getDoc(doc(db(A), 'reports', 'r1')));
  await assertFails(setDoc(doc(db(A), 'reports', 'r2'), { from: B, about: A, reason: 'x', snapId: null, createdAt: serverTimestamp() }));
  await assertFails(getDoc(doc(db(C), 'users', B, 'blocked', A)), 'block lists are private');
});
