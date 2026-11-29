import { useState, type PointerEvent } from 'react';
import { crossing, SWEEP_AXIS, type Point, type SweepKind } from './sweep';
import type { SweepState } from './sweepStore';
import { useWidth } from './useWidth';

const HEIGHT = 330;
const PLOT = { left: 46, right: 20, top: 28, bottom: HEIGHT - 50 };
const MAX_X = SWEEP_AXIS[SWEEP_AXIS.length - 1];
const TOOLTIP_WIDTH = 176;

const yAt = (fraction: number) => PLOT.bottom - fraction * (PLOT.bottom - PLOT.top);
const percent = (fraction: number) => `${Math.round(fraction * 100)}%`;

const AXIS_TITLE: Record<SweepKind, string> = {
  phase: 'phase error on every carrier (degrees)',
  jitter: 'jitter: each capture is off by a random angle within ± this many degrees',
  skew: 'time shift of the right speaker, in degrees at 1500 Hz (180° = 333 µs)',
};

export const CURVES = [
  { id: 'classifier', name: 'Digit classifier: test digits recognised' },
  { id: 'multiplier', name: '4-bit multiplier: products correct' },
] as const;

export function describeCrossing(points: Point[], complete: boolean): string {
  const at = crossing(points);
  if (at !== null) return `falls through 50% at ${at.toFixed(0)}°`;
  return complete ? 'never falls below 50%' : 'still above 50%';
}

// A named position on the x-axis, written above the plot (a gate threshold, for instance).
export interface Landmark { x: number; label: string }

export function ThesisChart({ kind, sweep, landmarks = [] }: { kind: SweepKind; sweep: SweepState; landmarks?: Landmark[] }) {
  const [frame, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const right = width - PLOT.right;
  const xAt = (value: number) => PLOT.left + value / MAX_X * (right - PLOT.left);
  const path = (points: Point[]) => points.map((point, i) => `${i ? 'L' : 'M'}${xAt(point.x).toFixed(1)},${yAt(point.y).toFixed(1)}`).join('');

  const curves = CURVES.map(curve => ({ ...curve, points: sweep[curve.id], crossing: crossing(sweep[curve.id]) }));
  // Two crossings close together would print their labels on top of each other.
  const crowded = curves.every(curve => curve.crossing !== null) && Math.abs(xAt(curves[0].crossing!) - xAt(curves[1].crossing!)) < 30;

  const follow = (event: PointerEvent<SVGSVGElement>) => {
    const x = (event.clientX - event.currentTarget.getBoundingClientRect().left - PLOT.left) / (right - PLOT.left) * MAX_X;
    const nearest = SWEEP_AXIS.reduce((best, candidate) => Math.abs(candidate - x) < Math.abs(best - x) ? candidate : best);
    setHover(x < -6 || x > MAX_X + 6 ? null : nearest);
  };
  const hovered = hover === null ? [] : curves.map(curve => ({ ...curve, point: curve.points.find(point => point.x === hover) }))
    .filter((curve): curve is typeof curve & { point: Point } => curve.point !== undefined);
  const tooltipX = hover === null ? 0 : xAt(hover) + 12 + TOOLTIP_WIDTH > right ? xAt(hover) - 12 - TOOLTIP_WIDTH : xAt(hover) + 12;

  return <div ref={frame} className="neuron-chart">
    <svg className="neuron-thesis" width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} role="img"
      aria-label="Share correct against loss of synchronisation, for the classifier and the multiplier"
      onPointerMove={follow} onPointerLeave={() => setHover(null)}>
      {[0, 0.25, 0.5, 0.75, 1].map(level => <g key={level}>
        <line className={level === 0.5 ? 'neuron-half' : 'neuron-grid'} x1={PLOT.left} x2={right} y1={yAt(level)} y2={yAt(level)}/>
        <text className="neuron-tick" x={PLOT.left - 8} y={yAt(level) + 3} textAnchor="end">{percent(level)}</text>
      </g>)}
      {[0, 30, 60, 90, 120, 150, 180].map(value =>
        <text key={value} className="neuron-tick" x={xAt(value)} y={PLOT.bottom + 16} textAnchor="middle">{value}°</text>)}
      <text className="neuron-axis-title" x={(PLOT.left + right) / 2} y={HEIGHT - 6} textAnchor="middle">{AXIS_TITLE[kind]}</text>

      {landmarks.map(landmark => <g key={landmark.label}>
        <line className="neuron-drop" x1={xAt(landmark.x)} x2={xAt(landmark.x)} y1={PLOT.top - 8} y2={PLOT.top}/>
        <text className="neuron-tick" x={xAt(landmark.x)} y={PLOT.top - 12} textAnchor="middle">{landmark.label}</text>
      </g>)}

      {curves.map(curve => curve.points.length > 0 && <path key={curve.id} className={`neuron-line ${curve.id}`} d={path(curve.points)}/>)}

      {curves.map((curve, index) => curve.crossing !== null && <g key={curve.id}>
        <line className="neuron-drop" x1={xAt(curve.crossing)} x2={xAt(curve.crossing)} y1={yAt(0.5)} y2={PLOT.bottom + 20}/>
        <circle className={`neuron-dot ${curve.id}`} cx={xAt(curve.crossing)} cy={yAt(0.5)} r={5}/>
        <text className="neuron-crossing" x={xAt(curve.crossing)} y={PLOT.bottom + 31} textAnchor={crowded ? (index ? 'start' : 'end') : 'middle'}
          dx={crowded ? (index ? 3 : -3) : 0}>{curve.crossing.toFixed(0)}°</text>
      </g>)}

      {hover !== null && hovered.length > 0 && <g pointerEvents="none">
        <line className="neuron-crosshair" x1={xAt(hover)} x2={xAt(hover)} y1={PLOT.top} y2={PLOT.bottom}/>
        {hovered.map(curve => <circle key={curve.id} className={`neuron-dot ${curve.id}`} cx={xAt(hover)} cy={yAt(curve.point.y)} r={4.5}/>)}
        <g transform={`translate(${tooltipX},${PLOT.top + 6})`}>
          <rect className="neuron-tooltip" width={TOOLTIP_WIDTH} height={24 + hovered.length * 16} rx={4}/>
          <text className="neuron-tooltip-title" x={10} y={16}>{hover}°</text>
          {hovered.map((curve, row) => <g key={curve.id} transform={`translate(10,${34 + row * 16})`}>
            <rect className={`neuron-key ${curve.id}`} y={-6} width={10} height={3} rx={1.5}/>
            <text className="neuron-tooltip-row" x={16}>{curve.id}</text>
            <text className="neuron-tooltip-value" x={TOOLTIP_WIDTH - 20} textAnchor="end">{(curve.point.y * 100).toFixed(1)}%</text>
          </g>)}
        </g>
      </g>}
    </svg>
  </div>;
}
