import { Clock3, Database, Download, FileText, Files, Folder, HardDrive, Hash, Layers3, Plus, RefreshCw, Search, Settings2, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Badge, Empty, ErrorNotice, Kpi, PanelHeading, formatDate, formatNumber, messageOf, statusTone } from '../components/ui';
import { pipelineApi, type Inspector, type SourceDocument } from '../services/pipelineApi';

export default function DocumentExplorer({ revision }: { revision: number }) {
  const [docs, setDocs] = useState<SourceDocument[]>([]);
  const [size, setSize] = useState(0);
  const [selected, setSelected] = useState('');
  const [inspection, setInspection] = useState<Inspector>();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('All');
  const [chunkSearch, setChunkSearch] = useState('');
  const [sort, setSort] = useState('index');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    pipelineApi.tree().then((tree) => {
      if (!alive) return;
      setDocs(tree.documents); setSize(tree.storage_bytes);
      setSelected((key) => tree.documents.some((row) => row.file_key === key) ? key : tree.documents[0]?.file_key || '');
    }).catch((cause) => { if (alive) setError(messageOf(cause)); });
    return () => { alive = false; };
  }, [revision, reload]);

  useEffect(() => {
    if (!selected) return;
    let alive = true;
    pipelineApi.chunks(selected).then((result) => { if (alive) setInspection(result); })
      .catch((cause) => { if (alive) setError(messageOf(cause)); });
    return () => { alive = false; };
  }, [selected, revision, reload]);

  async function perform(action: () => Promise<string>) {
    setBusy(true); setError(''); setNotice('');
    try { setNotice(await action()); setReload((value) => value + 1); }
    catch (cause) { setError(messageOf(cause)); }
    finally { setBusy(false); }
  }

  const rows = docs.filter((doc) => doc.file_key.toLowerCase().includes(search.toLowerCase()) && (filter === 'All' || doc.status === filter));
  const folders = new Map<string, SourceDocument[]>();
  for (const row of rows) {
    const folder = row.file_key.includes('/') ? row.file_key.split('/')[0] : 'Root';
    const entries = folders.get(folder);
    if (entries) entries.push(row);
    else folders.set(folder, [row]);
  }
  const doc = docs.find((row) => row.file_key === selected);
  const chunks = (inspection?.chunks || []).filter((chunk) => (chunk.text + ' ' + chunk.chunk_id).toLowerCase().includes(chunkSearch.toLowerCase()))
    .sort((a, b) => sort === 'tokens' ? b.token_count - a.token_count : a.chunk_index - b.chunk_index);
  const latest = docs.reduce<string | null>((value, row) => row.last_updated && (!value || row.last_updated > value) ? row.last_updated : value, null);

  return <>
    <div className="page-title"><div><div className="eyebrow"><Folder size={14}/> Source inventory</div>
      <h1>Document &amp; Chunk Explorer</h1><p>Inspect source files, compare content hashes, and verify indexed vectors.</p></div></div>
    <ErrorNotice error={error}/>{notice && <div className="notice" role="status">{notice}</div>}
    <div className="kpi-grid">
      <Kpi label="Total Monitored Files" value={formatNumber(docs.filter((row) => row.status !== 'Deleted').length)} detail="Current S3 objects" icon={Files} tone="green"/>
      <Kpi label="Total Vector Chunks" value={formatNumber(docs.reduce((sum, row) => sum + row.chunk_count, 0))} detail="Tracked document chunks" icon={Database}/>
      <Kpi label="Last Sync Activity" value={formatDate(latest)} detail="Latest file state change" icon={Clock3} tone="purple"/>
      <Kpi label="Storage Used" value={(size / 1048576).toFixed(2) + ' MB'} detail="Current monitored objects" icon={HardDrive} tone="amber"/>
    </div>
    <div className="explorer-grid">
      <aside className="panel">
        <PanelHeading title="S3 Document Tree" icon={Folder}/>
        <div className="tree-controls">
          <label className="search-field"><Search size={15}/><input aria-label="Search source files" placeholder="Search files…" value={search} onChange={(event) => setSearch(event.target.value)}/></label>
          <select aria-label="Filter sync status" value={filter} onChange={(event) => setFilter(event.target.value)}>
            {['All', 'Synced', 'Skipped', 'Deleted', 'Pending'].map((status) => <option key={status}>{status}</option>)}
          </select>
          <button className="button button-primary w-full justify-center" disabled={busy} onClick={() => fileInput.current?.click()}><Plus size={16}/>Upload / Test Sync</button>
          <input ref={fileInput} type="file" accept=".pdf,.txt,.md" hidden onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void perform(async () => {
              const result = await pipelineApi.upload(file);
              setInspection(undefined); setSelected(result.file_key);
              return 'Uploaded ' + result.file_key;
            });
          }}/>
        </div>
        <div className="tree-body">{[...folders].map(([folder, entries]) => <details key={folder} open>
          <summary><Folder size={15}/>{folder}/ <span>{entries.length}</span></summary>
          {entries.map((row) => <button className={'file-row ' + (row.file_key === selected ? 'selected' : '')} key={row.file_key}
            onClick={() => { if (row.file_key !== selected) { setInspection(undefined); setSelected(row.file_key); } }}>
            <FileText size={15}/><span><strong title={row.file_key}>{row.file_key.split('/').slice(folder === 'Root' ? 0 : 1).join('/')}</strong>
              <small>{row.chunk_count} chunks</small></span><Badge tone={statusTone(row.status)}>{row.status}</Badge>
          </button>)}
        </details>)}</div>
        {!rows.length && <Empty>No files match these filters.</Empty>}
      </aside>
      <section className="panel inspector">
        {doc ? <>
          <PanelHeading title="Document Inspector" detail={doc.file_key} icon={FileText}><Badge tone={statusTone(doc.status)} dot>{doc.status}</Badge></PanelHeading>
          <div className="inspector-actions">
            <button className="button" disabled={busy || doc.status === 'Deleted'} onClick={() => perform(async () => (await pipelineApi.resync(selected)).status)}><RefreshCw size={15}/>Re-sync File</button>
            <button className="button" disabled={busy || doc.status === 'Deleted'} onClick={() => perform(async () => { await pipelineApi.download(selected); return 'Download started'; })}><Download size={15}/>Download File</button>
            <button className="button button-danger" disabled={busy || doc.status === 'Deleted'} onClick={() => {
              if (window.confirm('Delete this S3 source and remove its vector chunks?')) void perform(async () => (await pipelineApi.remove(selected)).status);
            }}><Trash2 size={15}/>Delete Source &amp; Chunks</button>
          </div>
          <div className="summary-grid">
            <div><h3><Hash size={15}/>Content Hash Compare</h3><small>Previous SHA-256</small><code title={inspection?.previous_hash || ''}>{inspection?.previous_hash || '—'}</code>
              <small>Current SHA-256</small><code title={inspection?.current_hash || ''}>{inspection?.current_hash || '—'}</code>
              {inspection?.previous_hash && inspection?.current_hash && <Badge tone="green">Content Changed (Re-indexed)</Badge>}</div>
            <div><h3><Settings2 size={15}/>Chunking Configuration</h3><p>{inspection?.chunking.semantic_boundaries ? 'Boundary-aware character splitter' : 'Fixed character windows'}</p>
              <small>Size <b>{inspection?.chunking.chunk_size ?? '—'}</b> · Overlap <b>{inspection?.chunking.chunk_overlap ?? '—'}</b></small></div>
            <div><h3><Database size={15}/>Vector DB Target</h3><p>OpenSearch Serverless</p><small>Vector dimensions <b>1,024</b></small></div>
          </div>
          <PanelHeading title="Generated Vector Chunks" detail={chunks.length + ' visible chunks'} icon={Layers3}>
            <label className="search-field"><Search size={15}/><input aria-label="Search chunks" placeholder="Search chunks…" value={chunkSearch} onChange={(event) => setChunkSearch(event.target.value)}/></label>
            <select aria-label="Sort chunks" value={sort} onChange={(event) => setSort(event.target.value)}><option value="index">Chunk index</option><option value="tokens">Token count</option></select>
          </PanelHeading>
          <div className="chunk-grid">{chunks.map((chunk) => <article key={chunk.chunk_id} className="chunk-card">
            <div className="chunk-title"><strong>Chunk #{String(chunk.chunk_index + 1).padStart(3, '0')}</strong><Badge tone="green">Embedded</Badge></div>
            <small>~{chunk.token_count} tokens</small><p>{chunk.text}</p>
            <dl><dt>chunk_id</dt><dd title={chunk.chunk_id}>{chunk.chunk_id}</dd><dt>hash_v2</dt><dd title={chunk.content_hash}>{chunk.content_hash}</dd>
              <dt>OpenSearch ID</dt><dd title={chunk.opensearch_doc_id}>{chunk.opensearch_doc_id}</dd></dl>
          </article>)}</div>
          {!chunks.length && <Empty>{inspection ? 'No visible chunks match this view.' : 'Loading indexed chunks…'}</Empty>}
        </> : <Empty>Select a document to inspect its vectors.</Empty>}
      </section>
    </div>
  </>;
}
