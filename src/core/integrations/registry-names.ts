import type { PlatformId } from '../types.ts';

export const PLATFORM_NAMES: Record<PlatformId, string> = {
  steam: 'Steam',
  epic: 'Epic Games Store',
  riot: 'Riot Client',
  gog: 'GOG Galaxy',
  ubisoft: 'Ubisoft Connect',
  ea: 'EA app',
  battlenet: 'Battle.net',
  xbox: 'Xbox / PC Game Pass',
  amazon: 'Amazon Games',
  itch: 'itch.io',
  manual: 'Manual / Other',
};
