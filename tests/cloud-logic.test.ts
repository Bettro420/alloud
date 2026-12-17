import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeStreak, addDays, afterSend, ageOn, pairId, streakAtRisk, usernameProblem } from '../src/ui/cloud/logic.ts';

test('age check: 16+ by full years, invalid and future dates rejected', () => {
  const today = new Date(Date.UTC(2026, 11, 17));
  assert.equal(ageOn('2010-12-17', today), 16); assert.equal(ageOn('2010-12-18', today), 15);
  assert.equal(ageOn('2011-02-30', today), null); assert.equal(ageOn('2030-01-01', today), null); assert.equal(ageOn('nope', today), null);
});

test('usernames and pair ids', () => {
  assert.equal(usernameProblem('Bettro_420'), null);
  assert.match(usernameProblem('ab')!, /3–20/); assert.match(usernameProblem('bad name')!, /3–20/); assert.match(usernameProblem('admin1')!, /reserved/);
  assert.equal(pairId('zz', 'aa'), 'aa_zz'); assert.equal(pairId('aa', 'zz'), 'aa_zz');
});

test('Sparks streak: counts days both sent, consecutive days add up, a missed day resets', () => {
  let s = { lastSent: {}, streak: 0, streakDay: null as string | null };
  const d1 = '2026-12-17', d2 = addDays(d1, 1), d4 = addDays(d1, 3);
  s = afterSend(s, 'a', 'b', d1); assert.equal(s.streak, 0, 'only one side sent');
  assert.ok(!streakAtRisk(s, 'b', d1));
  s = afterSend(s, 'b', 'a', d1); assert.deepEqual([s.streak, s.streakDay], [1, d1]);
  s = afterSend(s, 'a', 'b', d1); assert.equal(s.streak, 1, 'sending twice a day does not count twice');
  assert.equal(activeStreak(s, d2), 1); assert.ok(streakAtRisk(s, 'a', d2));
  s = afterSend(s, 'a', 'b', d2); s = afterSend(s, 'b', 'a', d2); assert.equal(s.streak, 2);
  assert.equal(activeStreak(s, d4), 0, 'a whole day missed');
  s = afterSend(s, 'a', 'b', d4); s = afterSend(s, 'b', 'a', d4); assert.equal(s.streak, 1, 'starts again');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01'); assert.equal(addDays('2024-03-01', -1), '2024-02-29');
});
