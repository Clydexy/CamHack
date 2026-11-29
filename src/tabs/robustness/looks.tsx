// How each strategy is drawn. Five hues from the app palette name the single techniques and
// the full combination; a pair is a dashed line in one technique's hue with dots in the other's.
import type { StrategyId } from './model';

export interface Look {
  line: string;
  dot: string;
  dashed: boolean;
  width: number;
}

const RED = 'var(--red)', CYAN = 'var(--cyan)', AMBER = 'var(--amber)', PURPLE = 'var(--purple)', GREEN = 'var(--green)';

export const LOOKS: Record<StrategyId, Look> = {
  baseline: { line: RED, dot: RED, dashed: false, width: 2 },
  retry: { line: CYAN, dot: CYAN, dashed: false, width: 2 },
  diversity: { line: AMBER, dot: AMBER, dashed: false, width: 2 },
  pilot: { line: PURPLE, dot: PURPLE, dashed: false, width: 2 },
  'retry+diversity': { line: CYAN, dot: AMBER, dashed: true, width: 2 },
  'retry+pilot': { line: CYAN, dot: PURPLE, dashed: true, width: 2 },
  'diversity+pilot': { line: AMBER, dot: PURPLE, dashed: true, width: 2 },
  all: { line: GREEN, dot: GREEN, dashed: false, width: 3 },
};

/** A short stroke with a dot: the legend key that mirrors the chart's line and marker. */
export function Swatch({ id }: { id: StrategyId }) {
  const look = LOOKS[id];
  return <svg className="robustness-swatch" width="26" height="10" viewBox="0 0 26 10" aria-hidden="true">
    <line x1="1" y1="5" x2="25" y2="5" style={{ stroke: look.line }} strokeWidth={look.width} strokeDasharray={look.dashed ? '5 3' : undefined}/>
    <circle cx="13" cy="5" r="3.5" style={{ fill: look.dot }}/>
  </svg>;
}

/** 31%, 2.5%, 5%: one decimal below ten percent, and only where it carries information. */
export function percent(rate: number): string {
  const value = rate * 100;
  // A handful of wrong gates among thousands must not read as none.
  if (value > 0 && value < 0.05) return '<0.1%';
  return `${(value >= 10 ? value.toFixed(0) : value.toFixed(1)).replace(/\.0$/, '')}%`;
}
