import type { Fetch } from '../reviews/steam.ts';
import type { SecretStore } from '../services/secrets.ts';

/**
 * Twitch via its official API. Sign-in uses Twitch's Device Code flow for public clients: the user types a short code on
 * twitch.tv, Alload never sees their password, and no client secret is needed (a desktop app cannot keep one).
 * The only permission asked for is user:read:follows (who you follow). Tokens are kept in the SecretStore.
 */
export const TWITCH_SCOPES = 'user:read:follows';
const ID = 'https://id.twitch.tv/oauth2';
const API = 'https://api.twitch.tv/helix';
const LOGIN = /^[a-z0-9_]{1,25}$/;

export interface LiveStream {
  platform: 'twitch'; channelId: string; login: string; name: string; title: string; game: string;
  viewers: number; startedAt: string; thumbnail: string | null; url: string; starred: boolean;
}
export interface Channel { channelId: string; login: string; name: string }
interface Tokens { access: string; refresh: string | null; userId: string; login: string; expiresAt: number }

const form = (o: Record<string, string>) => Object.entries(o).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');

export class TwitchClient {
  private fetch: Fetch; private secrets: SecretStore; private clientId: () => string | null;
  private pending: { deviceCode: string; userCode: string; uri: string; expiresAt: number; interval: number } | null = null;
  constructor(fetchFn: Fetch, secrets: SecretStore, clientId: () => string | null) { this.fetch = fetchFn; this.secrets = secrets; this.clientId = clientId; }

  private cid(): string { const c = this.clientId(); if (!c) throw new Error('Twitch is not set up yet: add a Twitch Client ID in Settings.'); return c; }
  private async post(url: string, body: Record<string, string>) {
    return this.fetch(url, { method: 'POST', body: form(body), headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(15000) });
  }
  private async tokens(): Promise<Tokens | null> {
    const raw = await this.secrets.get('twitch');
    if (!raw) return null;
    try { return JSON.parse(raw) as Tokens; } catch { return null; }
  }

  async status(): Promise<{ configured: boolean; connected: boolean; login: string | null; pending: { userCode: string; uri: string } | null }> {
    const t = await this.tokens();
    return { configured: !!this.clientId(), connected: !!t, login: t?.login ?? null,
      pending: this.pending && this.pending.expiresAt > Date.now() ? { userCode: this.pending.userCode, uri: this.pending.uri } : null };
  }

  /** Step 1: ask Twitch for a code the user enters at twitch.tv/activate. */
  async startSignIn(): Promise<{ userCode: string; uri: string; expiresIn: number }> {
    const r = await this.post(`${ID}/device`, { client_id: this.cid(), scopes: TWITCH_SCOPES });
    const j = await r.json() as any;
    if (!r.ok || typeof j?.device_code !== 'string' || typeof j?.user_code !== 'string') throw new Error('Twitch did not start the sign-in. Check the Client ID (it must be a "Public" client).');
    const uri = typeof j.verification_uri === 'string' && j.verification_uri.startsWith('https://') ? j.verification_uri : 'https://www.twitch.tv/activate';
    this.pending = { deviceCode: j.device_code, userCode: j.user_code, uri, expiresAt: Date.now() + (Number(j.expires_in) || 1800) * 1000, interval: Math.max(5, Number(j.interval) || 5) };
    return { userCode: j.user_code, uri, expiresIn: Number(j.expires_in) || 1800 };
  }

  /** Step 2: called repeatedly by the UI until the user has approved. */
  async pollSignIn(): Promise<'pending' | 'connected' | 'expired' | 'denied'> {
    const p = this.pending;
    if (!p) return 'expired';
    if (p.expiresAt < Date.now()) { this.pending = null; return 'expired'; }
    const r = await this.post(`${ID}/token`, { client_id: this.cid(), scopes: TWITCH_SCOPES, device_code: p.deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
    const j = await r.json() as any;
    if (!r.ok) {
      const msg = String(j?.message ?? '');
      if (/pending/i.test(msg)) return 'pending';
      this.pending = null;
      return /denied|access_denied/i.test(msg) ? 'denied' : 'expired';
    }
    if (typeof j?.access_token !== 'string') return 'pending';
    const who = await this.validate(j.access_token);
    if (!who) throw new Error('Twitch returned a token Alload could not verify.');
    await this.save({ access: j.access_token, refresh: typeof j.refresh_token === 'string' ? j.refresh_token : null, userId: who.userId, login: who.login, expiresAt: Date.now() + (Number(j.expires_in) || 3600) * 1000 });
    this.pending = null;
    return 'connected';
  }

  private async save(t: Tokens) { await this.secrets.set('twitch', JSON.stringify(t)); }
  private async validate(access: string): Promise<{ userId: string; login: string } | null> {
    const r = await this.fetch(`${ID}/validate`, { headers: { Authorization: `OAuth ${access}` }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) return null;
    const j = await r.json() as any;
    return typeof j?.user_id === 'string' && typeof j?.login === 'string' ? { userId: j.user_id, login: j.login } : null;
  }
  private async refresh(t: Tokens): Promise<Tokens | null> {
    if (!t.refresh) return null;
    const r = await this.post(`${ID}/token`, { client_id: this.cid(), grant_type: 'refresh_token', refresh_token: t.refresh });
    if (!r.ok) return null;
    const j = await r.json() as any;
    if (typeof j?.access_token !== 'string') return null;
    const n: Tokens = { ...t, access: j.access_token, refresh: typeof j.refresh_token === 'string' ? j.refresh_token : t.refresh, expiresAt: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
    await this.save(n);
    return n;
  }

  /** GET a Helix endpoint as the signed-in user, refreshing the token once if Twitch says it expired. */
  private async helix(path: string): Promise<any> {
    let t = await this.tokens();
    if (!t) throw new Error('Not connected to Twitch.');
    const call = (tok: Tokens) => this.fetch(`${API}${path}`, { headers: { 'Client-Id': this.cid(), Authorization: `Bearer ${tok.access}` }, signal: AbortSignal.timeout(15000) });
    let r = await call(t);
    if (r.status === 401) {
      t = await this.refresh(t);
      if (!t) { await this.secrets.delete('twitch'); throw new Error('Your Twitch sign-in expired. Connect Twitch again.'); }
      r = await call(t);
    }
    if (!r.ok) throw new Error(`Twitch answered ${r.status}.`);
    return r.json();
  }
  private async userId(): Promise<string> { const t = await this.tokens(); if (!t) throw new Error('Not connected to Twitch.'); return t.userId; }

  /** Followed channels that are live now (Twitch: GET /streams/followed). */
  async followedLive(): Promise<Omit<LiveStream, 'starred'>[]> {
    const uid = await this.userId();
    const out: Omit<LiveStream, 'starred'>[] = [];
    let cursor = '';
    for (let page = 0; page < 5; page++) {
      const j = await this.helix(`/streams/followed?user_id=${encodeURIComponent(uid)}&first=100${cursor ? `&after=${encodeURIComponent(cursor)}` : ''}`);
      for (const s of Array.isArray(j?.data) ? j.data : []) {
        if (typeof s.user_login !== 'string' || !LOGIN.test(s.user_login)) continue;
        const thumb = typeof s.thumbnail_url === 'string' && s.thumbnail_url.startsWith('https://') ? s.thumbnail_url.replace('{width}', '440').replace('{height}', '248') : null;
        out.push({ platform: 'twitch', channelId: String(s.user_id), login: s.user_login, name: String(s.user_name ?? s.user_login).slice(0, 60),
          title: String(s.title ?? '').slice(0, 200), game: String(s.game_name ?? '').slice(0, 80), viewers: Number(s.viewer_count) || 0,
          startedAt: String(s.started_at ?? ''), thumbnail: thumb, url: `https://www.twitch.tv/${s.user_login}` });
      }
      cursor = j?.pagination?.cursor ?? '';
      if (!cursor) break;
    }
    return out;
  }

  /** Everyone the user follows (for starring channels that are offline). */
  async followedChannels(): Promise<Channel[]> {
    const uid = await this.userId();
    const out: Channel[] = [];
    let cursor = '';
    for (let page = 0; page < 10; page++) {
      const j = await this.helix(`/channels/followed?user_id=${encodeURIComponent(uid)}&first=100${cursor ? `&after=${encodeURIComponent(cursor)}` : ''}`);
      for (const c of Array.isArray(j?.data) ? j.data : []) {
        if (typeof c.broadcaster_login === 'string' && LOGIN.test(c.broadcaster_login)) out.push({ channelId: String(c.broadcaster_id), login: c.broadcaster_login, name: String(c.broadcaster_name ?? c.broadcaster_login).slice(0, 60) });
      }
      cursor = j?.pagination?.cursor ?? '';
      if (!cursor) break;
    }
    return out;
  }

  async disconnect(): Promise<void> {
    const t = await this.tokens();
    const c = this.clientId();
    if (t && c) { try { await this.post(`${ID}/revoke`, { client_id: c, token: t.access }); } catch { /* still forget locally */ } }
    await this.secrets.delete('twitch');
    this.pending = null;
  }
}

/** Starred first, then by viewers (most or least first). */
export function sortStreams<T extends { starred: boolean; viewers: number; name: string }>(list: T[], order: 'most' | 'least'): T[] {
  return [...list].sort((a, b) => Number(b.starred) - Number(a.starred) || (order === 'most' ? b.viewers - a.viewers : a.viewers - b.viewers) || a.name.localeCompare(b.name));
}
