import { Bot, Database, Fingerprint, Layers3, Save, Send, Settings2, ShieldCheck, Sparkles, UserRound } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Badge, ErrorNotice, PanelHeading, formatDate, messageOf } from '../components/ui';
import { isDemo, pipelineApi, type PipelineConfig, type QueryResult } from '../services/pipelineApi';

function Switch({ label, checked, change, disabled }: {
  label: string; checked: boolean; change?: (value: boolean) => void; disabled?: boolean;
}) {
  return <label className="switch-row"><span>{label}</span><input type="checkbox" role="switch" checked={checked}
    disabled={disabled} onChange={(event) => change?.(event.target.checked)}/><span className="switch-track" aria-hidden="true"/></label>;
}

function Slider({ label, min, max, value, onChange }: {
  label: string; min: number; max: number; value: number; onChange: (value: number) => void;
}) {
  return <label className="slider-row"><span>{label}<b>{value.toLocaleString()} chars</b></span>
    <input type="range" min={min} max={max} step={1} value={value} onChange={(event) => onChange(Number(event.target.value))}/></label>;
}

export default function ConfigSandbox({ revision }: { revision: number }) {
  const [config, setConfig] = useState<PipelineConfig>();
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [asking, setAsking] = useState(false);
  const [question, setQuestion] = useState('');
  const [fileKey, setFileKey] = useState('');
  const [files, setFiles] = useState<string[]>([]);
  const [conversation, setConversation] = useState<{ question: string; result: QueryResult }[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let alive = true;
    Promise.all([pipelineApi.config(), pipelineApi.tree()]).then(([settings, tree]) => {
      if (!alive) return;
      if (!dirty) setConfig(settings);
      setFiles(tree.documents.filter((row) => row.status === 'Synced' || row.status === 'Skipped').map((row) => row.file_key));
    }).catch((cause) => { if (alive) setError(messageOf(cause)); });
    return () => { alive = false; };
  }, [revision, dirty]);

  function update(values: Partial<PipelineConfig>) {
    setConfig((current) => current ? { ...current, ...values } : current);
    setDirty(true); setNotice('');
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!config) return;
    setSaving(true); setError('');
    try {
      setConfig(await pipelineApi.saveConfig(config)); setDirty(false);
      setNotice('Configuration saved for subsequent ingestion events.');
    } catch (cause) { setError(messageOf(cause)); }
    finally { setSaving(false); }
  }

  async function ask(event: FormEvent) {
    event.preventDefault();
    const text = question.trim();
    if (!text) return;
    setAsking(true); setError('');
    try {
      const result = await pipelineApi.query(text, fileKey);
      setConversation((rows) => [...rows, { question: text, result }]); setQuestion('');
    } catch (cause) { setError(messageOf(cause)); }
    finally { setAsking(false); }
  }

  const latest = conversation.at(-1)?.result;
  return <>
    <div className="page-title"><div><div className="eyebrow"><Settings2 size={14}/> Pipeline settings</div>
      <h1>Pipeline Config &amp; Sandbox</h1><p>Tune ingestion and check the source chunks returned by retrieval.</p></div>
      <Badge tone={isDemo ? 'cyan' : 'green'} dot>{isDemo ? 'Demo workspace' : 'AWS connected mode'}</Badge></div>
    <ErrorNotice error={error}/>{notice && <div className="notice" role="status">{notice}</div>}
    <div className="config-grid">
      <form onSubmit={save} className="config-stack">
        {config && <>
          <section className="panel"><PanelHeading title="Chunking Strategy" icon={Layers3}/>
            <div className="form-body">
              <label className="field">Splitter<select value={String(config.semantic_boundaries)} onChange={(event) => update({ semantic_boundaries: event.target.value === 'true' })}>
                <option value="true">Boundary-aware character splitter</option><option value="false">Fixed character window</option></select></label>
              <Slider label="Chunk Size" min={200} max={4000} value={config.chunk_size} onChange={(size) => update({ chunk_size: size, chunk_overlap: Math.min(config.chunk_overlap, size - 1) })}/>
              <Slider label="Chunk Overlap" min={0} max={Math.min(config.chunk_size - 1, 1000)} value={config.chunk_overlap} onChange={(chunk_overlap) => update({ chunk_overlap })}/>
              <Switch label="Respect paragraph and sentence boundaries" checked={config.semantic_boundaries} change={(semantic_boundaries) => update({ semantic_boundaries })}/>
            </div></section>
          <section className="panel"><PanelHeading title="Deduplication &amp; State" icon={Fingerprint}/>
            <div className="form-body">
              <Switch label="Skip unchanged SHA-256 hashes" checked={config.deduplicate} change={(deduplicate) => update({ deduplicate })}/>
              <Switch label="Auto-delete orphaned chunks on S3 removal" checked disabled/>
              <label className="field">DynamoDB Table<input readOnly value={import.meta.env.VITE_PIPELINE_TABLE || 'rag_document_hashes'}/></label>
              <label className="field">Update Policy<select value="replace" onChange={() => undefined}><option value="replace">Replace previous file chunks</option></select></label>
            </div></section>
          <section className="panel"><PanelHeading title="Embeddings &amp; Vector Store" icon={Database}/>
            <div className="form-body">
              <label className="field">Bedrock Model<select value={config.embedding_model_id} onChange={() => undefined}>
                <option value="amazon.titan-embed-text-v2:0">Amazon Titan Text Embeddings v2</option></select></label>
              <label className="field">OpenSearch Collection<input readOnly value={import.meta.env.VITE_PIPELINE_COLLECTION || 'rag-vectors'}/></label>
              <label className="field">Batch Upsert Size<input type="number" required min={1} max={100} value={config.batch_size || ''}
                onChange={(event) => update({ batch_size: Number(event.target.value) })}/></label>
              <button className="button button-primary" type="submit" disabled={saving || !dirty}><Save size={16}/>{saving ? 'Saving…' : 'Save Configuration'}</button>
            </div></section>
        </>}
      </form>
      <div className="config-stack">
        <section className="panel"><PanelHeading title="Live RAG Verification Sandbox" icon={Sparkles}><Badge tone="cyan">Bedrock + OpenSearch</Badge></PanelHeading>
          <div className="chat-body">
            {conversation.length === 0 && <div className="chat-prompt"><Sparkles size={25}/><h3>Query your knowledge base</h3>
              <p>Ask a question and inspect the chunks used to answer it.</p>
              <button className="button" onClick={() => setQuestion('How often does security review access to S3 buckets?')}>Try an access policy question</button></div>}
            {conversation.map(({ question: text, result }, index) => <div className="chat-pair" key={index}>
              <div><UserRound size={17}/><p>{text}</p></div><div><Bot size={17}/><p>{result.answer}</p></div>
            </div>)}
          </div>
          <form className="chat-form" onSubmit={ask}>
            <select aria-label="Filter retrieval by file" value={fileKey} onChange={(event) => setFileKey(event.target.value)}>
              <option value="">All synced documents</option>{files.map((file) => <option key={file}>{file}</option>)}
            </select>
            <div><input aria-label="Question" placeholder="Ask a question about your documents…" maxLength={4000} value={question} onChange={(event) => setQuestion(event.target.value)}/>
              <button className="button button-primary" aria-label="Send question" type="submit" disabled={asking || !question.trim()}><Send size={17}/></button></div>
          </form>
        </section>
        <section className="panel"><PanelHeading title="Retrieved Source Chunks &amp; Citations" icon={ShieldCheck}/>
          {latest ? <div className="form-body">
            <div className="notice"><ShieldCheck size={17}/>{isDemo && latest.chunks.length
              ? 'Demo verification: 38 stale chunks from v1 deleted, 0 stale duplicates returned.'
              : latest.stale_candidates_excluded + ' uncommitted or stale search candidates excluded. Returned chunks passed the committed ID check.'}</div>
            {latest.chunks.map((chunk, index) => <article className="chunk-card" key={chunk.chunk_id}>
              <div className="chunk-title"><strong>[{index + 1}] Chunk #{chunk.chunk_index + 1}</strong>
                <Badge tone="cyan">Similarity score {chunk.score?.toFixed(3) ?? '—'}</Badge></div>
              <small>{chunk.source_file_key} · Upserted {formatDate(chunk.last_updated)}</small><p>{chunk.text}</p>
            </article>)}
          </div> : <div className="empty">Run a query to verify its source citations.</div>}
        </section>
      </div>
    </div>
  </>;
}
