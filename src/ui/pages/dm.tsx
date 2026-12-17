import { useEffect, useState } from 'react';
import { api, fmtBytes } from '../api';
import { Confirm, Empty, ErrorBox, Icon, useAsync, useToast } from '../components';

const STATUS: Record<string, string> = { queued: 'Queued', downloading: 'Downloading', paused: 'Paused', completed: 'Done', failed: 'Failed', canceled: 'Canceled' };

export function DownloadManagerPage() {
  const toast = useToast();
  const data = useAsync<any>(() => api('/downloads'), []);
  const [url, setUrl] = useState('');
  const [dir, setDir] = useState<string | null>(null);
  const [removing, setRemoving] = useState<any>(null);
  const items: any[] = data.data?.items ?? [];
  const busy = items.some(d => d.status === 'downloading' || d.status === 'queued');
  useEffect(() => { const t = setInterval(() => data.reload(), busy ? 1000 : 5000); return () => clearInterval(t); }, [busy]);

  const add = async () => { try { await api('/downloads', { json: { url } }); setUrl(''); data.reload(); } catch (e: any) { toast(e.message, 'err'); } };
  const act = async (id: number, a: string) => {
    try { const r = await api(`/downloads/${id}/${a}`, { json: {} }); if (a === 'reveal' && !r.ok) toast(r.message, 'err'); data.reload(); } catch (e: any) { toast(e.message, 'err'); }
  };
  const remove = async (d: any, deleteFile: boolean) => {
    try { await api(`/downloads/${d.id}${deleteFile ? '?deleteFile=1&confirm=1' : ''}`, { method: 'DELETE' }); setRemoving(null); data.reload(); } catch (e: any) { toast(e.message, 'err'); }
  };
  const saveDir = async () => { try { await api('/downloads/dir', { method: 'PUT', json: { dir } }); setDir(null); data.reload(); toast('Download folder saved.', 'ok'); } catch (e: any) { toast(e.message, 'err'); } };

  return (
    <div className="page">
      <h1>Download Manager</h1>
      <p className="sub">Paste a link to download it. Downloads can be paused and continued later, even after restarting Alload, when the server allows it.</p>
      <div className="toolbar dm-add">
        <input className="input" placeholder="https://…" aria-label="Link to download" value={url} onChange={e => setUrl(e.target.value)} onKeyDown={e => e.key === 'Enter' && url.trim() && add()} />
        <button className="btn primary" disabled={!url.trim()} onClick={add}><Icon n="download" size={16} /> Download</button>
      </div>
      <div className="toolbar muted small">
        {dir === null ? <>Saving to <code>{data.data?.dir ?? '…'}</code> <button className="linklike" onClick={() => setDir(data.data?.dir ?? '')}>Change</button></>
          : <><input className="input" aria-label="Download folder" value={dir} onChange={e => setDir(e.target.value)} /><button className="btn sm" onClick={saveDir}>Save</button><button className="btn sm" onClick={() => setDir(null)}>Cancel</button></>}
        {items.some(d => d.status === 'completed' || d.status === 'canceled') && <button className="btn sm" style={{ marginLeft: 'auto' }} onClick={async () => { await api('/downloads/clear', { json: {} }); data.reload(); }}>Clear finished</button>}
      </div>
      {data.error ? <ErrorBox message={data.error} retry={data.reload} />
        : items.length === 0 ? <Empty title="No downloads yet"><p>Downloads you start here appear in this list. A browser extension that sends Chrome downloads here is planned.</p></Empty>
        : <div className="list">{items.map(d => {
          const pct = d.totalBytes ? Math.min(100, Math.round(d.receivedBytes / d.totalBytes * 100)) : null;
          return (
            <div key={d.id} className="panel dl-row">
              <div className="dl-head"><b title={d.path}>{d.fileName}</b><span className={`chip dl-${d.status}`}>{STATUS[d.status]}</span></div>
              <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined} aria-label={`${d.fileName} progress`}>
                <span style={{ width: `${d.status === 'completed' ? 100 : pct ?? (d.status === 'downloading' ? 100 : 0)}%` }} className={pct === null && d.status === 'downloading' ? 'indeterminate' : ''} /></div>
              <div className="dl-foot muted small">
                <span>{fmtBytes(d.receivedBytes)}{d.totalBytes ? ` of ${fmtBytes(d.totalBytes)}` : ''}{pct !== null && d.status !== 'completed' ? ` · ${pct}%` : ''}{d.status === 'downloading' && d.speedBps ? ` · ${fmtBytes(d.speedBps)}/s` : ''}
                  {d.status === 'paused' && !d.resumable ? ' · this server does not support continuing; it will start over' : ''}{d.error ? ` · ${d.error}` : ''}</span>
                <span className="dl-actions">
                  {(d.status === 'downloading' || d.status === 'queued') && <button className="btn sm" onClick={() => act(d.id, 'pause')}><Icon n="pause" size={14} /> Pause</button>}
                  {(d.status === 'paused' || d.status === 'failed') && <button className="btn sm" onClick={() => act(d.id, 'resume')}><Icon n="play" size={14} /> {d.status === 'failed' ? 'Retry' : 'Resume'}</button>}
                  {d.status !== 'completed' && d.status !== 'canceled' && <button className="btn sm" onClick={() => act(d.id, 'cancel')}>Cancel</button>}
                  <button className="btn sm" onClick={() => act(d.id, 'reveal')}><Icon n="folder" size={14} /> Show</button>
                  <button className="btn sm" aria-label={`Remove ${d.fileName} from the list`} onClick={() => setRemoving(d)}><Icon n="x" size={14} /></button>
                </span>
              </div>
            </div>);
        })}</div>}
      {removing && (removing.status === 'completed'
        ? <Confirm title={`Remove ${removing.fileName}?`} confirmLabel="Remove from list" body={<>The file stays in your folder. <button className="linklike danger-text" onClick={() => remove(removing, true)}>Delete the file too</button></>} onNo={() => setRemoving(null)} onYes={() => remove(removing, false)} />
        : <Confirm title={`Remove ${removing.fileName}?`} confirmLabel="Remove" danger body="The unfinished download stops and its partial data is deleted." onNo={() => setRemoving(null)} onYes={() => remove(removing, false)} />)}
    </div>
  );
}
