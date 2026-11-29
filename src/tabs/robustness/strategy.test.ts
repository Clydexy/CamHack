import { describe, expect, it } from 'vitest';
import { idealConfig, SimulatedAcousticBackend } from '../../engine/acoustic';
import { buildMultiplier, executeCircuit } from '../../engine/circuit';
import { gridWindow } from '../../shared/music';
import { CALM, CARRIERS, DEFAULT_PARAMS, delayToDegrees, STRATEGIES, strategyById, type Disturbance, type StrategyId, type StrategyParams } from './model';
import { mixSeed } from './random';
import { scoreRun } from './score';
import { runMultiplication } from './strategy';

const circuit = buildMultiplier();
const run = (id: StrategyId, a: number, b: number, disturbance: Disturbance, seed = 1, params: StrategyParams = DEFAULT_PARAMS, sampleCount?: number) =>
  runMultiplication(circuit, a, b, strategyById(id), params, disturbance, seed, sampleCount);

/** Wrong products and wrong gates of a strategy over a fixed set of seeded multiplications. */
async function tally(id: StrategyId, disturbance: Disturbance, trials: number, params: StrategyParams = DEFAULT_PARAMS) {
  let wrongProducts = 0, wrongGates = 0, captures = 0;
  for (let trial = 0; trial < trials; trial++) {
    const a = (trial * 7 + 3) % 16, b = (trial * 11 + 5) % 16;
    const result = await run(id, a, b, disturbance, mixSeed(21, trial), params);
    const score = scoreRun(circuit, a, b, result);
    wrongProducts += score.productCorrect ? 0 : 1;
    wrongGates += score.wrongCount;
    captures += result.captures;
  }
  return { wrongProducts, wrongGates, captures };
}

describe('a calm room', () => {
  it('multiplies all 256 operand pairs with the baseline', async () => {
    for (let a = 0; a < 16; a++) for (let b = 0; b < 16; b++) expect((await run('baseline', a, b, CALM)).product, `${a} × ${b}`).toBe(a * b);
  });
  it('multiplies correctly with every strategy', async () => {
    for (const strategy of STRATEGIES) for (const [a, b] of [[13, 11], [15, 15], [0, 9], [7, 8], [10, 5]]) {
      expect((await run(strategy.id, a, b, CALM)).product, `${strategy.id} ${a} × ${b}`).toBe(a * b);
    }
  });
  it('decides every gate as the engine’s own executor does', async () => {
    const engine = await executeCircuit(circuit, 13, 11, idealConfig, new SimulatedAcousticBackend());
    const mine = await run('baseline', 13, 11, CALM);
    expect(mine.records.map(record => record.output)).toEqual(engine.trace.map(entry => entry.output));
    expect(mine.records.every(record => record.attempts === 1)).toBe(true);
  });
  it('spends one capture per gate, plus the pilots when there are any', async () => {
    const { pilotEvery, pilotStartPairs } = DEFAULT_PARAMS;
    const pilotCaptures = 2 * pilotStartPairs + 2 * (Math.ceil(64 / pilotEvery) - 1);
    for (const strategy of STRATEGIES) {
      const result = await run(strategy.id, 13, 11, CALM);
      expect(result.captures, strategy.id).toBe(64 + (strategy.pilot ? pilotCaptures : 0));
      expect(result.records.every(record => record.carriers.length === (strategy.diversity ? 3 : 1))).toBe(true);
    }
  });
});

describe('bits come from the captured waves', () => {
  // Half a cycle of mismatch at 2.2 kHz makes every in-phase pair cancel instead of add.
  const halfCycle: Disturbance = { ...CALM, mismatchUs: 1e6 / 2200 / 2 };
  it('reads every partial product as 0 when the speakers cancel', async () => {
    const result = await run('baseline', 15, 15, halfCycle);
    expect(result.records.slice(0, 16).every(record => record.output === 0)).toBe(true);
    expect(result.product).toBe(0);
  });
  it('recovers once pilots measure the offset and turn the right speaker back', async () => {
    const result = await run('pilot', 15, 15, halfCycle);
    expect(result.product).toBe(225);
    expect(Math.abs(result.pilots[0].compensationDeg[0])).toBeCloseTo(180, 0);
  });
  it('gives the same decisions in the hardware’s 200 ms window when there is no noise', async () => {
    const disturbance: Disturbance = { ...CALM, jitterDeg: 35, driftDegPerMin: 90, mismatchUs: 20 };
    for (const id of ['baseline', 'all'] as StrategyId[]) {
      const fast = await run(id, 13, 11, disturbance, 6);
      const slow = await run(id, 13, 11, disturbance, 6, DEFAULT_PARAMS, gridWindow());
      expect(slow.records.map(record => record.output)).toEqual(fast.records.map(record => record.output));
      expect(slow.captures).toBe(fast.captures);
    }
  });
});

describe('retry', () => {
  const jitter: Disturbance = { ...CALM, jitterDeg: 40 };
  it('captures again only while the evidence is inside the margin, at most k times', async () => {
    const result = await run('retry', 15, 15, jitter, 3);
    const { retryMargin, maxRetries } = DEFAULT_PARAMS;
    expect(result.captures).toBeGreaterThan(64);
    for (const record of result.records) {
      const [carrier] = record.carriers;
      expect(record.attempts).toBeLessThanOrEqual(1 + maxRetries);
      expect(carrier.amplitudes).toHaveLength(record.attempts);
      const firstMargin = Math.abs(carrier.amplitudes[0] - record.threshold);
      expect(record.attempts > 1).toBe(firstMargin < retryMargin);
      if (record.attempts < 1 + maxRetries) expect(carrier.confident).toBe(true);
    }
  });
  it('keeps the capture with the strongest interference', async () => {
    const result = await run('retry', 15, 15, jitter, 3);
    for (const record of result.records.filter(item => item.attempts > 1)) {
      const { amplitudes, combined } = record.carriers[0];
      expect(combined).toBe(record.gate.type === 'XOR' ? Math.min(...amplitudes) : Math.max(...amplitudes));
    }
  });
  it('averages instead when asked to', async () => {
    const result = await run('retry', 15, 15, jitter, 3, { ...DEFAULT_PARAMS, retryCombine: 'mean' });
    const retried = result.records.filter(item => item.attempts > 1);
    expect(retried.length).toBeGreaterThan(0);
    for (const { carriers: [carrier] } of retried) {
      expect(carrier.combined).toBeCloseTo(carrier.amplitudes.reduce((total, amplitude) => total + amplitude, 0) / carrier.amplitudes.length, 9);
    }
  });
  it('first hears exactly what the baseline hears', async () => {
    const baseline = await run('baseline', 9, 6, jitter, 3);
    const retry = await run('retry', 9, 6, jitter, 3);
    // Until the two runs first disagree they are given the same captures.
    const split = baseline.records.findIndex((record, i) => record.output !== retry.records[i].output);
    const shared = split < 0 ? 64 : split + 1;
    for (let i = 0; i < shared; i++) expect(retry.records[i].carriers[0].amplitudes[0]).toBe(baseline.records[i].carriers[0].amplitudes[0]);
  });
  it('cuts the errors that phase jitter causes', async () => {
    const baseline = await tally('baseline', jitter, 60);
    const retry = await tally('retry', jitter, 60);
    expect(baseline.wrongGates).toBeGreaterThan(20);
    expect(retry.wrongGates).toBeLessThan(baseline.wrongGates / 2);
    expect(retry.wrongProducts).toBeLessThan(baseline.wrongProducts);
  });
  it('does nothing for a fixed mismatch, which every capture shares', async () => {
    const mismatch: Disturbance = { ...CALM, mismatchUs: 60 };
    expect((await tally('retry', mismatch, 30)).wrongProducts).toBe((await tally('baseline', mismatch, 30)).wrongProducts);
  });
});

describe('frequency diversity', () => {
  it('outvotes a carrier that the others contradict', async () => {
    const result = await run('diversity', 15, 15, { ...CALM, jitterDeg: 40 }, 3);
    const split = result.records.filter(record => new Set(record.carriers.map(carrier => carrier.decision)).size > 1);
    expect(split.length).toBeGreaterThan(0);
    for (const record of split) {
      const ones = record.carriers.filter(carrier => carrier.decision === 1).length;
      expect(record.output).toBe(ones >= 2 ? 1 : 0);
    }
  });
  it('reduces wrong gates when each carrier has its own jitter', async () => {
    const jitter: Disturbance = { ...CALM, jitterDeg: 35, jitterModel: 'independent' };
    const baseline = await tally('baseline', jitter, 60);
    const diversity = await tally('diversity', jitter, 60);
    expect(baseline.wrongGates).toBeGreaterThan(20);
    expect(diversity.wrongGates).toBeLessThan(baseline.wrongGates * 0.8);
    expect(diversity.captures).toBe(baseline.captures);
  });
  it('changes nothing when the jitter is a common time shift', async () => {
    // The carriers then fail in order of frequency, so the vote is the middle carrier: the baseline's.
    const jitter: Disturbance = { ...CALM, jitterDeg: 50, jitterModel: 'common' };
    for (const [a, b] of [[15, 15], [13, 11], [7, 9]]) {
      const baseline = await run('baseline', a, b, jitter, 8);
      const diversity = await run('diversity', a, b, jitter, 8);
      expect(diversity.records.map(record => record.output)).toEqual(baseline.records.map(record => record.output));
    }
  });
});

describe('pilot recalibration', () => {
  it('measures the phase each carrier needs', async () => {
    const result = await run('diversity+pilot', 13, 11, { ...CALM, mismatchUs: 100 });
    const [first] = result.pilots;
    expect(first.beforeGate).toBe(0);
    CARRIERS.forEach((frequency, k) => expect(first.compensationDeg[k]).toBeCloseTo(delayToDegrees(100, frequency), 0));
    expect(result.product).toBe(143);
  });
  it('removes a fixed mismatch that breaks every uncalibrated strategy', async () => {
    const mismatch: Disturbance = { ...CALM, mismatchUs: 100 };
    const baseline = await tally('baseline', mismatch, 30);
    expect(baseline.wrongProducts).toBeGreaterThan(5);
    expect((await tally('retry+diversity', mismatch, 30)).wrongProducts).toBe(baseline.wrongProducts);
    expect((await tally('pilot', mismatch, 30)).wrongProducts).toBe(0);
  });
  it('follows a drift that the baseline cannot', async () => {
    const drift: Disturbance = { ...CALM, driftDegPerMin: 120 };
    expect((await tally('baseline', drift, 40)).wrongProducts).toBeGreaterThan(8);
    expect((await tally('pilot', drift, 40)).wrongProducts).toBe(0);
    const pilots = (await run('pilot', 13, 11, drift)).pilots.map(pilot => pilot.compensationDeg[0]);
    expect(pilots).toHaveLength(8);
    for (let i = 1; i < pilots.length; i++) expect(pilots[i]).toBeGreaterThan(pilots[i - 1]);
  });
  it('is hurt by jitter when each pilot replaces the estimate, and less so when blended', async () => {
    const jitter: Disturbance = { ...CALM, jitterDeg: 30 };
    const baseline = await tally('baseline', jitter, 60);
    const replace = await tally('pilot', jitter, 60, { ...DEFAULT_PARAMS, pilotBlend: 1 });
    const blended = await tally('pilot', jitter, 60, { ...DEFAULT_PARAMS, pilotBlend: 0.3 });
    expect(replace.wrongGates).toBeGreaterThan(baseline.wrongGates);
    expect(blended.wrongGates).toBeLessThan(replace.wrongGates);
  });
});

describe('all three together', () => {
  it('beats the baseline and each technique alone under jitter with drift', async () => {
    const mixed: Disturbance = { jitterDeg: 35, jitterModel: 'independent', mismatchUs: 0, driftDegPerMin: 90, noise: 0.5 };
    const results = Object.fromEntries(await Promise.all((['baseline', 'retry', 'diversity', 'pilot', 'all'] as StrategyId[])
      .map(async id => [id, await tally(id, mixed, 60)] as const)));
    expect(results.baseline.wrongProducts).toBeGreaterThan(10);
    expect(results.all.wrongProducts).toBeLessThan(results.baseline.wrongProducts / 4);
    for (const id of ['retry', 'diversity', 'pilot']) expect(results.all.wrongProducts).toBeLessThan(results[id].wrongProducts);
  });
});
