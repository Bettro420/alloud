// Pure rules for accounts, friends and Sparks. No Firebase here, so it is easy to test.

export const MIN_AGE = 16;
export const USERNAME = /^[a-z0-9_]{3,20}$/;
export const SNAP_TTL_MS = 24 * 3600_000;
export const MAX_IMAGE_CHARS = 850_000; // base64 of a ~600 KB JPEG; Firestore documents are limited to 1 MiB

export function normalizeUsername(s: string): string { return s.trim().toLowerCase(); }
export function usernameProblem(s: string): string | null {
  const n = normalizeUsername(s);
  if (!USERNAME.test(n)) return 'Use 3–20 characters: letters a–z, digits and _.';
  if (/^(admin|alload|support|moderator|system)/.test(n)) return 'That name is reserved.';
  return null;
}

/** Full years between a YYYY-MM-DD birth date and today. Null for an invalid or future date. */
export function ageOn(birth: string, today = new Date()): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birth);
  if (!m) return null;
  const y = +m[1]!, mo = +m[2]!, d = +m[3]!;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  if (dt.getTime() > today.getTime()) return null;
  let age = today.getUTCFullYear() - y;
  if (today.getUTCMonth() + 1 < mo || (today.getUTCMonth() + 1 === mo && today.getUTCDate() < d)) age--;
  return age > 130 ? null : age;
}

/** One document per pair of friends: the two user ids sorted and joined. */
export function pairId(a: string, b: string): string { return [a, b].sort().join('_'); }

export function localDay(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

export interface StreakState { lastSent: Record<string, string>; streak: number; streakDay: string | null }

/**
 * Sparks work like streaks: a day counts when BOTH friends sent each other a Spark that day. Consecutive days add up;
 * missing a day resets to zero. Called when `me` sends a Spark on `today`.
 */
export function afterSend(s: StreakState, me: string, other: string, today: string): StreakState {
  const lastSent = { ...s.lastSent, [me]: today };
  let { streak, streakDay } = s;
  if (lastSent[other] === today && streakDay !== today) {
    streak = streakDay === addDays(today, -1) ? streak + 1 : 1;
    streakDay = today;
  }
  return { lastSent, streak, streakDay };
}
/** The streak as it stands today (0 once a whole day was missed). */
export function activeStreak(s: Pick<StreakState, 'streak' | 'streakDay'>, today: string): number {
  if (!s.streakDay) return 0;
  return s.streakDay === today || s.streakDay === addDays(today, -1) ? s.streak : 0;
}
/** True when keeping the streak needs a Spark today from me (the friend already sent, or the streak would end). */
export function streakAtRisk(s: StreakState, me: string, today: string): boolean {
  return activeStreak(s, today) > 0 && s.streakDay !== today && s.lastSent[me] !== today;
}
