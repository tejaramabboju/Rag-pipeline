import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Navbar, { type Tab } from './components/Navbar';
import Overview from './pages/Overview';
import DocumentExplorer from './pages/DocumentExplorer';
import DlqManager from './pages/DlqManager';
import ConfigSandbox from './pages/ConfigSandbox';
import { isDemo, setApiToken } from './services/pipelineApi';
import './style.css';

const views = { overview: Overview, documents: DocumentExplorer, dlq: DlqManager, config: ConfigSandbox };
function activeTab(): Tab {
  const hash = window.location.hash.slice(1);
  return Object.hasOwn(views, hash) ? hash as Tab : 'overview';
}

function App() {
  const [tab, setTab] = useState<Tab>(activeTab);
  const [revision, setRevision] = useState(0);
  const [auto, setAuto] = useState(true);
  const [connect, setConnect] = useState(!isDemo);
  const [token, setToken] = useState('');
  const [connected, setConnected] = useState(isDemo);

  useEffect(() => {
    const listener = () => setTab(activeTab());
    window.addEventListener('hashchange', listener);
    return () => window.removeEventListener('hashchange', listener);
  }, []);
  useEffect(() => {
    if (!auto || !connected) return;
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') setRevision((value) => value + 1);
    }, 15000);
    return () => window.clearInterval(interval);
  }, [auto, connected]);

  const View = views[tab];
  return <>
    <Navbar tab={tab} navigate={(next) => { window.location.hash = next; setTab(next); }}
      auto={auto} toggle={() => setAuto(!auto)} refresh={() => setRevision((value) => value + 1)} connect={() => setConnect(true)}/>
    <main className="frame content">
      {connected ? <View revision={revision} auto={auto}/> : <div className="panel empty">Connect to the API to view pipeline telemetry.</div>}
    </main>
    {connect && <div className="modal-backdrop"><section className="panel modal" role="dialog" aria-modal="true" aria-labelledby="connection-title">
      <h2 id="connection-title">{isDemo ? 'Demo workspace' : 'Connect to the pipeline API'}</h2>
      {isDemo ? <><p>Explore all four tabs with simulated files, events, and retrieval results.</p>
        <button className="button button-primary" onClick={() => setConnect(false)}>Continue</button></> :
        <form onSubmit={(event) => { event.preventDefault(); setApiToken(token.trim()); setToken(''); setConnect(false); setConnected(true); setRevision((value) => value + 1); }}>
          <label className="field">Dashboard API token<input autoFocus autoComplete="off" type="password" required minLength={32} value={token}
            onChange={(event) => setToken(event.target.value)}/></label>
          <div className="modal-actions"><button type="button" className="button" onClick={() => setConnect(false)}>Cancel</button>
            <button className="button button-primary" type="submit">Connect</button></div>
        </form>}
    </section></div>}
  </>;
}

createRoot(document.getElementById('root')!).render(<App/>);
