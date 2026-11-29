import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import './style.css';
import './shared/shared.css';
import { tabs } from './tabs/registry';

const views = Object.fromEntries(tabs.map(tab => [tab.id, lazy(tab.load)]));

function currentRoute() {
  const id = window.location.hash.replace(/^#\/?/, '');
  return tabs.some(tab => tab.id === id) ? id : tabs[0].id;
}

// A tab that throws shows its own error and leaves the other tabs usable.
class TabBoundary extends Component<{ name: string; children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() {
    return this.state.error
      ? <div className="tab-error" role="alert">{this.props.name} failed to render: {this.state.error.message}</div>
      : this.props.children;
  }
}

export default function Shell() {
  const [route, setRoute] = useState(currentRoute);
  // Tabs mount on first visit and then stay mounted, so a run survives switching away.
  const [visited, setVisited] = useState(() => new Set([currentRoute()]));
  useEffect(() => {
    const follow = () => {
      const next = currentRoute();
      setRoute(next);
      setVisited(previous => previous.has(next) ? previous : new Set(previous).add(next));
    };
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, []);
  return <div className="shell">
    <nav className="shell-tabs" aria-label="Demos">{tabs.map(tab =>
      <a key={tab.id} href={`#/${tab.id}`} className={route === tab.id ? 'active' : ''} aria-current={route === tab.id ? 'page' : undefined}>{tab.label}</a>)}</nav>
    {tabs.filter(tab => visited.has(tab.id)).map(tab => {
      const View = views[tab.id];
      return <div key={tab.id} className="shell-view" hidden={route !== tab.id}>
        <TabBoundary name={tab.label}><Suspense fallback={<div className="tab-loading">Loading {tab.label}…</div>}><View active={route === tab.id}/></Suspense></TabBoundary>
      </div>;
    })}
  </div>;
}
