import { Activity, Clock3, Code2, FileWarning, History, RefreshCw, RotateCcw, Terminal, Trash2, TriangleAlert, Zap } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Badge, Empty, ErrorNotice, Kpi, PanelHeading, formatDate, messageOf, statusTone } from '../components/ui';
import { isDemo, pipelineApi, type DlqMessage, type Failure, type Metrics } from '../services/pipelineApi';

function JsonCode({ value }: { value: unknown }) {
  const tokens = (JSON.stringify(value, null, 2) || 'null').split(/("(?:\\.|[^"\\])*"\s*:|"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|\b\d+\b)/g);
  return <pre className="code-box">{tokens.map((token, index) => <span key={index}
    className={index % 2 === 0 ? '' : token.trimEnd().endsWith(':') ? 'json-key' : token.startsWith('"') ? 'json-string' : 'json-value'}>{token}</span>)}</pre>;
}

export default function DlqManager({ revision }: { revision: number }) {
  const [messages, setMessages] = useState<DlqMessage[]>([]);
  const [history, setHistory] = useState<Failure[]>([]);
  const [metrics, setMetrics] = useState<Metrics>();
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const loadMessages = useCallback(async () => {
    setBusy(true);
    try {
      const rows = await pipelineApi.dlq();
      setMessages(rows);
      setSelected(rows[0]?.message_id || '');
      setError('');
    } catch (cause) { setError(messageOf(cause)); }
    finally { setBusy(false); }
  }, []);

  const loadTelemetry = useCallback(async () => {
    try {
      const [values, rows] = await Promise.all([pipelineApi.metrics(), pipelineApi.history()]);
      setMetrics(values); setHistory(rows);
    } catch (cause) { setError(messageOf(cause)); }
  }, []);

  useEffect(() => { if (isDemo) void loadMessages(); }, [loadMessages]);
  useEffect(() => { void loadTelemetry(); }, [revision, loadTelemetry]);

  const row = messages.find((message) => message.message_id === selected);
  async function operate(action: 'replay' | 'purge' | 'skip') {
    if (!row || (action !== 'replay' && !window.confirm('Confirm this action on the selected message?'))) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await (action === 'replay' ? pipelineApi.replay(row) : action === 'purge' ? pipelineApi.purge(row) : pipelineApi.demoSkip(row));
      const remaining = messages.filter((item) => item.message_id !== row.message_id);
      setMessages(remaining); setSelected(remaining[0]?.message_id || ''); setNotice(result.status);
      await loadTelemetry();
    } catch (cause) { setError(messageOf(cause)); }
    finally { setBusy(false); }
  }

  return <>
    <div className="page-title"><div><div className="eyebrow"><TriangleAlert size={14}/> Error recovery</div>
      <h1>Dead Letter Queue &amp; Errors</h1><p>Inspect failed ingestion attempts and replay corrected source events.</p></div>
      <button className="button" disabled={busy} onClick={loadMessages}><RefreshCw size={15}/>Receive DLQ Messages</button></div>
    <ErrorNotice error={error}/>{notice && <div className="notice" role="status">{notice}</div>}
    <div className="kpi-grid">
      <Kpi label="Failed Events (DLQ)" value={isDemo ? messages.length : metrics?.dlq_visible ?? '—'} detail="Approximate visible queue depth" icon={TriangleAlert} tone="rose"/>
      <Kpi label="Retry Success Rate" value={metrics?.retry_success_rate == null ? '—' : (metrics.retry_success_rate * 100).toFixed(1) + '%'} detail={isDemo ? 'Demo telemetry' : 'Recovered among retained failures'} icon={Activity} tone="green"/>
      <Kpi label="Bedrock Throttles" value={metrics?.bedrock_throttles ?? '—'} detail="Retained worker failures" icon={Zap} tone="amber"/>
      <Kpi label="Corrupt Files Detected" value={metrics?.corrupt_files ?? '—'} detail="PDF parsing failures" icon={FileWarning} tone="rose"/>
    </div>
    <section className="panel">
      <PanelHeading title="DLQ Message Inspector" icon={Terminal}>
        {messages.length > 0 && <select aria-label="Select DLQ message" value={selected} onChange={(event) => setSelected(event.target.value)}>
          {messages.map((message) => <option key={message.message_id} value={message.message_id}>{message.file_key || message.message_id}</option>)}
        </select>}
      </PanelHeading>
      {row ? <div className="dlq-grid">
        <div className="dlq-side">
          <dl className="details-list"><dt>Message ID</dt><dd className="mono">{row.message_id}</dd><dt>S3 key</dt><dd>{row.file_key || '—'}</dd>
            <dt>Event type</dt><dd><Badge tone={statusTone(row.event_type)}>{row.event_type}</Badge></dd>
            <dt>Received</dt><dd>{formatDate(row.timestamp)}</dd></dl>
          <div className="notice error"><TriangleAlert size={16}/>{row.error_category}: {row.reason}</div>
          <div className="inspector-actions dlq-actions">
            <button className="button button-primary" disabled={busy} onClick={() => operate('replay')}><RotateCcw size={15}/>Replay Event</button>
            <button className="button button-danger" disabled={busy} onClick={() => operate('purge')}><Trash2 size={15}/>Purge Event</button>
            {isDemo && <button className="button" disabled={busy} onClick={() => operate('skip')}>Force Skip &amp; Cache Hash</button>}
          </div>
          <h3 className="code-title"><Terminal size={15}/> Python stack trace</h3><pre className="code-box">{row.stack_trace || 'No recorded stack trace.'}</pre>
        </div>
        <div className="dlq-side"><h3 className="code-title"><Code2 size={15}/> SQS Metadata &amp; S3 Payload</h3>
          <JsonCode value={{ MessageId: row.message_id, Attributes: row.attributes, Body: row.payload }}/></div>
      </div> : <Empty>{isDemo ? 'No messages remain in the demo DLQ.' : 'Receive messages to obtain a 90-second inspection lease.'}</Empty>}
    </section>
    <section className="panel">
      <PanelHeading title="DLQ &amp; Failed Ingestion Event Log" icon={History}><Clock3 size={17}/></PanelHeading>
      <div className="table-scroll"><table><thead><tr><th>Timestamp</th><th>Event Type</th><th>S3 Object Key</th><th>Error Category</th><th>Retries</th><th>Action / Reason</th><th>Status</th></tr></thead>
        <tbody>{history.map((item, index) => <tr key={item.timestamp + index}><td>{formatDate(item.timestamp)}</td><td>{item.event_type}</td>
          <td><span className="object-key" title={item.file_key}>{item.file_key}</span></td><td><code>{item.error_category}</code></td>
          <td>{item.attempts}/3</td><td>{item.reason}</td><td><Badge tone={statusTone(item.status)} dot>{item.status}</Badge></td></tr>)}</tbody></table></div>
      {!history.length && <Empty>No recorded failures or recoveries.</Empty>}
    </section>
  </>;
}
