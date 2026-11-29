import { describe, expect, it } from 'vitest';
import { idealConfig, SimulatedAcousticBackend } from '../../engine/acoustic';
import { buildMultiplier, executeCircuit } from '../../engine/circuit';
import { capturePilot, phaseErrorOf } from './inference';
import { training } from './model';
import { classifierAccuracy, cliffMidpoints, crossing, insertPoint, multiplierCorrectness, randomProducts, spreadSeed, SWEEP_AXIS } from './sweep';
import { testset } from './testset';

const backend = new SimulatedAcousticBackend();
const circuit = buildMultiplier(4);
const products = randomProducts();

describe('sweep helpers', () => {
  it('sweeps 0° to 180°', () => expect([SWEEP_AXIS[0], SWEEP_AXIS.at(-1)]).toEqual([0, 180]));

  it('interpolates the first fall through 50%', () => {
    expect(crossing([{ x: 0, y: 1 }, { x: 10, y: 0.8 }, { x: 20, y: 0.2 }, { x: 30, y: 0.6 }])).toBeCloseTo(15, 9);
    expect(crossing([{ x: 0, y: 1 }, { x: 10, y: 0.6 }])).toBeNull();
  });

  it('bisects only the segments that jump', () => {
    const curve = [{ x: 0, y: 1 }, { x: 5, y: 0.95 }, { x: 10, y: 0.6 }, { x: 15, y: 0.6 }];
    expect(cliffMidpoints(curve)).toEqual([7.5]);
    expect(cliffMidpoints(insertPoint(curve, { x: 7.5, y: 0.6 }))).toEqual([6.25]);
    expect(cliffMidpoints([{ x: 0, y: 1 }, { x: 0.3, y: 0 }])).toEqual([]);
  });

  it('draws 4-bit operands and well separated seeds', () => {
    expect(products).toHaveLength(100);
    expect(products.every(([a, b]) => a >= 0 && a < 16 && b >= 0 && b < 16)).toBe(true);
    expect(new Set(products.map(([a]) => a)).size).toBeGreaterThan(10);
    expect(new Set(Array.from({ length: 300 }, (_, i) => spreadSeed(i))).size).toBe(300);
  });
});

describe('thesis measurement', () => {
  it('starts from the classifier test accuracy and a faultless multiplier', async () => {
    const pilot = await capturePilot(backend);
    expect(await classifierAccuracy('phase', 0, testset, pilot, backend)).toBeCloseTo(training.testAccuracy, 4);
    expect(await multiplierCorrectness('phase', 0, products, circuit, backend)).toBe(1);
  });

  it('breaks the multiplier in steps where XOR and then AND cross their thresholds', async () => {
    const at = (phase: number) => multiplierCorrectness('phase', phase, products, circuit, backend);
    // XOR(1,1) reads 2·sin(φ/2) against 0.5, AND(1,1) reads 2·cos(φ/2) against 1.5.
    const xorLimit = 2 * Math.asin(0.25) * 180 / Math.PI; const andLimit = 2 * Math.acos(0.75) * 180 / Math.PI;
    expect(await at(xorLimit - 0.5)).toBe(1);
    const afterXor = await at(xorLimit + 0.5);
    expect(afterXor).toBeLessThan(0.8);
    expect(await at(andLimit - 0.5)).toBe(afterXor);
    const afterAnd = await at(andLimit + 0.5);
    expect(afterAnd).toBeLessThan(0.25);
    // Past the AND limit only products that are zero survive.
    expect(afterAnd).toBe(products.filter(([a, b]) => a * b === 0).length / products.length);
  });

  it('makes wrong products arbitrarily wrong: 3 × 3 reads 15 once XOR has failed', async () => {
    expect((await executeCircuit(circuit, 3, 3, { ...idealConfig, phase: 30 }, backend)).result).toBe(15);
  });

  it('gives the gates of one product nearly the same jitter draw', () => {
    // executeCircuit seeds gate g with seed + g; the caption of the jitter sweep relies on this.
    for (const product of [0, 17, 63]) {
      const draws = circuit.gates.map((_, gate) => Math.abs(phaseErrorOf({ phase: 0, jitter: 1, seed: spreadSeed(product) + gate })));
      expect(Math.max(...draws) - Math.min(...draws)).toBeLessThan(0.06);
    }
  });

  it('degrades the classifier gradually with a per-carrier phase error', async () => {
    const pilot = await capturePilot(backend);
    const accuracy: number[] = [];
    for (const phase of [0, 30, 60, 90, 120, 180]) accuracy.push(await classifierAccuracy('phase', phase, testset, pilot, backend));
    for (let i = 1; i < accuracy.length; i++) expect(accuracy[i]).toBeLessThanOrEqual(accuracy[i - 1]);
    expect(accuracy[0] - accuracy[1]).toBeLessThan(0.05);
    expect(accuracy[2]).toBeGreaterThan(0.8);
    expect(accuracy[3]).toBeGreaterThan(0.5);
    expect(accuracy[5]).toBeLessThan(0.2);
  });

  it('is harsher on the classifier as a time shift, which grows with carrier frequency', async () => {
    const pilot = await capturePilot(backend);
    expect(await classifierAccuracy('skew', 60, testset, pilot, backend))
      .toBeLessThan(await classifierAccuracy('phase', 60, testset, pilot, backend) - 0.3);
  });

  it('averages over the draws under jitter', async () => {
    const pilot = await capturePilot(backend);
    const fixed = await classifierAccuracy('phase', 120, testset, pilot, backend);
    const jittered = await classifierAccuracy('jitter', 120, testset, pilot, backend);
    expect(jittered).toBeGreaterThan(fixed + 0.2);
    expect(await multiplierCorrectness('jitter', 120, products, circuit, backend))
      .toBeGreaterThan(await multiplierCorrectness('phase', 120, products, circuit, backend));
  });
});
