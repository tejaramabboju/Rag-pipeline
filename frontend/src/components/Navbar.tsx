import { Activity, Braces, CircleUserRound, FolderTree, GitBranch, Globe2, LayoutDashboard, RefreshCw, TriangleAlert } from 'lucide-react';
import { Badge } from './ui';
import { isDemo } from '../services/pipelineApi';

export type Tab = 'overview' | 'documents' | 'dlq' | 'config';
const tabs = [
  { id: 'overview', title: 'Overview', icon: LayoutDashboard },
  { id: 'documents', title: 'Document & Chunk Explorer', icon: FolderTree },
  { id: 'dlq', title: 'Dead Letter Queue & Errors', icon: TriangleAlert },
  { id: 'config', title: 'Pipeline Config & Sandbox', icon: Braces },
] as const;

export default function Navbar({ tab, navigate, refresh, auto, toggle, connect }: {
  tab: Tab; navigate: (tab: Tab) => void; refresh: () => void; auto: boolean; toggle: () => void; connect: () => void;
}) {
  return <header className="app-header">
    <div className="topbar frame">
      <div className="brand"><span className="brand-icon"><GitBranch size={21}/></span>
        <span className="brand-name">Automated RAG Sync Pipeline</span>
        <Badge tone="green" dot>Live Event-Driven</Badge>
      </div>
      <div className="header-actions">
        <span className="header-region"><Globe2 size={14}/>{import.meta.env.VITE_PIPELINE_ENVIRONMENT || 'Production'} <b>•</b> {import.meta.env.VITE_PIPELINE_REGION || 'us-east-1'}</span>
        <button className="button button-quiet sync-control" onClick={toggle} aria-pressed={auto} title="Toggle dashboard polling"><Activity size={15}/>Sync: {auto ? 'Auto (Active)' : 'Manual'}</button>
        <button className="button button-icon" aria-label="Refresh dashboard" title="Refresh dashboard" onClick={refresh}><RefreshCw size={16}/></button>
        <button className="button button-quiet profile" onClick={connect} title={isDemo ? 'Demo connection details' : 'Set API access token'}><CircleUserRound size={18}/>Developer Console</button>
      </div>
    </div>
    <nav className="tabs frame" aria-label="Dashboard sections">
      {tabs.map(({ id, title, icon: Icon }) => <button key={id} aria-current={tab === id ? 'page' : undefined}
        className={tab === id ? 'active' : ''} onClick={() => navigate(id)}><Icon size={16}/>{title}</button>)}
    </nav>
  </header>;
}
