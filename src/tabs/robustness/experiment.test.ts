import { describe, expect, it } from 'vitest';
import { buildMultiplier } from '../../engine/circuit';
import {
  bestStrategy, disturbanceAt, emptyCell, gateRate, meanCaptures, operatingPoint, productRate, runTrial,
  sweepById, sweepValues, trialOperands, wilson, type Cell, type ExperimentRequest,
} from './experiment';
import { CALM, DEFAULT_PARAMS, type Disturbance } from './model';
import { scoreRun } from './score';
import { runMultiplication } from './strategy';
import { strategyById } from './model';

const circuit = buildMultiplier();
const point: Disturbance = { jitterDeg: 35, jitterModel: 'common', mismatchUs: 5, driftDegPerMin: 90, noise: 0.5 };

describe('sweep definitions', () => {
  it('adds the operating point to the grid once, in order', () => {
    expect(sweepValues(sweepById('jitter'), 35)).toEqual([0, 10, 20, 30, 35, 40, 50, 60, 70, 80]);
    expect(sweepValues(sweepById('jitter'), 40)).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80]);
  });
  it('replaces only the swept disturbance', () => {
    const request = { sweep: 'drift', disturbance: point } as ExperimentRequest;
    expect(disturbanceAt(request, 240)).toEqual({ ...point, driftDegPerMin: 240 });
  });
  it('switches the other disturbances off when isolating', () => {
    expect(operatingPoint(point, sweepById('jitter'), false)).toBe(point);
    expect(operatingPoint(point, sweepById('jitter'), true)).toEqual({ ...CALM, jitterDeg: 35, jitterModel: 'common' });
  });
});

describe('trials', () => {
  it('draws operands evenly from 0 to 15, the same for every strategy', () => {
    const counts = new Array(16).fill(0);
    for (let trial = 0; trial < 1600; trial++) {
      const [a, b] = trialOperands(3, trial);
      expect(trialOperands(3, trial)).toEqual([a, b]);
      counts[a] += 1; counts[b] += 1;
    }
    for (const count of counts) { expect(count).toBeGreaterThan(140); expect(count).toBeLessThan(260); }
  });
  it('accumulates a cell and repeats exactly for the same seed', async () => {
    const disturbance: Disturbance = { ...CALM, jitterDeg: 45 };
    const cells = [emptyCell(), emptyCell()];
    for (const cell of cells) for (let trial = 0; trial < 20; trial++) await runTrial(circuit, 'baseline', DEFAULT_PARAMS, disturbance, 5, trial, cell);
    expect(cells[0]).toEqual(cells[1]);
    expect(cells[0].trials).toBe(20);
    expect(cells[0].captures).toBe(20 * 64);
    expect(cells[0].wrongProducts).toBeGreaterThan(0);
    expect(meanCaptures(cells[0])).toBe(64);
    expect(gateRate(cells[0]).rate).toBeGreaterThan(0);
    expect(gateRate(cells[0]).rate).toBeLessThan(productRate(cells[0]).rate);
  });
});

describe('statistics', () => {
  it('computes Wilson intervals', () => {
    expect(wilson(0, 100)).toMatchObject({ rate: 0, low: 0 });
    expect(wilson(0, 100).high).toBeCloseTo(0.0370, 3);
    expect(wilson(50, 100).low).toBeCloseTo(0.4038, 3);
    expect(wilson(50, 100).high).toBeCloseTo(0.5962, 3);
    expect(wilson(100, 100).high).toBe(1);
    expect(wilson(0, 0)).toEqual({ rate: 0, low: 0, high: 1 });
  });
  it('narrows the gate interval as trials accumulate', () => {
    const cell = (trials: number): Cell => ({ trials, wrongProducts: 0, captures: 0, wrongGates: trials * 0.05, wrongGatesSquared: trials * 0.0125 });
    const few = gateRate(cell(20)), many = gateRate(cell(2000));
    expect(few.rate).toBeCloseTo(0.05, 9);
    expect(many.high - many.low).toBeLessThan((few.high - few.low) / 5);
    expect(few.low).toBeGreaterThanOrEqual(0);
  });
  it('picks the strategy with the fewest wrong products, then the cheapest', () => {
    const cell = (wrongProducts: number, captures: number): Cell => ({ trials: 100, wrongProducts, wrongGates: wrongProducts / 10, wrongGatesSquared: 0, captures });
    expect(bestStrategy({ baseline: cell(30, 6400), retry: cell(8, 6700), all: cell(2, 8700) })).toBe('all');
    expect(bestStrategy({ baseline: cell(0, 6400), pilot: cell(0, 8400) })).toBe('baseline');
    expect(bestStrategy({})).toBeNull();
  });
});

describe('scoring against the reference', () => {
  it('finds nothing wrong in a calm run', async () => {
    const score = scoreRun(circuit, 13, 11, await runMultiplication(circuit, 13, 11, strategyById('baseline'), DEFAULT_PARAMS, CALM, 1));
    expect(score).toMatchObject({ reference: 143, productCorrect: true, wrongCount: 0 });
    expect(score.misread.some(Boolean)).toBe(false);
  });
  it('separates misread gates from gates that inherited a wrong input', async () => {
    const run = await runMultiplication(circuit, 15, 15, strategyById('baseline'), DEFAULT_PARAMS, { ...CALM, mismatchUs: 60 }, 1);
    const score = scoreRun(circuit, 15, 15, run);
    expect(score.productCorrect).toBe(false);
    // The first divergence has correct inputs, so it must be a misread; later ones need not be.
    expect(score.misread[score.wrong.indexOf(true)]).toBe(true);
    expect(score.wrong.some((wrong, i) => wrong && !score.misread[i])).toBe(true);
    // A 47.5° error at 2.2 kHz leaks through cancellation only: every misread is an XOR of two ones.
    for (const [i, record] of run.records.entries()) if (score.misread[i]) expect([record.gate.type, ...record.inputs]).toEqual(['XOR', 1, 1]);
  });
});
