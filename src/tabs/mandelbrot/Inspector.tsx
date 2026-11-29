import { useMemo } from 'react';
import { Stat } from '../../shared/ui';
import { formatName, toNumber } from './fixedPoint';
import { formatComplex } from './format';
import { inspectPixel, type Inspection } from './inspect';
import type { RenderJob } from './job';

/** Everything about one pixel: its c, both orbits, where they part and what it cost. */
export function Inspector({ job, index }: { job: RenderJob; index: number | null }) {
  const inspection = useMemo(() => (index === null ? null : inspectPixel(job, index)), [job, index]);
  if (!inspection) return <p className="tab-note">Click a pixel in either picture to replay its orbit gate by gate and compare it with the digital reference.</p>;

  const { format, acoustic, reference, divergedAt, firstMisread, limit } = inspection;
  const verdict = (count: number) => (count >= limit ? `inside (${limit})` : `escaped at ${count}`);
  const agrees = inspection.acousticCount === inspection.referenceCount;
  return <div className="mandelbrot-inspector">
    <p className="mandelbrot-pixel mono">
      pixel ({inspection.column}, {inspection.row}) · c = <b>{formatComplex(format, inspection.cx, inspection.cy)}</b>
      <span> · {formatName(format)} words {inspection.cx}, {inspection.cy} · phase error here {inspection.air.phase.toFixed(1)}°</span>
    </p>
    <div className="stat-row">
      <Stat label="Acoustic gates" value={verdict(inspection.acousticCount)} tone={agrees ? 'good' : 'bad'}/>
      <Stat label="Digital reference" value={verdict(inspection.referenceCount)}/>
      <Stat label="Orbits part at" value={divergedAt === null ? 'never' : `step ${divergedAt}`} tone={divergedAt === null ? 'good' : 'bad'}/>
      <Stat label="Gates played" value={inspection.gates.toLocaleString('en-GB')}/>
      <Stat label="Gates misread" value={inspection.errors.toLocaleString('en-GB')} tone={inspection.errors ? 'bad' : 'good'}/>
    </div>
    <p className="tab-note">
      {firstMisread
        ? <>First misread gate: step {firstMisread.iteration}, the {firstMisread.type} at position {firstMisread.gate + 1} of {inspection.gatesPerIteration}, inside <b className="mono">{firstMisread.block}</b>.{' '}
          {divergedAt === null && 'The wrong bit was dropped or masked later, so the orbit is unharmed.'}</>
        : 'Every gate of this pixel decoded the bit its truth table asks for.'}
    </p>
    <div className="mandelbrot-orbit">
      <OrbitPlot inspection={inspection}/>
      <OrbitTable inspection={inspection}/>
    </div>
  </div>;
}

// The complex plane with y flipped, in its own units. The view shows the whole escape circle
// (radius 2) for orbits that travel, and closes in on orbits that stay near the origin.
const FULL_VIEW = 3.4;
const VIEW_ASPECT = 0.8;

function OrbitPlot({ inspection }: { inspection: Inspection }) {
  const { format, acoustic, reference, divergedAt } = inspection;
  const re = (point: { x: number }) => toNumber(format, point.x);
  const im = (point: { y: number }) => -toNumber(format, point.y);
  const reach = Math.max(...[...acoustic, ...reference].map(point => Math.max(Math.abs(re(point)), Math.abs(im(point)) / VIEW_ASPECT)));
  const half = Math.min(FULL_VIEW, Math.max(0.2, reach * 1.25));
  const dot = half / FULL_VIEW;   // marker sizes follow the zoom; stroke widths are in pixels
  const path = (orbit: { x: number; y: number }[]) => orbit.map(point => `${re(point)},${im(point)}`).join(' ');
  const parted = divergedAt === null ? undefined : acoustic[divergedAt];
  return <figure className="mandelbrot-plot">
    <svg viewBox={`${-half} ${-half * VIEW_ASPECT} ${2 * half} ${2 * half * VIEW_ASPECT}`} role="img" aria-label="Orbit of z in the complex plane">
      <line x1={-half} x2={half} y1="0" y2="0"/><line y1={-half} y2={half} x1="0" x2="0"/>
      <circle className="escape" r="2"/>
      <polyline className="reference" points={path(reference)}/>
      <polyline className="acoustic" points={path(acoustic)}/>
      {acoustic.map((point, i) => <circle key={i} className="acoustic-point" cx={re(point)} cy={im(point)} r={0.035 * dot}/>)}
      <circle className="start" cx={toNumber(format, inspection.cx)} cy={-toNumber(format, inspection.cy)} r={0.07 * dot}/>
      {parted && <circle className="parted" cx={re(parted)} cy={im(parted)} r={0.12 * dot}/>}
    </svg>
    <figcaption>z plane, ±{half.toFixed(2)} across{half < FULL_VIEW ? ' (zoomed in: this orbit stays small)' : ''}</figcaption>
  </figure>;
}

function OrbitTable({ inspection }: { inspection: Inspection }) {
  const { format, acoustic, reference, divergedAt } = inspection;
  const rows = Math.max(acoustic.length, reference.length);
  return <div className="mandelbrot-steps">
    <table className="mono">
      <thead><tr><th>step</th><th>z from acoustic gates</th><th>z from digital reference</th><th>misread</th></tr></thead>
      <tbody>{Array.from({ length: rows }, (_, i) => {
        const a = acoustic[i], r = reference[i];
        return <tr key={i} className={divergedAt !== null && i >= divergedAt ? 'parted' : ''}>
          <td>{i}</td>
          <td>{a ? formatComplex(format, a.x, a.y) : 'stopped'}</td>
          <td>{r ? formatComplex(format, r.x, r.y) : 'stopped'}</td>
          <td>{a?.errors ? a.errors : ''}</td>
        </tr>;
      })}</tbody>
    </table>
  </div>;
}
