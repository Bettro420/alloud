import { useState } from 'react';
import { api } from './api';
import { Icon, useToast } from './components';

/** The one "Check for games" button: scans every store that can detect installed games. */
export function CheckForGames({ onDone }: { onDone?: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const r: any[] = await api('/platforms/sync-all', { json: {} });
      const bad = r.filter(x => x.status !== 'ok');
      toast(r.map(x => x.message).join(' · '), bad.length === r.length ? 'err' : 'ok');
      onDone?.();
    } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  };
  return <button className="btn" disabled={busy} onClick={run}><Icon n="refresh" size={16} />{busy ? 'Checking…' : 'Check for games'}</button>;
}
