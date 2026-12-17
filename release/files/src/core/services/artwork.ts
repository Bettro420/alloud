import { existsSync, readFileSync, statSync } from 'node:fs';
import { normalizeTitle } from '../database/library.ts';

export interface Art { cover: string | null; hero: string | null; developer?: string | null; description?: string | null }

const STEAM = 'https://cdn.cloudflare.steamstatic.com/steam/apps';
/** Steam's public store artwork for an app id (portrait capsule + wide hero). */
export function steamArt(appId: string): Art | null {
  if (!/^\d{1,10}$/.test(appId)) return null;
  return { cover: `${STEAM}/${appId}/library_600x900.jpg`, hero: `${STEAM}/${appId}/library_hero.jpg` };
}

const MAX_CATALOG_BYTES = 60 * 1024 * 1024;
const EPIC_HOST = /^https:\/\/[a-z0-9.-]*epicgames\.com\//i;

export interface EpicCatalog { byAppId: Map<string, Art>; byTitle: Map<string, Art> }

/**
 * Reads the Epic Games Launcher's OWN local catalog cache (Data/Catalog/catcache.bin: base64 JSON). Read-only; no network,
 * no login. Undocumented format, so every field is validated and anything unexpected is skipped.
 */
export function loadEpicCatalog(file: string): EpicCatalog | null {
  try {
    if (!existsSync(file) || statSync(file).size > MAX_CATALOG_BYTES) return null;
    const list = JSON.parse(Buffer.from(readFileSync(file, 'utf8').trim(), 'base64').toString('utf8')) as unknown;
    if (!Array.isArray(list)) return null;
    const byAppId = new Map<string, Art>(), byTitle = new Map<string, Art>();
    for (const it of list as Record<string, unknown>[]) {
      const images = Array.isArray(it['keyImages']) ? (it['keyImages'] as Record<string, unknown>[]) : [];
      const pick = (...types: string[]) => {
        for (const t of types) { const m = images.find(i => i['type'] === t && typeof i['url'] === 'string' && EPIC_HOST.test(i['url'] as string)); if (m) return m['url'] as string; }
        return null;
      };
      const cover = pick('DieselGameBoxTall', 'OfferImageTall', 'Thumbnail');
      const hero = pick('DieselGameBox', 'DieselStoreFrontWide', 'OfferImageWide');
      if (!cover && !hero) continue;
      const art: Art = {
        cover, hero,
        developer: typeof it['developer'] === 'string' && it['developer'] ? (it['developer'] as string).slice(0, 200) : null,
        description: typeof it['description'] === 'string' && it['description'] ? (it['description'] as string).slice(0, 1000) : null,
      };
      const rel = Array.isArray(it['releaseInfo']) ? (it['releaseInfo'] as Record<string, unknown>[]) : [];
      for (const r of rel) if (typeof r['appId'] === 'string') byAppId.set(r['appId'], art);
      if (typeof it['title'] === 'string' && !it['mainGameItem']) { const k = normalizeTitle(it['title'] as string); if (k && !byTitle.has(k)) byTitle.set(k, art); }
    }
    return { byAppId, byTitle };
  } catch { return null; }
}
