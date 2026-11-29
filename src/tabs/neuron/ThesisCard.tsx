import { useEffect, useState } from 'react';
import { buildMultiplier } from '../../engine/circuit';
import { Card, ModeBadge } from '../../shared/ui';
import { CARRIERS } from './carriers';
import { DELAY_REFERENCE } from './inference';
import { training } from './model';
import { PRODUCT_COUNT, type SweepKind } from './sweep';
import { startSweep, useSweep } from './sweepStore';
import { testset } from './testset';
import { CURVES, describeCrossing, ThesisChart, type Landmark } from './ThesisChart';

const OPTIONS: { kind: SweepKind; label: string }[] = [
  { kind: 'phase', label: 'Phase error' },
  { kind: 'jitter', label: 'Jitter' },
  { kind: 'skew', label: 'Time shift' },
];

const GATES = buildMultiplier(4).gates.length;
// XOR(1,1) reads 2·sin(φ/2) against 0.5; AND(1,1) reads 2·cos(φ/2) against 1.5.
const XOR_LIMIT = 2 * Math.asin(0.25) * 180 / Math.PI;
const AND_LIMIT = 2 * Math.acos(0.75) * 180 / Math.PI;
const GATE_LIMITS: Landmark[] = [
  { x: XOR_LIMIT, label: `XOR(1,1) fails · ${XOR_LIMIT.toFixed(0)}°` },
  { x: AND_LIMIT, label: `AND(1,1) fails · ${AND_LIMIT.toFixed(0)}°` },
];
const ratio = (frequency: number) => (frequency / DELAY_REFERENCE).toFixed(1);

function Disturbance({ kind }: { kind: SweepKind }) {
  if (kind === 'phase') return <>
    <b>Disturbance.</b> Every tone the right speaker plays is off by the angle on the x-axis: the same angle on all ten
    class carriers and on the multiplier's carrier. The multiplier fails in two steps because two thresholds are
    crossed: XOR(1,1) stops cancelling below 0.5 at {XOR_LIMIT.toFixed(0)}°, and AND(1,1) stops reaching 1.5 at{' '}
    {AND_LIMIT.toFixed(0)}°. Between
    them a wrong product is not slightly wrong (3 × 3 reads 15); beyond them only products that equal zero survive. The
    classifier has no threshold to cross: an error of φ leaves cos φ of each inhibition, so its scores slide.
  </>;
  if (kind === 'jitter') return <>
    <b>Disturbance.</b> Each capture is off by its own random angle, uniform within ± the x-axis value. A digit is one
    capture, so it gets one draw, shared by its ten carriers. A product is {GATES} captures, but the engine seeds them
    consecutively and its generator then draws almost the same angle for each, so in effect a product gets one draw too.
  </>;
  return <>
    <b>Disturbance.</b> The right speaker is shifted in time, which is how the engine's own phase control works. The
    x-axis is that shift in degrees at the multiplier's {DELAY_REFERENCE} Hz carrier, so the multiplier curve is the
    one from "Phase error". The class carriers run from {CARRIERS[0]} to {CARRIERS[CARRIERS.length - 1]} Hz and see{' '}
    {ratio(CARRIERS[0])} to {ratio(CARRIERS[CARRIERS.length - 1])} times that angle, a different one each, because the
    same microseconds are more degrees on a higher note. This is the harshest of the three for the classifier.
  </>;
}

export function ThesisCard({ active }: { active: boolean }) {
  const [kind, setKind] = useState<SweepKind>('phase');
  const sweep = useSweep(kind);
  useEffect(() => { if (active) startSweep(kind); }, [active, kind]);
  const running = sweep.status === 'running';

  return <Card title="Out of sync: logic gates against a neuron" aside={<ModeBadge mode="simulated"/>}>
    <div className="tab-row neuron-thesis-controls">
      {OPTIONS.map(option => <button key={option.kind} className={`ghost-button ${option.kind === kind ? 'active' : ''}`}
        aria-pressed={option.kind === kind} onClick={() => setKind(option.kind)}>{option.label}</button>)}
      <span className="neuron-progress" role="status">
        {running && <>measuring {sweep.done}/{sweep.total} points<i><b style={{ width: `${100 * sweep.done / Math.max(1, sweep.total)}%` }}/></i></>}
        {sweep.status === 'done' && (sweep.fromCache ? 'measured earlier in this browser' : `measured just now, ${sweep.total} points`)}
        {sweep.status === 'failed' && `sweep failed: ${sweep.error}`}
      </span>
      <button className="ghost-button" disabled={running} onClick={() => startSweep(kind, true)}>Measure again</button>
    </div>

    <div className="neuron-legend">
      {CURVES.map(curve => <span key={curve.id}><i className={curve.id}/>{curve.name}
        <em>{sweep[curve.id].length > 1 ? describeCrossing(sweep[curve.id], sweep.status === 'done') : ''}</em></span>)}
    </div>
    {/* With a fixed error every gate sees the same angle, so the gate thresholds are places on the axis. */}
    <ThesisChart kind={kind} sweep={sweep} landmarks={kind !== 'jitter' && sweep.multiplier.length > 1 ? GATE_LIMITS : []}/>

    <p className="tab-note neuron-caption">
      <b>What was measured.</b> Purple: the share of the {testset.length} held-out test digits (synthetic, never trained
      on; {(training.testAccuracy * 100).toFixed(1)}% are recognised in perfect sync) whose acoustic prediction is the
      true digit. Cyan: the share of {PRODUCT_COUNT} random 4-bit products a × b (the same {PRODUCT_COUNT} at every
      point) for which the {GATES}-gate acoustic multiplier, run by <span className="mono">executeCircuit</span> on one{' '}
      {DELAY_REFERENCE} Hz carrier, outputs exactly a·b. Both use the simulated engine sample by sample, without noise,
      at one point every 5°; where the multiplier jumps, the step is bisected to 0.3°.
    </p>
    <p className="tab-note neuron-caption"><Disturbance kind={kind}/></p>
  </Card>;
}
