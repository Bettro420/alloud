const token = document.querySelector<HTMLMetaElement>('meta[name="alload-token"]')?.content ?? '';

export class ApiError extends Error { status: number; constructor(status: number, msg: string) { super(msg); this.status = status; } }

export async function api<T = any>(path: string, opts: { method?: string; json?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch('/api' + path, {
      method: opts.method ?? (opts.json !== undefined ? 'POST' : 'GET'),
      headers: { 'x-alload-token': token, 'content-type': 'application/json' },
      body: opts.json !== undefined ? JSON.stringify(opts.json) : undefined,
    });
  } catch {
    throw new ApiError(0, 'Cannot reach the Alload service. Is it still running?');
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error ?? `Request failed (${res.status})`);
  return body as T;
}

export const fmtBytes = (n: number | null | undefined) => {
  if (n == null) return 'Unknown';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${u[i]}`;
};
export const fmtHours = (s: number) => s <= 0 ? '—' : s < 3600 ? `${Math.max(1, Math.round(s / 60))} min` : `${(s / 3600).toFixed(s >= 36000 ? 0 : 1)} h`;
export const fmtDate = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : 'Unknown';
export const fmtAgo = (iso: string | null | undefined) => {
  if (!iso) return 'Never';
  const d = (Date.now() - new Date(iso).getTime()) / 1000;
  if (d < 60) return 'Just now'; if (d < 3600) return `${Math.floor(d / 60)} min ago`;
  if (d < 86400) return `${Math.floor(d / 3600)} h ago`; return `${Math.floor(d / 86400)} d ago`;
};

// Store colours (the one place Alload uses colour): flat fills and text only, no glow or shadow.
export const PLATFORM_COLORS: Record<string, string> = {
  steam: '#3b82f6', epic: '#a855f7', battlenet: '#14b8a6', riot: '#ef4444', gog: '#ec4899', ubisoft: '#38bdf8',
  ea: '#f97316', xbox: '#22c55e', amazon: '#eab308', itch: '#fb7185', manual: '#a6a6a6',
};
export const PLATFORM_SHORT: Record<string, string> = {
  steam: 'Steam', epic: 'Epic', riot: 'Riot', gog: 'GOG', ubisoft: 'Ubisoft', ea: 'EA', battlenet: 'Battle.net',
  xbox: 'Xbox', amazon: 'Amazon', itch: 'itch.io', manual: 'Manual',
};
