import type { ReviewScore } from '../types.ts';

export type Fetch = (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string>; method?: string; body?: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export type ReviewResult =
  | { ok: true; score: Omit<ReviewScore, 'fetchedAt'> }
  | { ok: false; reason: 'no-data' | 'unavailable'; message: string };

const APPID = /^\d{1,10}$/;

/**
 * Steam user reviews via Valve's public store endpoint (no key needed). Score = % of reviews that are positive.
 * NOTE: response shape implemented from Valve's documented appreviews API; not verified against the live
 * service from the build sandbox (network blocked there). Attribution: data (c) Valve / Steam users.
 */
export async function fetchSteamReviews(appId: string, fetchFn: Fetch): Promise<ReviewResult> {
  if (!APPID.test(appId)) return { ok: false, reason: 'no-data', message: 'No valid Steam app id for this game.' };
  const url = `https://store.steampowered.com/appreviews/${appId}?json=1&language=all&purchase_type=all&num_per_page=0`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10_000);
  try {
    const res = await fetchFn(url, { signal: ctl.signal, headers: { accept: 'application/json' } });
    if (!res.ok) return { ok: false, reason: 'unavailable', message: `Steam responded with HTTP ${res.status}.` };
    const body = await res.json() as any;
    const q = body?.query_summary;
    const pos = Number(q?.total_positive), neg = Number(q?.total_negative);
    if (body?.success !== 1 || !Number.isFinite(pos) || !Number.isFinite(neg)) return { ok: false, reason: 'unavailable', message: 'Unexpected response from Steam.' };
    const total = pos + neg;
    if (total === 0) return { ok: false, reason: 'no-data', message: 'Steam has no user reviews for this game.' };
    return { ok: true, score: {
      source: 'steam', sourceName: 'Steam user reviews', score: Math.round((pos / total) * 1000) / 10,
      scaleMin: 0, scaleMax: 100, scaleLabel: '% positive', reviewCount: total,
      url: `https://store.steampowered.com/app/${appId}#app_reviews_hash`, origin: 'platform',
    } };
  } catch (e) {
    return { ok: false, reason: 'unavailable', message: (e as Error).name === 'AbortError' ? 'Steam did not respond in time.' : `Could not reach Steam: ${(e as Error).message}` };
  } finally { clearTimeout(timer); }
}
