import { useEffect, useMemo, useState } from 'react';
import { SimulatedAcousticBackend, type GateType } from '../../engine/acoustic';
import { Card, ModeBadge, Range, Stat } from '../../shared/ui';
import { linePath, niceTicks, Plot, type Domain, type Scales } from './chart';
import {
  defaultDrift, GATE_MIXES, phaseTolerance, PILOT_PHASE_STEP, runDrift,
  type DriftGate, type DriftRun, type DriftSettings, type GateMix,
} from './driftModel';
import { wrapDegrees } from './phasor';
import { gateColours } from './planeCanvas';

const backend = new SimulatedAcousticBackend();
const DEBOUNCE_MS = 120;
const GATE_ORDER: GateType[] = ['AND', 'XOR', 'OR', 'NOT'];
const mixNames: Record<GateMix, string> = { XOR: 'XOR only', AND: 'AND only', OR: 'OR only', NOT: 'NOT only', MIXED: 'AND, XOR and OR mixed' };

interface Comparison { settings: DriftSettings; pilotEvery: number; untracked: DriftRun; tracked: DriftRun }

const yieldToPage = () => new Promise<void>(resolve => window.setTimeout(resolve, 0));

/** Runs both arms off the main flow of the page: debounced, chunked, and dropped if the settings move on. */
function useComparison(settings: DriftSettings, pilotEvery: number, active: boolean) {
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const current = comparison?.settings === settings && comparison.pilotEvery === pilotEvery;
  useEffect(() => {
    if (!active || current) return;
    let cancelled = false;
    const hooks = { pause: yieldToPage, cancelled: () => cancelled };
    const timer = window.setTimeout(async () => {
      const untracked = await runDrift(settings, 0, backend, hooks);
      const tracked = untracked && await runDrift(settings, pilotEvery, backend, hooks);
      if (!cancelled && untracked && tracked) setComparison({ settings, pilotEvery, untracked, tracked });
    }, DEBOUNCE_MS);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [settings, pilotEvery, active, current]);
  return { comparison, busy: !current };
}

/** Breaks a wrapped angle series wherever it jumps across ±180°, so the line does not streak across the plot. */
function wrappedLine(gates: DriftGate[], value: (gate: DriftGate) => number, scales: Scales): string {
  let previous: number | null = null;
  return linePath(gates.flatMap(gate => {
    const angle = value(gate);
    const jumped = previous !== null && Math.abs(angle - previous) > 180;
    previous = angle;
    const point = { x: scales.x(gate.slot), y: scales.y(angle) };
    return jumped ? [null, point] : [point];
  }));
}

function phaseDomain(run: DriftRun, tolerance: number): Domain {
  const largest = run.gates.reduce((max, gate) => Math.max(max, Math.abs(wrapDegrees(gate.roomPhase)), Math.abs(gate.residual)), tolerance * 1.4);
  const limit = [45, 60, 90, 120, 180].find(candidate => candidate >= largest) ?? 180;
  return [-limit, limit];
}

function describeGate(gate: DriftGate): string {
  const side = gate.amplitude > gate.threshold ? '>' : '≤';
  const verdict = gate.misread ? `MISREAD, should be ${gate.expected}` : 'right';
  return `gate ${gate.index + 1} · ${gate.type}(${gate.inputs.join(',')}) · phase error left over ${gate.residual.toFixed(0)}° · `
    + `amplitude ${gate.amplitude.toFixed(2)} ${side} ${gate.threshold} → reads ${gate.output ?? '–'} · ${verdict}`;
}

export function DriftLab({ active }: { active: boolean }) {
  const [settings, setSettings] = useState<DriftSettings>(defaultDrift);
  const [pilotEvery, setPilotEvery] = useState(8);
  const [pilotsOn, setPilotsOn] = useState(false);
  const [hoverSlot, setHoverSlot] = useState<number | null>(null);
  const { comparison, busy } = useComparison(settings, pilotEvery, active);
  const change = (patch: Partial<DriftSettings>) => setSettings(current => ({ ...current, ...patch }));

  const run = comparison ? (pilotsOn ? comparison.tracked : comparison.untracked) : null;
  const hovered = useMemo(() => {
    if (!run || hoverSlot === null) return null;
    return run.gates.reduce((nearest, gate) => Math.abs(gate.slot - hoverSlot) < Math.abs(nearest.slot - hoverSlot) ? gate : nearest, run.gates[0]);
  }, [run, hoverSlot]);

  return <div className="tab-grid wide-side">
    <Card title="Drift lab" aside={<ModeBadge mode="simulated"/>}>
      <p className="tab-note phasors-lead">A made-up room, not a recording: the right speaker's phase error wanders while a long run of gates plays.
        One arm calibrates once at the start. The other also plays a left-only and a right-only pilot every few gates, re-measures the
        phase between the speakers and turns the right speaker to match, as the hardware runner does.</p>
      <label className="tab-select phasors-field">Gates in the run
        <select value={settings.mix} onChange={event => change({ mix: event.target.value as GateMix })}>
          {GATE_MIXES.map(mix => <option key={mix} value={mix}>{mixNames[mix]}</option>)}
        </select>
      </label>
      <Range label="Number of gates" value={settings.gates} min={100} max={1200} step={50} onChange={gates => change({ gates })}/>
      <Range label="Steady drift" value={settings.linearRate} max={1} step={0.01} unit="° per capture" onChange={linearRate => change({ linearRate })}/>
      <Range label="Random walk" value={settings.randomWalk} max={6} step={0.1} unit="° per capture" onChange={randomWalk => change({ randomWalk })}/>
      <Range label="Noise" value={settings.noise} max={0.5} step={0.01} onChange={noise => change({ noise })}/>
      <label className="phasors-check">
        <input type="checkbox" checked={pilotsOn} onChange={event => setPilotsOn(event.target.checked)}/>
        <span>Pilot recalibration every {pilotEvery} gates</span>
      </label>
      <Range label="Gates between pilots" value={pilotEvery} min={2} max={64} onChange={setPilotEvery}/>
      <div className="tab-row phasors-actions">
        <button type="button" className="ghost-button" onClick={() => change({ seed: settings.seed + 1 })}>New random drift</button>
        <button type="button" className="ghost-button" onClick={() => { setSettings(defaultDrift); setPilotEvery(8); }}>Reset</button>
      </div>
    </Card>

    <Card title={pilotsOn ? `With a pilot pair every ${comparison?.pilotEvery ?? pilotEvery} gates` : 'Calibrated once, then left alone'}
      aside={busy ? 'computing…' : 'drift lab · simulated'}>
      {comparison && run ? <>
        <div className="stat-row phasors-lab-stats">
          <Stat label={`Misreads without pilots, of ${comparison.settings.gates}`} value={comparison.untracked.misreads}
            tone={comparison.untracked.misreads ? 'bad' : 'good'}/>
          <Stat label={`Misreads with pilots every ${comparison.pilotEvery}`} value={comparison.tracked.misreads}
            tone={comparison.tracked.misreads ? 'bad' : 'good'}/>
          <Stat label="Extra captures spent on pilots"
            value={`+${Math.round((comparison.tracked.slots - comparison.untracked.slots) / comparison.untracked.slots * 100)}%`}/>
        </div>
        <PhaseChart run={run} mix={comparison.settings.mix} hovered={hovered} onHover={setHoverSlot}/>
        <AmplitudeChart run={run} hovered={hovered} onHover={setHoverSlot}/>
        <p className="phasors-hover mono" aria-live="polite">{hovered ? describeGate(hovered) : 'Hover either chart to read one gate.'}</p>
        <p className="tab-note">Pilots can only turn the speaker in {PILOT_PHASE_STEP}° steps, as on the hardware, so a few degrees are always left over.
          Time runs in captures: each gate or pilot tone is one, about half a second on the real speakers.</p>
      </> : <p className="tab-note">Computing the run…</p>}
    </Card>
  </div>;
}

interface ChartProps { run: DriftRun; hovered: DriftGate | null; onHover: (slot: number | null) => void }

function Crosshair({ scales, hovered }: { scales: Scales; hovered: DriftGate | null }) {
  if (!hovered) return null;
  const x = scales.x(hovered.slot);
  return <line className="phasors-plot-crosshair" x1={x} x2={x} y1={scales.top} y2={scales.bottom}/>;
}

function PhaseChart({ run, mix, hovered, onHover }: ChartProps & { mix: GateMix }) {
  const tolerance = phaseTolerance(mix);
  const yDomain = phaseDomain(run, tolerance);
  const xDomain: Domain = [0, run.slots];
  const step = yDomain[1] <= 60 ? 15 : yDomain[1] <= 120 ? 30 : 45;
  const yTicks = Array.from({ length: 2 * yDomain[1] / step + 1 }, (_, n) => yDomain[0] + n * step);
  const limiting = mix === 'MIXED' ? 'XOR' : mix;
  return <>
    <ul className="phasors-legend inline">
      <li><i style={{ background: 'var(--amber)' }}/>Phase error in the room</li>
      <li><i style={{ background: 'var(--purple)' }}/>Phase error left after compensation</li>
      <li><i className="phasors-legend-band"/>±{tolerance.toFixed(0)}°: where {limiting} with both speakers on still reads right</li>
      {run.pilotEvery > 0 && <li><i className="phasors-legend-pilot"/>pilot</li>}
    </ul>
    <Plot height={190} xDomain={xDomain} yDomain={yDomain} xTicks={niceTicks(0, run.slots, 8)} yTicks={yTicks}
      yTitle="PHASE ERROR" formatY={value => `${value}°`} onHover={onHover}
      label={`Phase error over ${run.slots} captures; largest left over ${Math.max(...run.gates.map(gate => Math.abs(gate.residual))).toFixed(0)} degrees`}>
      {scales => <>
        <rect className="phasors-plot-band" x={scales.left} width={scales.right - scales.left}
          y={scales.y(Math.min(tolerance, yDomain[1]))} height={scales.y(Math.max(-tolerance, yDomain[0])) - scales.y(Math.min(tolerance, yDomain[1]))}/>
        {run.pilotEvery > 0 && run.pilots.map(pilot =>
          <line key={pilot.slot} className="phasors-plot-pilot" x1={scales.x(pilot.slot)} x2={scales.x(pilot.slot)} y1={scales.bottom - 7} y2={scales.bottom}/>)}
        {/* Wide and translucent, so it still shows where the two lines coincide (no pilots, nothing compensated). */}
        <path className="phasors-plot-line" stroke="var(--amber)" strokeWidth={5} opacity={0.5} d={wrappedLine(run.gates, gate => wrapDegrees(gate.roomPhase), scales)}/>
        <path className="phasors-plot-line" stroke="var(--purple)" strokeWidth={2} d={wrappedLine(run.gates, gate => gate.residual, scales)}/>
        <Crosshair scales={scales} hovered={hovered}/>
      </>}
    </Plot>
  </>;
}

function AmplitudeChart({ run, hovered, onHover }: ChartProps) {
  const top = Math.max(2.2, ...run.gates.map(gate => gate.amplitude)) * 1.04;
  const thresholds = [...new Set(run.gates.map(gate => gate.threshold))].sort();
  // Listed in a fixed order so a gate type keeps its place whatever the run contains.
  const types = GATE_ORDER.filter(type => run.gates.some(gate => gate.type === type));
  return <>
    <ul className="phasors-legend inline">
      {types.map(type => <li key={type}><i className="phasors-legend-dot" style={{ background: gateColours[type] }}/>{type}, read right</li>)}
      <li><i className="phasors-legend-dot" style={{ background: 'var(--red)' }}/>misread</li>
      <li><i className="phasors-legend-threshold"/>threshold{thresholds.length > 1 ? 's' : ''}</li>
    </ul>
    <Plot height={210} xDomain={[0, run.slots]} yDomain={[0, top]} xTicks={niceTicks(0, run.slots, 8)} yTicks={niceTicks(0, top, 4)}
      xTitle="CAPTURES SINCE THE START" yTitle="MEASURED AMPLITUDE" formatY={value => value.toFixed(1)} onHover={onHover}
      label={`Measured amplitude of ${run.gates.length} gates against the threshold; ${run.misreads} misread`}>
      {scales => <>
        {thresholds.map(threshold => <g key={threshold}>
          <line className="phasors-plot-threshold" x1={scales.left} x2={scales.right} y1={scales.y(threshold)} y2={scales.y(threshold)}/>
          <text className="phasors-plot-note" x={scales.right - 4} y={scales.y(threshold) - 5} textAnchor="end">
            threshold {threshold}{thresholds.length > 1 ? (threshold === 1.5 ? ' · AND' : ' · XOR, OR') : ''}</text>
        </g>)}
        {run.gates.filter(gate => !gate.misread).map(gate =>
          <circle key={gate.index} cx={scales.x(gate.slot)} cy={scales.y(gate.amplitude)} r={2} fill={gateColours[gate.type]} opacity={0.75}/>)}
        {run.gates.filter(gate => gate.misread).map(gate => <g key={gate.index}>
          <line className="phasors-plot-misread" x1={scales.x(gate.slot)} x2={scales.x(gate.slot)} y1={scales.top} y2={scales.top + 7}/>
          <circle cx={scales.x(gate.slot)} cy={scales.y(gate.amplitude)} r={4} fill="var(--red)" stroke="#0d1420" strokeWidth={1.5}/>
        </g>)}
        <Crosshair scales={scales} hovered={hovered}/>
        {hovered && <circle cx={scales.x(hovered.slot)} cy={scales.y(hovered.amplitude)} r={6} fill="none" stroke="#edf5ff" strokeWidth={1.5}/>}
      </>}
    </Plot>
  </>;
}
