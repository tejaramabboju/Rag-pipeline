import { Background, Controls, Handle, MarkerType, Position, ReactFlow, type Edge, type Node, type NodeProps } from '@xyflow/react';
import { Box, Cpu, Database, Layers3, ListOrdered, Sparkles, type LucideIcon } from 'lucide-react';
import '@xyflow/react/dist/style.css';
import type { PipelineProgress, PipelineStage } from '../services/pipelineApi';

const stageLabels: Record<PipelineStage, string> = {
  queued: 'Waiting for Lambda', received: 'Lambda received SQS event', download: 'Reading the S3 object',
  hash_check: 'Checking content hash', parsing: 'Parsing and chunking', embedding: 'Embedding chunks',
  indexing: 'Updating vectors', deleting: 'Removing vectors', completed: 'Sync completed',
  skipped: 'Skipped: content unchanged', deleted: 'Vectors removed', failed: 'Ingestion failed',
};
const stageVisual: Partial<Record<PipelineStage, { node: string; edge?: string }>> = {
  queued: { node: 'sqs', edge: 's3sqs' }, received: { node: 'lambda', edge: 'sqslambda' },
  download: { node: 's3' }, hash_check: { node: 'state', edge: 'lambdastate' },
  parsing: { node: 'lambda' }, embedding: { node: 'bedrock', edge: 'lambdabedrock' },
  indexing: { node: 'vector', edge: 'bedrockvector' }, deleting: { node: 'vector', edge: 'lambdavector' },
  completed: { node: 'vector' }, skipped: { node: 'state' }, deleted: { node: 'vector' },
};

type ServiceNode = Node<{ name: string; detail: string; status: string; icon: LucideIcon; color: string; first?: boolean; last?: boolean; activity?: string }, 'service'>;
function Service({ data }: NodeProps<ServiceNode>) {
  const Icon = data.icon;
  return <div className={'flow-node ' + data.color + (data.activity ? ' stage-' + data.activity : '')}>
    {!data.first && <Handle type="target" position={Position.Left}/>}
    <div className="service-head"><span className="service-icon"><Icon size={17}/></span><strong>{data.name}</strong></div>
    <div className="service-detail">{data.detail}</div><div className="service-state"><i/>{data.status}</div>
    {!data.last && <Handle type="source" position={Position.Right}/>}
  </div>;
}
const nodeTypes = { service: Service };

export default function PipelineFlowCanvas({ progress, waiting, inFlight, delayed, records, vectors }: {
  progress: PipelineProgress | null; waiting?: string; inFlight: number; delayed: number; records: number; vectors: number;
}) {
  const stage = progress?.stage;
  const terminal = stage !== undefined && ['completed', 'skipped', 'deleted', 'failed'].includes(stage);
  const stale = !!progress && !terminal && Date.now() - Date.parse(progress.timestamp) > 300000;
  const visual = stage === 'failed' ? stageVisual[progress?.stages.at(-2) ?? 'received'] : stage ? stageVisual[stage] : undefined;
  const active = !!stage && !terminal && !stale;
  const previousEdges = new Set(progress?.stages.flatMap((step) => {
    const edge = step === 'indexing' && !progress.stages.includes('embedding')
      ? 'lambdavector' : stageVisual[step]?.edge;
    return step === 'received' ? ['s3sqs', 'sqslambda'] : edge ? [edge] : [];
  }));
  const activeEdge = stage === 'indexing' && !progress?.stages.includes('embedding') ? 'lambdavector' : visual?.edge;
  const color = stage === 'failed' ? '#fb7185' : stage === 'skipped' ? '#fbbf24' : stale ? '#93a4bf' : '#22d3ee';
  const compact = (n: number) => Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
  const nodes: ServiceNode[] = [
    { id: 's3', type: 'service', position: { x: 0, y: 83 }, data: { name: 'Amazon S3', detail: 'Raw document storage', status: 'Listening for events', icon: Box, color: 'green', first: true } },
    { id: 'sqs', type: 'service', position: { x: 220, y: 83 }, data: { name: 'Amazon SQS', detail: 'Ingestion buffer queue', status: inFlight + ' in flight · ' + delayed + ' delayed', icon: ListOrdered, color: 'pink' } },
    { id: 'lambda', type: 'service', position: { x: 440, y: 83 }, data: { name: 'AWS Lambda', detail: 'Python 3.11 ingestion', status: 'Ready to process', icon: Cpu, color: 'amber' } },
    { id: 'state', type: 'service', position: { x: 660, y: 7 }, data: { name: 'Amazon DynamoDB', detail: 'SHA-256 hash compare', status: compact(records) + ' active records', icon: Database, color: 'blue' } },
    { id: 'bedrock', type: 'service', position: { x: 660, y: 158 }, data: { name: 'Amazon Bedrock', detail: 'Titan Text Embeddings v2', status: '1,024 dimensions', icon: Sparkles, color: 'purple' } },
    { id: 'vector', type: 'service', position: { x: 880, y: 83 }, data: { name: 'OpenSearch', detail: 'Incremental upsert / delete', status: compact(vectors) + ' vectors', icon: Layers3, color: 'cyan', last: true } },
  ];
  for (const node of nodes) {
    if (node.id === visual?.node && stage) {
      node.data.status = stale ? 'Awaiting worker update' : stageLabels[stage];
      node.data.activity = stage === 'failed' ? 'failed' : stage === 'skipped' ? 'skipped' : active ? 'active' : 'observed';
    }
  }
  const links = [['s3', 'sqs'], ['sqs', 'lambda'], ['lambda', 'state'], ['lambda', 'bedrock'], ['lambda', 'vector'], ['bedrock', 'vector']];
  const edges: Edge[] = links.map(([source, target]) => {
    const id = source + target;
    const running = active && id === activeEdge;
    const observed = previousEdges.has(id);
    const stroke = running ? color : observed ? '#3b9bab' : '#41546a';
    return { id, source, target, animated: running, markerEnd: { type: MarkerType.ArrowClosed, color: stroke },
      style: { stroke, strokeWidth: running ? 3 : observed ? 2 : 1.5,
        filter: running ? 'drop-shadow(0 0 5px #22d3ee)' : undefined } };
  });
  return <>
    <div className="flow-canvas" aria-label="Interactive AWS ingestion flow">
    <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView fitViewOptions={{ padding: 0.1 }} minZoom={0.25}
      maxZoom={1.55} nodesDraggable={false} nodesConnectable={false} colorMode="dark" proOptions={{ hideAttribution: true }}>
      <Background gap={19} size={1.2} color="#26364b"/>
      <Controls showInteractive={false} position="bottom-right"/>
    </ReactFlow>
      <div className="flow-legend"><i/> Reported route <span/> Available route</div>
    </div>
    <div className="panel-foot flow-progress" aria-live="polite">
      {stage && progress ? <>
        <strong style={{ color }}>{stale ? 'Awaiting worker update' : stageLabels[stage]}</strong>
        <span className="mono" title={progress.file_key}>{progress.file_key}</span>
        <span>Attempt {progress.attempt}</span>
      </> : <span>{waiting ? 'Waiting for Lambda to receive the uploaded event' : 'Waiting for the first worker stage'}</span>}
    </div>
  </>;
}
