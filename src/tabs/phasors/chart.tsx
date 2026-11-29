// A small SVG plot frame: axes, gridlines and pointer tracking. The marks are drawn by the caller.
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';

export type Domain = [number, number];
export interface Scales { x: (value: number) => number; y: (value: number) => number; left: number; right: number; top: number; bottom: number }

const MARGIN = { top: 26, right: 16, bottom: 34, left: 48 };

export const linear = (domain: Domain, range: Domain) => (value: number) =>
  range[0] + (domain[1] === domain[0] ? 0.5 : (value - domain[0]) / (domain[1] - domain[0])) * (range[1] - range[0]);

/** Round tick values covering [min, max], about `target` of them. */
export function niceTicks(min: number, max: number, target = 5): number[] {
  if (!(max > min)) return [min];
  const rough = (max - min) / target;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map(factor => factor * magnitude).find(candidate => candidate >= rough) ?? 10 * magnitude;
  const ticks: number[] = [];
  for (let tick = Math.ceil(min / step) * step; tick <= max + step * 1e-9; tick += step) ticks.push(Math.abs(tick) < step * 1e-9 ? 0 : +tick.toPrecision(12));
  return ticks;
}

/** An SVG path through the points; a null starts a new stroke, so gaps stay gaps. */
export function linePath(points: ({ x: number; y: number } | null)[]): string {
  let path = ''; let drawing = false;
  for (const point of points) {
    if (!point) { drawing = false; continue; }
    path += `${drawing ? 'L' : 'M'}${point.x.toFixed(1)},${point.y.toFixed(1)}`;
    drawing = true;
  }
  return path;
}

/** Width of an element in CSS pixels, kept while the tab is hidden (when it would measure zero). */
function useWidth(fallback: number) {
  const element = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    if (!element.current) return;
    const observer = new ResizeObserver(([entry]) => { if (entry.contentRect.width > 0) setWidth(Math.round(entry.contentRect.width)); });
    observer.observe(element.current);
    return () => observer.disconnect();
  }, []);
  return [element, width] as const;
}

interface PlotProps {
  height: number;
  xDomain: Domain;
  yDomain: Domain;
  xTicks: number[];
  yTicks: number[];
  xTitle?: string;
  yTitle: string;
  formatY?: (value: number) => string;
  label: string;
  /** Pointer position in x-domain units, or null when it leaves the plot. */
  onHover?: (x: number | null) => void;
  children: (scales: Scales) => ReactNode;
}

export function Plot({ height, xDomain, yDomain, xTicks, yTicks, xTitle, yTitle, formatY = String, label, onHover, children }: PlotProps) {
  const [container, width] = useWidth(720);
  const left = MARGIN.left; const right = Math.max(left + 40, width - MARGIN.right);
  const top = MARGIN.top; const bottom = height - (xTitle ? MARGIN.bottom : 20);
  const scales: Scales = { x: linear(xDomain, [left, right]), y: linear(yDomain, [bottom, top]), left, right, top, bottom };

  const track = (event: MouseEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const fraction = (event.clientX - box.left - left) / (right - left);
    onHover?.(fraction < 0 || fraction > 1 ? null : xDomain[0] + fraction * (xDomain[1] - xDomain[0]));
  };

  return <div ref={container} className="phasors-plot">
    <svg width={width} height={height} role="img" aria-label={label} onMouseMove={onHover && track} onMouseLeave={onHover && (() => onHover(null))}>
      {yTicks.map(tick => <g key={tick}>
        <line className="phasors-plot-grid" x1={left} x2={right} y1={scales.y(tick)} y2={scales.y(tick)}/>
        <text className="phasors-plot-tick" x={left - 8} y={scales.y(tick)} textAnchor="end" dominantBaseline="middle">{formatY(tick)}</text>
      </g>)}
      {xTicks.map(tick => <text key={tick} className="phasors-plot-tick" x={scales.x(tick)} y={bottom + 14} textAnchor="middle">{tick}</text>)}
      <line className="phasors-plot-axis" x1={left} x2={right} y1={bottom} y2={bottom}/>
      <text className="phasors-plot-title" x={left} y={top - 12} textAnchor="start">{yTitle}</text>
      {xTitle && <text className="phasors-plot-title" x={right} y={height - 4} textAnchor="end">{xTitle}</text>}
      {children(scales)}
    </svg>
  </div>;
}
