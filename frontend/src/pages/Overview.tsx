import { Activity, Clock3, Database, Files, GitBranch, History, ScanLine, Zap } from 'lucide-react';
import { useEffect, useState } from 'react';
import PipelineFlowCanvas from '../components/PipelineFlowCanvas';
import { Badge, Empty, ErrorNotice, Kpi, PanelHeading, formatNumber, formatTime, messageOf, statusTone } from '../components/ui';
import { isDemo, pipelineApi, type Metrics, type PipelineProgress, type StorageEvent } from '../services/pipelineApi';

export default function Overview({ revision, auto = true }: { revision: number; auto?: boolean }) {
  const [metrics, setMetrics] = useState<Metrics>();
  const [events, setEvents] = useState<StorageEvent[]>([]);
  const [progress, setProgress] = useState<PipelineProgress | null>(null);
  const [trackedFile, setTrackedFile] = useState<string>();
  const [progressError, setProgressError] = useState('');
  const [probeStarted, setProbeStarted] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [request, setRequest] = useState(0);

  useEffect(() => {
    let current = true;
    Promise.all([pipelineApi.metrics(), pipelineApi.events()]).then(([values, rows]) => {
      if (current) { setMetrics(values); setEvents(rows); setError(''); }
    }).catch((cause) => { if (current) setError(messageOf(cause)); });
    return () => { current = false; };
  }, [revision, request]);

  useEffect(() => {
    let current = true;
    let timeout: number;
    async function poll() {
      try {
        const next = await pipelineApi.progress(trackedFile);
        if (!current) return;
        setProgress(next);
        setProgressError('');
      } catch (cause) {
        if (current) setProgressError(messageOf(cause));
      } finally {
        if (current && (auto || (isDemo && busy))) timeout = window.setTimeout(poll, isDemo ? 200 : 1800);
      }
    }
    void poll();
    return () => { current = false; window.clearTimeout(timeout); };
  }, [trackedFile, revision, auto, busy]);

  const terminalEvent = progress && ['completed', 'skipped', 'deleted', 'failed'].includes(progress.stage)
    ? progress.event_id + progress.stage : '';
  useEffect(() => {
    if (terminalEvent) setRequest((value) => value + 1);
  }, [terminalEvent]);

  async function simulate() {
    setBusy(true); setError(''); setNotice('');
    try {
      const key = await pipelineApi.simulate();
      if (!isDemo) {
        setTrackedFile(key);
        setProbeStarted(Date.now());
      }
      setNotice(isDemo ? 'Demo storage event processed' : '');
      setRequest((value) => value + 1);
    } catch (cause) { setError(messageOf(cause)); }
    finally { setBusy(false); }
  }

  return <>
    <div className="page-title"><div><div className="eyebrow"><Activity size={14}/> Pipeline monitoring</div>
      <h1>Pipeline Overview</h1><p>Monitor document sync, vector updates, and storage events in one place.</p></div>
      <div className="last-sync"><span className="live-dot"/>Last sync <b>{formatTime(metrics?.last_sync || null)}</b></div></div>
    <ErrorNotice error={error}/>
    <div className="kpi-grid">
      <Kpi label="Total Documents" value={metrics ? formatNumber(metrics.documents) : '—'} detail={isDemo ? <span className="positive">↑ 34 today</span> : 'Committed documents'} icon={Files} tone="green" chart={isDemo}/>
      <Kpi label="Active Vector Chunks" value={metrics ? formatNumber(metrics.vectors) : '—'} detail="OpenSearch Serverless" icon={Database}/>
      <Kpi label="Last Sync Latency" value={metrics ? (metrics.avg_latency_ms / 1000).toFixed(1) + 's' : '—'} detail="Avg. processing time" icon={Clock3} tone="purple"/>
      <Kpi label="Deduplicated Skips" value={metrics ? formatNumber(metrics.deduplicated_skips) : '—'} detail={isDemo ? '28.7% skipped · SHA-256 match' : 'Saved via SHA-256 hash match'} icon={ScanLine} tone="amber"/>
    </div>
    <section className="panel flow-panel">
      <PanelHeading title="Live Ingestion Flow" detail="S3 → SQS → Lambda → State, Embeddings & Vector DB" icon={GitBranch}>
        <button className="button button-primary" onClick={simulate} disabled={busy}><Zap size={16}/>{busy ? 'Submitting…' : 'Simulate Live S3 Event'}</button>
      </PanelHeading>
      <PipelineFlowCanvas progress={trackedFile && progress?.file_key !== trackedFile ? null : progress}
        waiting={trackedFile && !progress && Date.now() - probeStarted < 300000 ? trackedFile : undefined} inFlight={metrics?.in_flight || 0} delayed={metrics?.delayed || 0} records={metrics?.documents || 0} vectors={metrics?.vectors || 0}/>
      {trackedFile && <div className="panel-foot flex justify-between gap-3">
        <span>{!progress && Date.now() - probeStarted >= 300000 ? 'No worker stage received for ' : 'Tracking '}{trackedFile}</span>
        <button className="link-button" onClick={() => { setTrackedFile(undefined); setProgress(null); }}>Show latest file</button>
      </div>}
      <ErrorNotice error={progressError}/>

      {notice && <div className="panel-foot positive" role="status">{notice}</div>}
    </section>
    <section className="panel">
      <PanelHeading title="Recent Storage Events" detail="Ingestion history and vector sync outcomes" icon={History}>
        <Badge tone={isDemo ? 'cyan' : 'green'} dot>{isDemo ? 'Demo events' : 'Cloud events'}</Badge>
      </PanelHeading>
      <div className="table-scroll"><table>
        <thead><tr><th>Timestamp</th><th>Event Type</th><th>S3 Object Key</th><th>SHA-256 Hash</th><th>Chunks</th><th>Action Taken</th><th>Status</th></tr></thead>
        <tbody>{events.slice(0, showAll ? 50 : 7).map((row, index) => <tr key={row.timestamp + row.file_key + index}>
          <td className="mono">{formatTime(row.timestamp)}</td><td><Badge tone={statusTone(row.event_type)}>{row.event_type}</Badge></td>
          <td><span className="object-key" title={row.file_key}>{row.file_key}</span></td>
          <td>{row.sha256_hash ? <span className="hash" title={row.sha256_hash}>{row.sha256_hash.slice(0, 10)}…</span> : '—'}</td>
          <td className="mono">{row.chunks_generated || '—'}</td><td>{row.action_taken}</td>
          <td><Badge tone={statusTone(row.status)} dot>{row.status}</Badge></td>
        </tr>)}</tbody>
      </table></div>
      {!events.length && <Empty>No events have been recorded.</Empty>}
      <div className="panel-foot table-footer"><span>{Math.min(events.length, showAll ? 50 : 7)} of {events.length} recent events</span>
        {events.length > 7 && <button className="link-button" onClick={() => setShowAll(!showAll)}>{showAll ? 'Show fewer' : 'View all events'}</button>}</div>
    </section>
  </>;
}
