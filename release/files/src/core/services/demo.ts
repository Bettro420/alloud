import type { Library } from '../database/library.ts';
import type { PlatformId } from '../types.ts';

// DEMO DATA ONLY. Every game here is fictional, every score is fabricated for UI testing,
// and every row is tagged origin='demo' so the UI labels it and it can be removed in one click.

interface DemoGame {
  title: string; dev: string; pub: string; release: string; genres: string[]; desc: string;
  stores: { platform: PlatformId; installed: boolean; sizeGB?: number; update?: boolean }[];
  hours: number; daysAgo: number | null; review?: { score: number; count: number };
}

const DEMO: DemoGame[] = [
  { title: 'Starlit Drifter', dev: 'Nebula Forge', pub: 'Nebula Forge', release: '2024-03-14', genres: ['Action', 'Sci-Fi'],
    desc: 'A fictional space-salvage adventure used to demonstrate Alload\'s interface.',
    stores: [{ platform: 'steam', installed: true, sizeGB: 42, update: true }, { platform: 'epic', installed: false }], hours: 38, daysAgo: 1, review: { score: 87, count: 12040 } },
  { title: 'Hollow Parish', dev: 'Lantern Hill', pub: 'Gravel Road', release: '2023-10-31', genres: ['Horror', 'Adventure'],
    desc: 'A fictional gothic mystery. Demo entry.', stores: [{ platform: 'gog', installed: true, sizeGB: 18 }], hours: 12, daysAgo: 6, review: { score: 79, count: 2310 } },
  { title: 'Rally Ember 4', dev: 'Turbine Works', pub: 'Turbine Works', release: '2025-06-02', genres: ['Racing', 'Sports'],
    desc: 'A fictional rally racer. Demo entry.', stores: [{ platform: 'ea', installed: true, sizeGB: 64, update: true }], hours: 71, daysAgo: 0 },
  { title: 'Quiet Orchard', dev: 'Moss & Pebble', pub: 'Moss & Pebble', release: '2022-04-21', genres: ['Simulation', 'Indie'],
    desc: 'A fictional cozy farming game. Demo entry.', stores: [{ platform: 'itch', installed: true, sizeGB: 1 }, { platform: 'steam', installed: false }], hours: 140, daysAgo: 3, review: { score: 94, count: 880 } },
  { title: 'Vanguard Protocol', dev: 'Ironclad Digital', pub: 'Ironclad Digital', release: '2026-01-20', genres: ['Shooter', 'Action'],
    desc: 'A fictional tactical shooter. Demo entry.', stores: [{ platform: 'battlenet', installed: false }], hours: 0, daysAgo: null },
  { title: 'Lanternfall Chronicles', dev: 'Wick & Wren', pub: 'Paper Crown', release: '2021-11-09', genres: ['RPG', 'Fantasy'],
    desc: 'A fictional fantasy RPG. Demo entry.', stores: [{ platform: 'epic', installed: true, sizeGB: 95 }, { platform: 'gog', installed: false }], hours: 210, daysAgo: 12, review: { score: 91, count: 45100 } },
  { title: 'Pixel Harbor', dev: 'Tiny Tide', pub: 'Tiny Tide', release: '2024-08-08', genres: ['Puzzle', 'Indie'],
    desc: 'A fictional puzzle game. Demo entry.', stores: [{ platform: 'xbox', installed: false }], hours: 4, daysAgo: 40 },
  { title: 'Ashen Circuit', dev: 'Voltage Lab', pub: 'Voltage Lab', release: '2025-11-13', genres: ['Action', 'RPG'],
    desc: 'A fictional cyberpunk action RPG. Demo entry.', stores: [{ platform: 'ubisoft', installed: true, sizeGB: 78 }], hours: 55, daysAgo: 9, review: { score: 82, count: 7300 } },
];

export function loadDemo(lib: Library): number {
  let n = 0;
  for (const d of DEMO) {
    const { id, created } = lib.upsertGame({ title: d.title, developer: d.dev, publisher: d.pub, releaseDate: d.release,
      genres: d.genres, description: d.desc }, 'demo');
    if (!created) continue; // never touch a title the user already has
    n++;
    for (const s of d.stores) {
      lib.upsertOwnership(id, {
        platform: s.platform, externalId: null, installed: s.installed,
        installPath: s.installed ? `/demo/${d.title.replace(/\W+/g, '_')}` : null,
        installSizeBytes: s.installed && s.sizeGB ? s.sizeGB * 1024 ** 3 : null,
        updateStatus: s.update ? 'update-available' : 'unknown',
      }, 'demo');
    }
    if (d.hours > 0 && d.daysAgo !== null) {
      lib.recordPlaytime(id, d.stores[0]!.platform, new Date(Date.now() - d.daysAgo * 86400_000).toISOString(), d.hours * 3600, 'imported');
    }
    if (d.review) lib.upsertReview(id, { source: 'demo', sourceName: 'Demo Source (fictional)', score: d.review.score, scaleMin: 0,
      scaleMax: 100, scaleLabel: '/100', reviewCount: d.review.count, url: null, origin: 'demo' });
  }
  return n;
}
