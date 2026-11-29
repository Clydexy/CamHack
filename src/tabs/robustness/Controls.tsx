// The three control cards: the disturbance model, the strategy parameters and the experiment.
import { Card, Range } from '../../shared/ui';
import { SWEEPS, type SweepId } from './experiment';
import { Swatch } from './looks';
import { CARRIERS, delayToDegrees, SEGMENT_SECONDS, STRATEGIES, type Disturbance, type StrategyId, type StrategyParams } from './model';

export function DisturbanceControls({ value, onChange }: { value: Disturbance; onChange: (next: Disturbance) => void }) {
  const set = (patch: Partial<Disturbance>) => onChange({ ...value, ...patch });
  const runSeconds = 64 * SEGMENT_SECONDS;
  return <Card title="Disturbance model" aside="operating point">
    <Range label="Phase jitter, per capture" value={value.jitterDeg} min={0} max={80} step={5} unit="°" onChange={jitterDeg => set({ jitterDeg })}/>
    <label className="tab-select robustness-field">Jitter across carriers
      <select value={value.jitterModel} onChange={event => set({ jitterModel: event.target.value as Disturbance['jitterModel'] })}>
        <option value="independent">Independent per carrier (reflections)</option>
        <option value="common">Common time shift (path length)</option>
      </select>
    </label>
    <Range label="Delay mismatch" value={value.mismatchUs} min={0} max={160} step={5} unit=" µs" onChange={mismatchUs => set({ mismatchUs })}/>
    <Range label="Drift at 2.2 kHz" value={value.driftDegPerMin} min={0} max={360} step={15} unit="°/min" onChange={driftDegPerMin => set({ driftDegPerMin })}/>
    <Range label="Microphone noise" value={value.noise} min={0} max={6} step={0.25} unit="×" onChange={noise => set({ noise })}/>
    <p className="tab-note robustness-note">
      Jitter, mismatch and drift act on the right speaker’s samples before the microphone adds the channels.
      {' '}{value.mismatchUs} µs is {CARRIERS.map(frequency => `${delayToDegrees(value.mismatchUs, frequency).toFixed(0)}° at ${frequency / 1000} kHz`).join(', ')}.
      {' '}Drift lengthens that delay with every capture: {(value.driftDegPerMin * runSeconds / 60).toFixed(0)}° over a 64-capture run.
      {' '}Noise is uniform, in units of one speaker’s amplitude.
    </p>
  </Card>;
}

export function StrategyControls({ value, onChange }: { value: StrategyParams; onChange: (next: StrategyParams) => void }) {
  const set = (patch: Partial<StrategyParams>) => onChange({ ...value, ...patch });
  return <Card title="Strategy settings">
    <Range label="Retry margin around the threshold" value={value.retryMargin} min={0.1} max={0.45} step={0.05} onChange={retryMargin => set({ retryMargin })}/>
    <Range label="Retries per gate, at most (k)" value={value.maxRetries} min={1} max={5} onChange={maxRetries => set({ maxRetries })}/>
    <label className="tab-select robustness-field">Evidence kept from the retries
      <select value={value.retryCombine} onChange={event => set({ retryCombine: event.target.value as StrategyParams['retryCombine'] })}>
        <option value="strongest">Strongest interference</option>
        <option value="mean">Average amplitude</option>
      </select>
    </label>
    <Range label="Pilot pair every N gates" value={value.pilotEvery} min={2} max={16} step={2} onChange={pilotEvery => set({ pilotEvery })}/>
    <Range label="Weight of a new pilot" value={value.pilotBlend} min={0.1} max={1} step={0.1} onChange={pilotBlend => set({ pilotBlend })}/>
    <p className="tab-note robustness-note">
      A phase error can only weaken interference, so “strongest” keeps the lowest amplitude of an XOR and the highest of an AND or OR.
      A pilot weight of 1 replaces the phase estimate outright, as the hardware runner does; lower weights average out jitter but lag behind drift.
    </p>
  </Card>;
}

interface ExperimentControlsProps {
  sweepId: SweepId;
  isolate: boolean;
  enabled: StrategyId[];
  trials: number;
  running: boolean;
  progress: number;
  stale: boolean;
  status: string;
  onSweep: (id: SweepId) => void;
  onIsolate: (isolate: boolean) => void;
  onEnabled: (ids: StrategyId[]) => void;
  onTrials: (trials: number) => void;
  onRun: () => void;
  onCancel: () => void;
}

export function ExperimentControls(props: ExperimentControlsProps) {
  const { sweepId, isolate, enabled, trials, running, progress, stale, status } = props;
  const toggle = (id: StrategyId) => props.onEnabled(STRATEGIES.map(item => item.id)
    .filter(item => item === id ? !enabled.includes(id) : enabled.includes(item)));
  return <Card title="Experiment" aside="Monte Carlo">
    <label className="tab-select robustness-field">Sweep
      <select value={sweepId} onChange={event => props.onSweep(event.target.value as SweepId)}>
        {SWEEPS.map(sweep => <option key={sweep.id} value={sweep.id}>{sweep.label}</option>)}
      </select>
    </label>
    <label className="robustness-check">
      <input type="checkbox" checked={isolate} onChange={event => props.onIsolate(event.target.checked)}/>
      Switch the other disturbances off
    </label>
    <div className="robustness-strategies" role="group" aria-label="Strategies to test">
      {STRATEGIES.map(item => <label key={item.id} className="robustness-check">
        <input type="checkbox" checked={enabled.includes(item.id)} disabled={item.id === 'baseline'} onChange={() => toggle(item.id)}/>
        <Swatch id={item.id}/>{item.label}
      </label>)}
    </div>
    <label className="tab-select robustness-field">Multiplications per point
      <select value={trials} onChange={event => props.onTrials(+event.target.value)}>
        {[100, 200, 500, 1000].map(count => <option key={count} value={count}>{count}</option>)}
      </select>
    </label>
    <div className="tab-row robustness-run">
      {running
        ? <button className="ghost-button" onClick={props.onCancel}>Cancel</button>
        : <button className="primary-button" onClick={props.onRun}>{stale ? 'Run with these settings' : 'Run again'}</button>}
      <span className="tab-note mono">{status}</span>
    </div>
    <div className="robustness-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
      <i style={{ width: `${progress * 100}%` }}/>
    </div>
  </Card>;
}
