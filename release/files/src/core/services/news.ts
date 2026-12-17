import type { Fetch } from '../reviews/steam.ts';

export interface NewsItem { appId: string; gameId: number; game: string; title: string; url: string; date: string; source: string; summary: string }

/** Plain text from Steam news content (BBCode + HTML), shortened. */
export function plainSummary(s: string, max = 220): string {
  const t = s.replace(/\[\/?[a-z0-9*]+(=[^\]]*)?\]/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/\{STEAM_CLAN_IMAGE\}\S*/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/https?:\/\/\S+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1).replace(/\s+\S*$/, '') + '…' : t;
}

const cache = new Map<string, { at: number; items: Omit<NewsItem, 'gameId' | 'game'>[] }>();
const TTL = 2 * 3600_000;

/**
 * News for the given Steam games from Steam's official public news API (no key, no login).
 * Failing games are skipped; the result is newest first.
 */
export async function steamNews(games: { appId: string; gameId: number; title: string }[], fetchFn: Fetch, perGame = 2): Promise<NewsItem[]> {
  const out: NewsItem[] = [];
  await Promise.all(games.map(async g => {
    if (!/^\d{1,10}$/.test(g.appId)) return;
    let c = cache.get(g.appId);
    if (!c || Date.now() - c.at > TTL) {
      try {
        const r = await fetchFn(`https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=${g.appId}&count=${perGame}&maxlength=600&format=json`, { signal: AbortSignal.timeout(10000) });
        if (!r.ok) return;
        const items = ((await r.json()) as any)?.appnews?.newsitems;
        if (!Array.isArray(items)) return;
        c = { at: Date.now(), items: items.flatMap((n: any) => {
          const url = typeof n.url === 'string' && /^https:\/\//.test(n.url) ? n.url : null;
          if (!url || typeof n.title !== 'string' || typeof n.date !== 'number') return [];
          return [{ appId: g.appId, title: n.title.slice(0, 200), url, date: new Date(n.date * 1000).toISOString(),
            source: typeof n.feedlabel === 'string' ? n.feedlabel.slice(0, 60) : 'Steam', summary: plainSummary(String(n.contents ?? '')) }];
        }) };
        cache.set(g.appId, c);
      } catch { return; }
    }
    for (const it of c.items) out.push({ ...it, gameId: g.gameId, game: g.title });
  }));
  return out.sort((a, b) => b.date.localeCompare(a.date));
}
