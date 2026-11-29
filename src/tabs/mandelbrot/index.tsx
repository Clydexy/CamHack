import { useEffect, useState } from 'react';
import { idealConfig } from '../../engine/acoustic';
import type { TabProps } from '../registry';
import { Card, ModeBadge, Range, Stat, TabHeader } from '../../shared/ui';
import { fixedFormat, formatName } from './fixedPoint';
import { CAPTURE_SECONDS, formatCount, formatDuration, MAX_CARRIERS } from './format';
import { circuitFor } from './inspect';
import { Inspector } from './Inspector';
import { pixelCount, type Disturbance } from './job';
import { Picture } from './Picture';
import {
  ASPECT, createJob, DEFAULT_SETTINGS, LIMITS, PRESETS, RESOLUTIONS, sameDisturbance, VIEWS, WORD_SIZES, type Settings,
} from './settings';
import { useRender, type RenderState } from './useRender';
import { FAST_WINDOW } from './waveGate';
import './mandelbrot.css';

export default function MandelbrotTab({ active }: TabProps) {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [highlight, setHighlight] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const { state, start, stop } = useRender(active);

  const render = (next: Settings) => {
    // A selected pixel stays selected across renders of the same picture, to compare disturbances.
    const rendered = state?.job;
    if (!rendered || rendered.width !== next.width || rendered.view !== VIEWS[next.view].view) setSelected(null);
    setSettings(next);
    start(createJob(next));
  };

  // The tab mounts on its first visit: start the picture straight away. Later renders are
  // started by the buttons, so this effect deliberately ignores changes to `settings`.
  useEffect(() => { start(createJob(settings)); }, [start]);

  const running = state?.progress.state === 'running';
  const set = (change: Partial<Settings>) => setSettings(current => ({ ...current, ...change }));
  const disturb = (change: Partial<Disturbance>) => set({ disturbance: { ...settings.disturbance, ...change } });
  const stale = state !== null && !matches(settings, state);

  return <div className="tab-page">
    <TabHeader eyebrow="FRACTAL · GATE-LEVEL SIMULATION" title="A Mandelbrot set computed by interference"
      subtitle={<>Every multiplication, addition and comparison in z ← z² + c is wired from AND, OR, XOR and NOT gates, and every
        gate reads its bit from two superposed tones. On the real speakers this picture would take years, so the gates here are
        simulated, sample by sample. Push the speakers out of sync and watch the arithmetic come apart.</>}>
      <ModeBadge mode="simulated"/>
    </TabHeader>

    <div className="tab-grid">
      <div className="tab-stack">
        <Card title="Render" aside={formatName(fixedFormat(settings.bits))}>
          <div className="mandelbrot-fields">
            <label className="tab-select">Resolution
              <select value={settings.width} onChange={event => set({ width: +event.target.value })}>
                {RESOLUTIONS.map(width => <option key={width} value={width}>{width} × {Math.round(width * ASPECT)}</option>)}
              </select>
            </label>
            <label className="tab-select">Precision
              <select value={settings.bits} onChange={event => set({ bits: +event.target.value })}>
                {WORD_SIZES.map(bits => <option key={bits} value={bits}>{bits} bits ({formatName(fixedFormat(bits))})</option>)}
              </select>
            </label>
            <label className="tab-select">Iteration limit
              <select value={settings.limit} onChange={event => set({ limit: +event.target.value })}>
                {LIMITS.map(limit => <option key={limit} value={limit}>{limit}</option>)}
              </select>
            </label>
            <label className="tab-select">View
              <select value={settings.view} onChange={event => set({ view: event.target.value })}>
                {Object.entries(VIEWS).map(([id, { label }]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
          </div>
          <div className="mandelbrot-actions">
            <button className="primary-button" onClick={() => render(settings)}>{running ? 'Restart render' : 'Render'}</button>
            <button className="ghost-button" onClick={stop} disabled={!running}>Stop</button>
          </div>
          {stale && <p className="tab-note mandelbrot-pending">Settings changed since this picture was rendered.</p>}
        </Card>

        <Card title="Out of sync" aside="right speaker">
          <div className="mandelbrot-presets">
            {PRESETS.map(preset => <button key={preset.id}
              className={sameDisturbance(preset.disturbance, settings.disturbance) ? 'active' : ''}
              onClick={() => render({ ...settings, disturbance: preset.disturbance })}>
              <b>{preset.label}</b><span>{preset.note}</span>
            </button>)}
          </div>
          <Range label="Phase error" value={settings.disturbance.phase} max={180} unit="°" onChange={phase => disturb({ phase })}/>
          <Range label="Drift over the scan" value={settings.disturbance.drift} max={90} unit="°" onChange={drift => disturb({ drift })}/>
          <Range label="Jitter per gate" value={settings.disturbance.jitter} max={60} unit="°" onChange={jitter => disturb({ jitter })}/>
          <Range label="Room noise" value={settings.disturbance.noise} max={2} step={0.05} onChange={noise => disturb({ noise })}/>
          <p className="tab-note" style={{ marginTop: 14 }}>Presets render at once; after moving a slider press Render. The scan runs top to
            bottom, so drift shows as corruption that grows down the picture. Noise is averaged over only {FAST_WINDOW.sampleCount} samples
            per gate here, so a given level bites about {Math.sqrt(idealConfig.sampleCount / FAST_WINDOW.sampleCount).toFixed(1)} times harder
            than on the Multiplier tab's {idealConfig.sampleCount}-sample window.</p>
        </Card>

        <CircuitCard bits={settings.bits}/>
      </div>

      <div className="tab-stack">
        {state && <>
          <Card title="Picture" aside={status(state)}>
            <div className="mandelbrot-pictures">
              <Picture job={state.job} counts={state.counts} compareWith={highlight ? state.reference : undefined}
                revision={state.progress.pixels} selected={selected} onSelect={setSelected}
                label="Acoustic gates" badge={<ModeBadge mode="simulated"/>}/>
              <Picture job={state.job} counts={state.reference} revision={0} selected={selected} onSelect={setSelected}
                label="Plain integer arithmetic" badge={<ModeBadge mode="reference"/>}/>
            </div>
            <div className="mandelbrot-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100}
              aria-valuenow={Math.round(state.progress.pixels / pixelCount(state.job) * 100)}>
              <i className={state.progress.state === 'finished' ? 'finished' : ''} style={{ width: `${state.progress.pixels / pixelCount(state.job) * 100}%` }}/>
            </div>
            <div className="mandelbrot-under">
              <label className="mandelbrot-check">
                <input type="checkbox" checked={highlight} onChange={event => setHighlight(event.target.checked)}/>
                Highlight pixels that differ from the reference
              </label>
              <span className="mandelbrot-legend">escapes at once<i/>late<b/>never</span>
            </div>
            {state.progress.state === 'failed' && <p className="tab-note red-text">Render failed: {state.progress.message}</p>}
          </Card>

          <Tally state={state}/>

          <Card title="Pixel inspector" aside={selected === null ? 'click a pixel' : 'replayed from the same seeds'}>
            <Inspector job={state.job} index={selected}/>
            {selected !== null && <div className="mandelbrot-key" style={{ marginTop: 12 }}>
              <span><i/>acoustic orbit</span><span><i className="reference"/>reference orbit</span>
              <span><i className="start"/>c</span><span><i className="parted"/>where they part</span><span>dashed circle: |z| = 2</span>
            </div>}
          </Card>
        </>}
      </div>
    </div>
  </div>;
}

function matches(settings: Settings, state: RenderState): boolean {
  const { job } = state;
  return job.width === settings.width && job.bits === settings.bits && job.limit === settings.limit &&
    job.view === VIEWS[settings.view].view && sameDisturbance(job.disturbance, settings.disturbance);
}

function status({ job, progress }: RenderState): string {
  const percent = Math.floor(progress.pixels / pixelCount(job) * 100);
  switch (progress.state) {
    case 'running': return `scanning · ${percent}% · ${progress.workers} workers`;
    case 'finished': return `finished in ${(progress.elapsedMs / 1000).toFixed(1)} s`;
    case 'cancelled': return `stopped at ${percent}%`;
    case 'failed': return 'failed';
  }
}

function Tally({ state }: { state: RenderState }) {
  const { progress, wrong } = state;
  const seconds = progress.elapsedMs / 1000;
  const partial = progress.state !== 'finished';
  const errorRate = progress.gates ? progress.errors / progress.gates : 0;
  return <Card title="Tally" aside={partial ? 'so far' : 'whole picture'}>
    <div className="mandelbrot-tally">
      <Stat label="Gates evaluated" value={formatCount(progress.gates)}/>
      <Stat label={`Gates misread${progress.errors ? ` (${(errorRate * 100).toPrecision(2)}%)` : ''}`}
        value={formatCount(progress.errors)} tone={progress.errors ? 'bad' : 'good'}/>
      <Stat label={`Pixels wrong of ${progress.pixels.toLocaleString('en-GB')}`} value={wrong.toLocaleString('en-GB')} tone={wrong ? 'bad' : 'good'}/>
      <Stat label="Time taken" value={`${seconds.toFixed(1)} s`}/>
      <Stat label={`Gates / s on ${progress.workers} workers`} value={seconds ? formatCount(progress.gates / seconds) : '0'}/>
      <Stat label="Real speakers, 1 carrier" value={formatDuration(progress.gates * CAPTURE_SECONDS)} tone="warn"/>
      <Stat label={`Real speakers, ${MAX_CARRIERS} carriers`} value={formatDuration(progress.gates / MAX_CARRIERS * CAPTURE_SECONDS)} tone="warn"/>
    </div>
    <p className="tab-note" style={{ marginTop: 14 }}>
      The speaker estimates are this many gates at {CAPTURE_SECONDS * 1000} ms per capture, as the hardware runs them, before calibration
      pilots. {MAX_CARRIERS} carriers assumes every capture carries {MAX_CARRIERS} independent gates, which is possible because pixels do not
      depend on one another. Misread gates are counted against each gate's own truth table; a pixel is wrong when its escape count
      differs from the reference.
    </p>
  </Card>;
}

function CircuitCard({ bits }: { bits: number }) {
  const circuit = circuitFor(bits);
  const { blocks, gateCount } = circuit.net;
  return <Card title="One iteration" aside={`${gateCount.toLocaleString('en-GB')} gates`}>
    <table className="mandelbrot-circuit">
      <tbody>
        {blocks.map(block => <tr key={block.name}><td>{block.name}</td><td>{block.to - block.from}</td></tr>)}
        <tr><td>z ← z² + c, {bits}-bit</td><td>{gateCount}</td></tr>
      </tbody>
    </table>
    <p className="tab-note" style={{ marginTop: 12 }}>
      Each gate is one capture: {FAST_WINDOW.sampleCount} samples of a {FAST_WINDOW.frequency} Hz carrier at {FAST_WINDOW.sampleRate / 1000} kHz
      (one whole cycle), two speakers superposed, a least-squares amplitude fit and a threshold, with the same sample maths as the
      Multiplier tab. No sound is played. A pixel stops after the {circuit.escapeGates} gates of the escape test once that reads 1.
      Only the loop around the circuit (which gate plays next, when a pixel is done) is ordinary software.
    </p>
  </Card>;
}
