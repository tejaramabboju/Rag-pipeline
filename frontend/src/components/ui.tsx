import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

export const formatNumber = (n: number) => new Intl.NumberFormat('en-US').format(n);
export const formatTime = (value: string | null) => value ? new Date(value).toLocaleTimeString('en-GB', { hour12: false }) : '—';
export const formatDate = (value: string | null) => value ? new Date(value).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';

export function Badge({ children, tone = 'neutral', dot = false }: { children: ReactNode; tone?: string; dot?: boolean }) {
  return <span className={'badge badge-' + tone}>{dot && <i />}{children}</span>;
}

export function statusTone(status: string) {
  if (['Skipped', 'Pending', 'Requeued'].includes(status)) return 'amber';
  if (['Deleted', 'In DLQ', 'Failed attempt', 'Purged', 'ObjectRemoved'].includes(status)) return 'rose';
  return 'green';
}

export function Kpi({ label, value, detail, icon: Icon, tone = 'cyan', chart = false }: {
  label: string; value: ReactNode; detail: ReactNode; icon: LucideIcon; tone?: string; chart?: boolean;
}) {
  return <div className="kpi panel">
    <div className="kpi-top"><span>{label}</span><span className={'metric-icon ' + tone}><Icon size={16}/></span></div>
    <strong>{value}</strong>
    <div className="kpi-bottom"><span>{detail}</span>{chart && <div className="spark" aria-hidden="true">
      {[8, 13, 11, 17, 14, 21, 18, 25, 21, 28].map((height, index) => <i key={index} style={{ height }}/>)}
    </div>}</div>
  </div>;
}

export function PanelHeading({ title, detail, icon: Icon, children }: {
  title: string; detail?: string; icon?: LucideIcon; children?: ReactNode;
}) {
  return <div className="panel-heading"><div className="heading-label">
    {Icon && <span className="section-icon"><Icon size={17}/></span>}
    <div><h2>{title}</h2>{detail && <p>{detail}</p>}</div>
  </div>{children && <div className="heading-actions">{children}</div>}</div>;
}

export function ErrorNotice({ error }: { error: string }) {
  return error ? <div role="alert" className="notice error">{error}</div> : null;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export const messageOf = (error: unknown) => error instanceof Error ? error.message : 'The request failed';
