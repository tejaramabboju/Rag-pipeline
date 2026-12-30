export type PipelineStage = 'queued' | 'received' | 'download' | 'hash_check' | 'parsing' |
  'embedding' | 'indexing' | 'deleting' | 'completed' | 'skipped' | 'deleted' | 'failed';

export interface PipelineProgress {
  event_id: string;
  file_key: string;
  timestamp: string;
  stage: PipelineStage;
  stages: PipelineStage[];
  attempt: number;
}

export interface StorageEvent {
  timestamp: string;
  event_type: string;
  file_key: string;
  sha256_hash: string | null;
  chunks_generated: number;
  action_taken: string;
  status: string;
}
export interface Metrics {
  documents: number;
  vectors: number;
  deduplicated_skips: number;
  avg_latency_ms: number;
  in_flight: number;
  delayed: number;
  dlq_visible: number;
  recovered: number;
  retry_success_rate: number | null;
  bedrock_throttles: number;
  corrupt_files: number;
  last_sync: string | null;
}
export interface SourceDocument {
  file_key: string;
  status: 'Synced' | 'Skipped' | 'Deleted' | 'Pending';
  chunk_count: number;
  last_updated: string | null;
  size: number;
}
export interface Chunk {
  chunk_id: string;
  chunk_index: number;
  text: string;
  token_count: number;
  opensearch_doc_id: string;
  source_file_key: string;
  content_hash: string;
  last_updated: string;
  score: number | null;
}
export interface PipelineConfig {
  chunk_size: number;
  chunk_overlap: number;
  semantic_boundaries: boolean;
  deduplicate: boolean;
  embedding_model_id: 'amazon.titan-embed-text-v2:0';
  batch_size: number;
}
export interface Inspector {
  current_hash: string | null;
  previous_hash: string | null;
  chunking: Partial<PipelineConfig>;
  chunks: Chunk[];
  latest_event: StorageEvent | null;
}
export interface Failure {
  timestamp: string;
  file_key: string;
  event_type: string;
  error_category: string;
  reason: string;
  attempts: number;
  status: string;
}
export interface DlqMessage {
  message_id: string;
  file_key: string;
  event_type: string;
  error_category: string;
  reason: string;
  retries: number;
  timestamp: string;
  stack_trace: string;
  payload: unknown;
  attributes: Record<string, string>;
  receipt_token: string;
  status: string;
}
export interface QueryResult { answer: string; chunks: Chunk[]; stale_candidates_excluded: number }
type Tree = { documents: SourceDocument[]; storage_bytes: number };
type Action = { status: string; message_id?: string };
type UploadResult = { file_key: string; version_id: string | null };

const baseUrl: string = (import.meta.env.VITE_PIPELINE_API_URL || '').replace(/\/$/, '');
export const isDemo = !baseUrl;
let token = '';
export function setApiToken(value: string) { token = value; }

async function request(path: string, options: RequestInit = {}): Promise<Response> {
  const headers = new Headers(options.headers);
  if (token) headers.set('Authorization', 'Bearer ' + token);
  const response = await fetch(baseUrl + path, { ...options, headers });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(typeof error.detail === 'string' ? error.detail : 'Request failed (' + response.status + ')');
  }
  return response;
}
async function json<T>(path: string, options?: RequestInit): Promise<T> {
  return (await request(path, options)).json() as Promise<T>;
}
const body = (method: string, value: unknown): RequestInit => ({
  method, body: JSON.stringify(value), headers: { 'Content-Type': 'application/json' },
});
const objectPath = (key: string) => '/documents/' + key.split('/').map(encodeURIComponent).join('/');
const stamp = (minutes = 0) => new Date(Date.now() - minutes * 60000).toISOString();
const digest = (word: string) => word.repeat(Math.ceil(64 / word.length)).slice(0, 64);
const exampleKey = 'documents/Q4_Security_Policy_v2.pdf';
const securityText = [
  'All production workloads must use role-based access. Assign permissions to application roles and review access grants every quarter. Credentials must be rotated immediately after a suspected exposure.',
  'The security team reviews access to critical S3 buckets every 90 days. Public access is blocked for all production buckets. Turn on encryption at rest and record changes in the audit trail.',
  'Retain security audit logs for 365 days. Critical incidents must be escalated to the on-call security engineer within 30 minutes of detection.',
  'Teams must test documented disaster recovery procedures twice per year. Store incident reports and remediation evidence in the controlled security archive.',
];
let docs: SourceDocument[] = [
  { file_key: exampleKey, status: 'Synced', chunk_count: 42, size: 462115, last_updated: stamp(2) },
  { file_key: 'documents/Employee_Handbook.md', status: 'Skipped', chunk_count: 28, size: 39216, last_updated: stamp(5) },
  { file_key: 'documents/Cloud_Access_Policy.txt', status: 'Synced', chunk_count: 16, size: 16266, last_updated: stamp(8) },
  { file_key: 'manuals/Operations_Runbook.pdf', status: 'Synced', chunk_count: 64, size: 774119, last_updated: stamp(12) },
  { file_key: 'manuals/Incident_Response.md', status: 'Synced', chunk_count: 18, size: 19531, last_updated: stamp(17) },
  { file_key: 'archive/Security_Policy_v1.pdf', status: 'Deleted', chunk_count: 0, size: 0, last_updated: stamp(20) },
];
function makeEvent(key: string, status: string, count: number, timestamp = stamp(), old = 0): StorageEvent {
  return {
    timestamp, file_key: key, status, event_type: status === 'Deleted' ? 'ObjectRemoved' : 'ObjectCreated',
    sha256_hash: status === 'Deleted' ? null : digest(status === 'Skipped' ? '904b86f7' : 'd8a421c6'),
    chunks_generated: status === 'Completed' ? count : 0,
    action_taken: status === 'Skipped' ? 'Skipped - Hash Match (Deduplicated)' :
      status === 'Deleted' ? 'Removed ' + old + ' vector chunks' :
      old ? 'Deleted ' + old + ' old chunks → Upserted ' + count + ' new' : 'Upserted ' + count + ' new chunks',
  };
}
let events = [
  makeEvent(exampleKey, 'Completed', 42, stamp(2), 38),
  makeEvent(docs[1].file_key, 'Skipped', 0, stamp(5)),
  makeEvent(docs[3].file_key, 'Completed', 64, stamp(12)),
  makeEvent(docs[5].file_key, 'Deleted', 0, stamp(20), 38),
  makeEvent(docs[4].file_key, 'Completed', 18, stamp(24)),
];
let config: PipelineConfig = {
  chunk_size: 1000, chunk_overlap: 200, semantic_boundaries: true, deduplicate: true,
  embedding_model_id: 'amazon.titan-embed-text-v2:0', batch_size: 25,
};
const message = (id: string, file: string, category: string, reason: string): DlqMessage => ({
  message_id: id, file_key: file, event_type: 'ObjectCreated', error_category: category, reason,
  retries: 3, timestamp: stamp(32), status: 'In DLQ', receipt_token: id,
  stack_trace: 'Traceback (most recent call last):\n  File "lambda_handler.py", in process\n    text = extract_text(path)\n  File "processor.py", in extract_text\n    raise ' + category + '\n' + category + ': ' + reason,
  attributes: { ApproximateReceiveCount: '3', SenderId: 's3.amazonaws.com' },
  payload: { Records: [{ eventSource: 'aws:s3', eventName: 'ObjectCreated:Put',
    s3: { bucket: { name: 'rag-source-prod' }, object: { key: file, sequencer: '0068A9C2F10D' } } }] },
});
let dlq = [
  message('c3a8b120-5f7b-4c50-828d-27d8aa9c3227', 'documents/Legacy_Compliance.pdf', 'PDFParsingError', 'Unable to extract text from the PDF.'),
  message('a4e211df-2d59-4e17-a89e-d619f2be3cc6', 'archive/Scanned_2018.pdf', 'PDFParsingError', 'No extractable text.'),
  message('f56035e0-bc9e-42dc-97d1-6bf195752acb', 'manuals/Service_Guide.md', 'ThrottlingException', 'Bedrock rate limit exceeded.'),
];
let history: Failure[] = [];
let simulations = 0;
let demoProgress: PipelineProgress | null = null;
const uploaded = new Map<string, File>();

function demoSync(key: string, status: string, size = 16384) {
  const old = docs.find((doc) => doc.file_key === key);
  const count = status === 'Deleted' ? 0 : old?.chunk_count || 12;
  const event = makeEvent(key, status, count, stamp(), old?.chunk_count);
  events = [event, ...events].slice(0, 50);
  docs = [{ file_key: key, chunk_count: count, size: status === 'Deleted' ? 0 : old?.size || size,
    last_updated: event.timestamp, status: status === 'Completed' ? 'Synced' : status as SourceDocument['status'] },
    ...docs.filter((doc) => doc.file_key !== key)];
  return event;
}
function demoChunks(key: string): Inspector {
  const doc = docs.find((row) => row.file_key === key);
  const event = events.find((row) => row.file_key === key) || null;
  const current = doc && doc.status !== 'Deleted' ? event?.sha256_hash || digest('be618a44') : null;
  const chunks = Array.from({ length: doc?.chunk_count || 0 }, (_, index): Chunk => {
    const id = digest(index.toString(16) + '8473bac');
    const text = key === exampleKey ? securityText[index % securityText.length] :
      'Reference section ' + (index + 1) + ' from ' + key.split('/').at(-1) + '. Review approval, implementation, and audit details in the source document.';
    return { chunk_id: id, chunk_index: index, text, token_count: Math.ceil(text.length / 4),
      opensearch_doc_id: id, source_file_key: key, content_hash: current || '',
      last_updated: doc?.last_updated || stamp(), score: null };
  });
  return { current_hash: current, previous_hash: key === exampleKey ? digest('9f27d840') : null,
    chunking: config, latest_event: event, chunks };
}
function demoDlqAction(id: string, action: 'replay' | 'purge' | 'skip'): Action {
  const selected = dlq.find((row) => row.message_id === id);
  if (!selected) throw new Error('Message is no longer in the demo queue');
  dlq = dlq.filter((row) => row.message_id !== id);
  const status = action === 'replay' ? 'Recovered' : action === 'skip' ? 'Skipped' : 'Purged';
  if (action === 'replay') demoSync(selected.file_key, 'Completed');
  if (action === 'skip') demoSync(selected.file_key, 'Skipped');
  history = [{ ...selected, status, attempts: selected.retries }, ...history];
  return { status };
}
export const pipelineApi = {
  async metrics(): Promise<Metrics> {
    if (!isDemo) return json('/overview/metrics');
    return { documents: 2481 + docs.filter((row) => row.status !== 'Deleted').length - 5,
      vectors: 184392 + docs.reduce((sum, row) => sum + row.chunk_count, 0) - 168,
      deduplicated_skips: 714 + events.filter((row) => row.status === 'Skipped').length - 1,
      avg_latency_ms: 1400, in_flight: 0, delayed: 0, dlq_visible: dlq.length,
      recovered: history.filter((row) => row.status === 'Recovered').length, retry_success_rate: 0.984,
      bedrock_throttles: dlq.filter((row) => row.error_category === 'ThrottlingException').length,
      corrupt_files: dlq.filter((row) => row.error_category === 'PDFParsingError').length, last_sync: events[0]?.timestamp || null };
  },
  async events(): Promise<StorageEvent[]> { return isDemo ? [...events] : json('/overview/events'); },
  async progress(fileKey?: string): Promise<PipelineProgress | null> {
    if (isDemo) return !fileKey || demoProgress?.file_key === fileKey ? demoProgress : null;
    return json('/overview/progress' + (fileKey ? '?file_key=' + encodeURIComponent(fileKey) : ''));
  },
  async simulate(): Promise<string> {
    if (!isDemo) {
      const result = await pipelineApi.upload(new File(['# Sandbox event probe\n\nVerifies the automated RAG ingestion trigger.'], 'event-probe.md'));
      return result.file_key;
    }
    const file_key = 'documents/sandbox/Runbook_Probe.md';
    const event_id = crypto.randomUUID();
    const mode = simulations++ % 3;
    const status = ['Completed', 'Skipped', 'Deleted'][mode];
    const path: PipelineStage[] = mode === 0
      ? ['queued', 'received', 'download', 'hash_check', 'parsing', 'embedding', 'indexing', 'completed']
      : mode === 1 ? ['queued', 'received', 'download', 'hash_check', 'skipped']
        : ['queued', 'received', 'download', 'deleting', 'deleted'];
    const stages: PipelineStage[] = [];
    for (const stage of path) {
      stages.push(stage);
      demoProgress = { event_id, file_key, stage, stages: [...stages], attempt: 1, timestamp: stamp() };
      if (stage !== path.at(-1)) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, stage === 'embedding' ? 950 : 530));
      }
    }
    demoSync(file_key, status);
    return file_key;
  },
  async upload(file: File): Promise<UploadResult> {
    if (isDemo) {
      const key = 'documents/sandbox/' + crypto.randomUUID().slice(0, 8) + '/' + file.name;
      uploaded.set(key, file); demoSync(key, 'Completed', file.size);
      return { file_key: key, version_id: 'demo-version' };
    }
    const data = new FormData();
    data.set('file', file);
    return json('/overview/simulate-upload', { method: 'POST', body: data });
  },
  async tree(): Promise<Tree> {
    return isDemo ? { documents: [...docs], storage_bytes: docs.reduce((sum, row) => sum + row.size, 0) } : json('/documents/tree');
  },
  async chunks(key: string): Promise<Inspector> { return isDemo ? demoChunks(key) : json(objectPath(key) + '/chunks'); },
  async resync(key: string): Promise<Action> {
    if (isDemo) { demoSync(key, 'Completed'); return { status: 'File re-synced' }; }
    return json(objectPath(key) + '/resync', { method: 'POST' });
  },
  async remove(key: string): Promise<Action> {
    if (isDemo) { demoSync(key, 'Deleted'); return { status: 'File and vectors deleted' }; }
    return json(objectPath(key), { method: 'DELETE' });
  },
  async download(key: string) {
    const file = uploaded.get(key);
    const blob = isDemo ? file || new Blob([demoChunks(key).chunks.map((chunk) => chunk.text).join('\n\n')]) :
      await (await request(objectPath(key) + '/download')).blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = isDemo && !file ? (key.split('/').at(-1) || 'document') + '.txt' : key.split('/').at(-1) || 'document';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
  async dlq(): Promise<DlqMessage[]> { return isDemo ? [...dlq] : json('/dlq/messages'); },
  async history(): Promise<Failure[]> {
    return isDemo ? [...dlq.map((row) => ({ ...row, attempts: row.retries })), ...history] : json('/dlq/history');
  },
  async replay(row: DlqMessage): Promise<Action> {
    return isDemo ? demoDlqAction(row.message_id, 'replay') :
      json('/dlq/messages/' + encodeURIComponent(row.message_id) + '/replay', body('POST', { receipt_token: row.receipt_token }));
  },
  async purge(row: DlqMessage): Promise<Action> {
    return isDemo ? demoDlqAction(row.message_id, 'purge') :
      json('/dlq/messages/' + encodeURIComponent(row.message_id), body('DELETE', { receipt_token: row.receipt_token }));
  },
  async demoSkip(row: DlqMessage): Promise<Action> {
    if (!isDemo) throw new Error('Force skip is available in the demo');
    return demoDlqAction(row.message_id, 'skip');
  },
  async config(): Promise<PipelineConfig> { return isDemo ? { ...config } : json('/sandbox/config'); },
  async saveConfig(value: PipelineConfig): Promise<PipelineConfig> {
    if (!isDemo) return json('/sandbox/config', body('PUT', value));
    config = { ...value };
    return config;
  },
  async query(question: string, key?: string): Promise<QueryResult> {
    if (!isDemo) return json('/sandbox/query', body('POST', { query: question, filter_file_key: key || null }));
    const queryTerms = question.toLowerCase().match(/[a-z]{4,}/g) || [];
    const candidates = demoChunks(key || exampleKey).chunks.slice(0, 4);
    const matches = candidates.map((chunk) => ({ chunk, matches: queryTerms.filter((term) => chunk.text.toLowerCase().includes(term)).length }))
      .filter((item) => item.matches > 0).sort((a, b) => b.matches - a.matches).slice(0, 2);
    const chunks = matches.map((item, index) => ({ ...item.chunk, score: index === 0 ? 0.942 : 0.896 }));
    return { answer: chunks.length ? chunks.map((chunk, index) => chunk.text.split('. ')[0].replace(/\.$/, '') + ' [' + (index + 1) + '].').join(' ') :
      'The demo knowledge base has no matching excerpts for this question.', chunks, stale_candidates_excluded: 0 };
  },
};
