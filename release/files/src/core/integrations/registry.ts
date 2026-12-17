import type { PlatformAdapter } from './adapter.ts';
import type { PlatformId } from '../types.ts';
import { steamAdapter } from './steam.ts';
import { epicAdapter } from './epic.ts';
import {
  amazonAdapter, battlenetAdapter, eaAdapter, gogAdapter, itchAdapter, manualAdapter,
  riotAdapter, ubisoftAdapter, xboxAdapter,
} from './library-only.ts';

export const ADAPTERS: Record<PlatformId, PlatformAdapter> = {
  steam: steamAdapter, epic: epicAdapter, riot: riotAdapter, gog: gogAdapter, ubisoft: ubisoftAdapter,
  ea: eaAdapter, battlenet: battlenetAdapter, xbox: xboxAdapter, amazon: amazonAdapter, itch: itchAdapter,
  manual: manualAdapter,
};

export function getAdapter(id: PlatformId): PlatformAdapter {
  const a = ADAPTERS[id];
  if (!a) throw new Error(`Unknown platform: ${id}`);
  return a;
}
