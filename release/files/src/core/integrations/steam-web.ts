import type { Fetch } from '../reviews/steam.ts';

export interface OwnedGame { appId: string; title: string; playtimeSeconds: number; lastPlayedAt: string | null }

const STEAMID = /^\d{17}$/;

export type OwnedResult = { ok: true; games: OwnedGame[] } | { ok: false; message: string };

/**
 * Official Steam Web API: IPlayerService/GetOwnedGames. Needs the user's own API key
 * (https://steamcommunity.com/dev/apikey) and a SteamID64, and the profile's game details must be public.
 * The key is passed per call from the environment and is never stored or logged.
 */
export async function fetchOwnedGames(apiKey: string, steamId: string, fetchFn: Fetch): Promise<OwnedResult> {
  if (!apiKey) return { ok: false, message: 'No Steam Web API key. Set the ALLOAD_STEAM_API_KEY environment variable.' };
  if (!STEAMID.test(steamId)) return { ok: false, message: 'SteamID must be the 17-digit SteamID64.' };
  const url = 'https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/?' +
    new URLSearchParams({ key: apiKey, steamid: steamId, include_appinfo: '1', include_played_free_games: '1', format: 'json' });
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 15_000);
  try {
    const res = await fetchFn(url, { signal: ctl.signal });
    if (res.status === 401 || res.status === 403) return { ok: false, message: 'Steam rejected the API key (it may be invalid or revoked).' };
    if (!res.ok) return { ok: false, message: `Steam responded with HTTP ${res.status}.` };
    const body = await res.json() as any;
    const list = body?.response?.games;
    if (!Array.isArray(list)) return { ok: false, message: 'Steam returned no game list. Is the profile\'s "Game details" setting public?' };
    const games: OwnedGame[] = [];
    for (const g of list) {
      const id = String(g?.appid ?? '');
      if (!/^\d{1,10}$/.test(id) || typeof g?.name !== 'string' || !g.name.trim()) continue;
      const played = Number(g.rtime_last_played);
      games.push({ appId: id, title: g.name, playtimeSeconds: Math.max(0, Math.round(Number(g.playtime_forever ?? 0) * 60)),
        lastPlayedAt: played > 0 ? new Date(played * 1000).toISOString() : null });
    }
    return { ok: true, games };
  } catch (e) {
    return { ok: false, message: (e as Error).name === 'AbortError' ? 'Steam did not respond in time.' : 'Could not reach Steam.' }; // no URL in message: it contains the key
  } finally { clearTimeout(timer); }
}
