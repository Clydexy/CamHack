// Monte Carlo over random operand pairs: definitions, one trial, and the statistics.
// Pure and synchronous apart from the captures, so the worker and the tests share it.
import type { Circuit } from '../../engine/circuit';
import { CALM, strategyById, type Disturbance, type StrategyId, type StrategyParams } from './model';
import { mixSeed, uniform } from './random';
import { scoreRun } from './score';
import { runMultiplication } from './strategy';

export type SweepId = 'jitter' | 'mismatch' | 'drift' | 'noise';
type SweptField = 'jitterDeg' | 'mismatchUs' | 'driftDegPerMin' | 'noise';

export interface Sweep {
  id: SweepId;
  label: string;
  axis: string;
  unit: string;
  field: SweptField;
  values: number[];
}

export const SWEEPS: Sweep[] = [
  { id: 'jitter', label: 'Phase jitter', axis: 'phase jitter per capture, ± degrees', unit: '°', field: 'jitterDeg', values: [0, 10, 20, 30, 40, 50, 60, 70, 80] },
  { id: 'mismatch', label: 'Delay mismatch', axis: 'right-speaker delay mismatch, µs', unit: ' µs', field: 'mismatchUs', values: [0, 10, 20, 30, 40, 60, 80, 100, 120, 160] },
  { id: 'drift', label: 'Drift rate', axis: 'drift, degrees per minute at 2.2 kHz', unit: '°/min', field: 'driftDegPerMin', values: [0, 30, 60, 90, 120, 180, 240, 360] },
  { id: 'noise', label: 'Noise', axis: 'noise, × one speaker’s amplitude', unit: '', field: 'noise', values: [0, 0.5, 1, 1.5, 2, 3, 4, 6] },
];

export const sweepById = (id: SweepId) => SWEEPS.find(sweep => sweep.id === id)!;

export interface ExperimentRequest {
  sweep: SweepId;
  /** Values of the swept disturbance, ascending. */
  xValues: number[];
  /** The disturbance at the operating point; the swept field is replaced by each x. */
  disturbance: Disturbance;
  params: StrategyParams;
  strategies: StrategyId[];
  trials: number;
  seed: number;
}

/** The sweep's grid plus the operating point, so the headline has a measured cell. */
export function sweepValues(sweep: Sweep, operatingValue: number): number[] {
  return [...new Set([...sweep.values, operatingValue])].sort((a, b) => a - b);
}

/** With `isolate`, every disturbance except the swept one is switched off. */
export function operatingPoint(disturbance: Disturbance, sweep: Sweep, isolate: boolean): Disturbance {
  if (!isolate) return disturbance;
  return { ...CALM, jitterModel: disturbance.jitterModel, [sweep.field]: disturbance[sweep.field] };
}

export const disturbanceAt = (request: ExperimentRequest, x: number): Disturbance =>
  ({ ...request.disturbance, [sweepById(request.sweep).field]: x });

/** Running totals for one strategy at one x. */
export interface Cell {
  trials: number;
  wrongProducts: number;
  /** Sum over trials of the fraction of gates that differ from the reference, and of its square. */
  wrongGates: number;
  wrongGatesSquared: number;
  captures: number;
}

export const emptyCell = (): Cell => ({ trials: 0, wrongProducts: 0, wrongGates: 0, wrongGatesSquared: 0, captures: 0 });

/** Trial `trial` uses the same operands and the same disturbance draws for every strategy and x. */
export function trialOperands(seed: number, trial: number, width = 4): [number, number] {
  const random = uniform(mixSeed(seed, trial));
  const range = 1 << width;
  return [Math.floor(random() * range), Math.floor(random() * range)];
}

export async function runTrial(circuit: Circuit, strategy: StrategyId, params: StrategyParams,
  disturbance: Disturbance, seed: number, trial: number, cell: Cell) {
  const [a, b] = trialOperands(seed, trial, circuit.outputs.length / 2);
  const run = await runMultiplication(circuit, a, b, strategyById(strategy), params, disturbance, mixSeed(seed, trial, 1));
  const score = scoreRun(circuit, a, b, run);
  const fraction = score.wrongCount / circuit.gates.length;
  cell.trials += 1;
  cell.wrongProducts += score.productCorrect ? 0 : 1;
  cell.wrongGates += fraction;
  cell.wrongGatesSquared += fraction * fraction;
  cell.captures += run.captures;
}

export interface Rate { rate: number; low: number; high: number }

/** Wilson score interval (95% by default) for `failures` out of `trials`. */
export function wilson(failures: number, trials: number, z = 1.96): Rate {
  if (trials === 0) return { rate: 0, low: 0, high: 1 };
  const rate = failures / trials;
  const denominator = 1 + z * z / trials;
  const centre = (rate + z * z / (2 * trials)) / denominator;
  const half = z * Math.sqrt(rate * (1 - rate) / trials + z * z / (4 * trials * trials)) / denominator;
  // Clamp the rounding error that would otherwise leave 0/n with a bound of 1e-18.
  return { rate, low: failures === 0 ? 0 : Math.max(0, centre - half), high: failures === trials ? 1 : Math.min(1, centre + half) };
}

export const productRate = (cell: Cell) => wilson(cell.wrongProducts, cell.trials);

/**
 * Mean fraction of wrong gates per multiplication, with a 95% normal interval on that mean.
 * Gates of one run fail together (an error propagates), so the run is the unit, not the gate.
 */
export function gateRate(cell: Cell): Rate {
  if (cell.trials === 0) return { rate: 0, low: 0, high: 1 };
  const rate = cell.wrongGates / cell.trials;
  if (cell.trials < 2) return { rate, low: 0, high: 1 };
  const variance = Math.max(0, cell.wrongGatesSquared / cell.trials - rate * rate) * cell.trials / (cell.trials - 1);
  const half = 1.96 * Math.sqrt(variance / cell.trials);
  return { rate, low: Math.max(0, rate - half), high: Math.min(1, rate + half) };
}

export const meanCaptures = (cell: Cell) => cell.trials ? cell.captures / cell.trials : 0;

/** The strategy with the fewest wrong products at a cell row; ties go to fewer wrong gates, then fewer captures. */
export function bestStrategy(row: Partial<Record<StrategyId, Cell>>): StrategyId | null {
  let best: StrategyId | null = null;
  for (const id of Object.keys(row) as StrategyId[]) {
    const cell = row[id]!;
    if (cell.trials === 0) continue;
    const incumbent = best && row[best]!;
    if (!incumbent || compare(cell, incumbent) < 0) best = id;
  }
  return best;
}

function compare(a: Cell, b: Cell) {
  return (a.wrongProducts / a.trials - b.wrongProducts / b.trials)
    || (a.wrongGates / a.trials - b.wrongGates / b.trials)
    || (a.captures / a.trials - b.captures / b.trials);
}
