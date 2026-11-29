// Small building blocks so every tab shares the workstation's look.
import type { ReactNode } from 'react';

export function TabHeader({ eyebrow, title, subtitle, children }: { eyebrow: string; title: string; subtitle?: ReactNode; children?: ReactNode }) {
  return <header className="tab-header"><div><span className="eyebrow">{eyebrow}</span><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>{children && <div className="tab-header-aside">{children}</div>}</header>;
}

export function Card({ title, aside, className = '', children }: { title?: ReactNode; aside?: ReactNode; className?: string; children: ReactNode }) {
  return <section className={`card ${className}`}>{(title || aside) && <div className="card-title"><span>{title}</span>{aside && <span>{aside}</span>}</div>}{children}</section>;
}

export function Stat({ label, value, tone }: { label: string; value: ReactNode; tone?: 'good' | 'warn' | 'bad' }) {
  return <div className={`stat ${tone ?? ''}`}><b>{value}</b><small>{label}</small></div>;
}

// Says where the bits on screen came from. Use it wherever results are shown.
export function ModeBadge({ mode }: { mode: 'simulated' | 'physical' | 'reference' }) {
  return <span className={`pill ${mode}`}>{mode === 'simulated' ? 'SIMULATED ACOUSTICS' : mode === 'physical' ? 'PHYSICAL AUDIO' : 'DIGITAL REFERENCE'}</span>;
}

export function Range({ label, value, min = 0, max = 360, step = 1, unit = '', disabled, onChange }: { label: string; value: number; min?: number; max?: number; step?: number; unit?: string; disabled?: boolean; onChange: (value: number) => void }) {
  return <label className="range-label"><span>{label}<b>{Number.isInteger(value) ? value : value.toFixed(2)}{unit}</b></span><input type="range" min={min} max={max} step={step} value={value} disabled={disabled} onChange={event => onChange(+event.target.value)}/></label>;
}
