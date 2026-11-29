// A line chart of error rate against the swept disturbance, one line per strategy, with a
// confidence band per line and a crosshair readout of every strategy at the nearest x.
import { useId, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { Rate } from './experiment';
import { LOOKS, percent } from './looks';
import type { StrategyId } from './model';

export interface ChartPoint extends Rate {
  x: number;
  /** Shown in the readout next to the rate, e.g. "62 of 200". */
  detail: string;
}

export interface ChartSeries {
  id: StrategyId;
  label: string;
  points: ChartPoint[];
}

interface Props {
  title: string;
  series: ChartSeries[];
  xValues: number[];
  /** x values that get an axis label; the operating point is marked separately. */
  ticks: number[];
  xLabel: string;
  unit: string;
  operatingX: number;
}

const WIDTH = 520, HEIGHT = 270;
const PLOT = { left: 46, right: 506, top: 16, bottom: 222 };
const Y_MAXIMA = [0.02, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.8, 1];

export function SweepChart({ title, series, xValues, ticks, xLabel, unit, operatingX }: Props) {
  const clipId = useId();
  const [hovered, setHovered] = useState<number | null>(null);

  const xMin = xValues[0], xMax = xValues[xValues.length - 1];
  const operatingIndex = Math.max(0, xValues.indexOf(operatingX));
  const peak = Math.max(0, ...series.flatMap(item => item.points.map(point => point.rate)));
  const yMax = Y_MAXIMA.find(candidate => candidate >= peak * 1.1) ?? 1;
  const px = (x: number) => PLOT.left + (x - xMin) / (xMax - xMin || 1) * (PLOT.right - PLOT.left);
  const py = (rate: number) => PLOT.bottom - Math.min(rate, yMax * 1.05) / yMax * (PLOT.bottom - PLOT.top);

  const nearest = (clientX: number, bounds: DOMRect) => {
    const x = xMin + ((clientX - bounds.left) / bounds.width * WIDTH - PLOT.left) / (PLOT.right - PLOT.left) * (xMax - xMin);
    return xValues.reduce((best, value, index) => Math.abs(value - x) < Math.abs(xValues[best] - x) ? index : best, 0);
  };
  const onMove = (event: PointerEvent<SVGSVGElement>) => setHovered(nearest(event.clientX, event.currentTarget.getBoundingClientRect()));
  const onKey = (event: KeyboardEvent<SVGSVGElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const from = hovered ?? operatingIndex;
    setHovered(Math.max(0, Math.min(xValues.length - 1, from + (event.key === 'ArrowRight' ? 1 : -1))));
  };

  const hoveredX = hovered === null ? null : xValues[hovered];
  const readout = hoveredX === null ? [] : series
    .map(item => ({ item, point: item.points.find(point => point.x === hoveredX) }))
    .filter((row): row is { item: ChartSeries; point: ChartPoint } => !!row.point)
    .sort((a, b) => b.point.rate - a.point.rate);

  return <figure className="robustness-chart">
    <figcaption>{title}</figcaption>
    <div className="robustness-chart-frame">
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" tabIndex={0}
        aria-label={`${title} against ${xLabel}. Use the arrow keys to read each point.`}
        onPointerMove={onMove} onPointerLeave={() => setHovered(null)} onKeyDown={onKey}
        onFocus={() => setHovered(current => current ?? operatingIndex)} onBlur={() => setHovered(null)}>
        <defs><clipPath id={clipId}><rect x={PLOT.left} y={PLOT.top - 4} width={PLOT.right - PLOT.left} height={PLOT.bottom - PLOT.top + 4}/></clipPath></defs>

        {[0, 0.25, 0.5, 0.75, 1].map(step => <g key={step}>
          <line className="robustness-chart-grid" x1={PLOT.left} x2={PLOT.right} y1={py(step * yMax)} y2={py(step * yMax)}/>
          <text className="robustness-chart-tick" x={PLOT.left - 8} y={py(step * yMax) + 3} textAnchor="end">{percent(step * yMax)}</text>
        </g>)}
        {ticks.map(tick => <text key={tick} className="robustness-chart-tick" x={px(tick)} y={PLOT.bottom + 16} textAnchor="middle">{tick}</text>)}
        <text className="robustness-chart-axis" x={(PLOT.left + PLOT.right) / 2} y={HEIGHT - 8} textAnchor="middle">{xLabel}</text>

        <line className="robustness-chart-operating" x1={px(operatingX)} x2={px(operatingX)} y1={PLOT.top} y2={PLOT.bottom}/>
        <text className="robustness-chart-tick" x={px(operatingX)} y={PLOT.top - 5} textAnchor={px(operatingX) > WIDTH / 2 ? 'end' : 'start'}>operating point</text>

        <g clipPath={`url(#${clipId})`}>
          {series.map(item => item.points.length > 1 && <polygon key={item.id} className="robustness-chart-band" style={{ fill: LOOKS[item.id].line }}
            points={[...item.points.map(point => `${px(point.x)},${py(point.high)}`), ...[...item.points].reverse().map(point => `${px(point.x)},${py(point.low)}`)].join(' ')}/>)}
          {series.map(item => <polyline key={item.id} fill="none" strokeLinejoin="round" strokeLinecap="round"
            style={{ stroke: LOOKS[item.id].line }} strokeWidth={LOOKS[item.id].width} strokeDasharray={LOOKS[item.id].dashed ? '7 5' : undefined}
            points={item.points.map(point => `${px(point.x)},${py(point.rate)}`).join(' ')}/>)}
        </g>
        {series.map(item => item.points.map(point => <circle key={`${item.id}/${point.x}`} className="robustness-chart-dot"
          cx={px(point.x)} cy={py(point.rate)} r={point.x === hoveredX ? 5 : 4} style={{ fill: LOOKS[item.id].dot }}/>))}

        {hoveredX !== null && <line className="robustness-chart-crosshair" x1={px(hoveredX)} x2={px(hoveredX)} y1={PLOT.top} y2={PLOT.bottom}/>}
      </svg>

      {hoveredX !== null && readout.length > 0 && <div className={`robustness-chart-readout ${px(hoveredX) > WIDTH / 2 ? 'left' : 'right'}`}
        style={px(hoveredX) > WIDTH / 2 ? { right: `${(1 - px(hoveredX) / WIDTH) * 100 + 2}%` } : { left: `${px(hoveredX) / WIDTH * 100 + 2}%` }}>
        <div className="robustness-chart-readout-x">{hoveredX}{unit}{hoveredX === operatingX ? ' · operating point' : ''}</div>
        {readout.map(({ item, point }) => <div key={item.id} className="robustness-chart-readout-row">
          <i style={{ background: LOOKS[item.id].line }}/>
          <b>{percent(point.rate)}</b>
          <span>{item.label}</span>
          <small>{point.detail}</small>
        </div>)}
      </div>}
    </div>
  </figure>;
}
