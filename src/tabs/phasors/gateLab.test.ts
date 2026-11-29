import { describe, expect, it } from 'vitest';
import { seededRandom, SimulatedAcousticBackend, type Bit } from '../../engine/acoustic';
import {
  configFor, defaultSettings, findFlips, GATE_TYPES, inputCombinations, mixSeed, readGate, readTruthTable, sweepPhase, truthTable,
} from './gateLab';
import { addPhasors, amplitudeOf } from './phasor';

const backend = new SimulatedAcousticBackend();

describe('readGate', () => {
  it('reads every gate correctly when the speakers are in sync', async () => {
    for (const type of GATE_TYPES) {
      const readings = await readTruthTable(type, configFor(defaultSettings), backend);
      expect(readings).toHaveLength(type === 'NOT' ? 2 : 4);
      for (const reading of readings) {
        expect(reading.output).toBe(truthTable(type, reading.inputs));
        expect(reading.correct).toBe(true);
        expect(reading.threshold).toBe(type === 'AND' ? 1.5 : 0.5);
      }
    }
  });

  it('draws arrows from the capture, so gains and phase error show up in them', async () => {
    const reading = await readGate('AND', [1, 1], configFor({ ...defaultSettings, phase: 90, leftGain: 0.5, rightGain: 1.2 }), backend);
    expect(reading.left.amplitude).toBeCloseTo(0.5, 5);
    expect(reading.left.phaseDeg).toBeCloseTo(0, 3);
    expect(reading.right.amplitude).toBeCloseTo(1.2, 2);
    expect(reading.right.phaseDeg).toBeCloseTo(90, 1);
    expect(reading.sum.amplitude).toBeCloseTo(amplitudeOf(addPhasors(reading.left, reading.right)), 5);
    expect(reading.output).toBe(0);
    expect(reading.correct).toBe(false);
  });

  it('a silent speaker has a zero-length arrow', async () => {
    const reading = await readGate('OR', [0, 1], configFor(defaultSettings), backend);
    expect(reading.left.amplitude).toBe(0);
    expect(reading.right.amplitude).toBeCloseTo(1, 5);
    expect(reading.output).toBe(1);
  });

  it('reports a failed microphone as no bit at all', async () => {
    const reading = await readGate('AND', [1, 1], { ...configFor(defaultSettings), microphoneFailed: true }, backend);
    expect(reading.output).toBeNull();
    expect(reading.sum.valid).toBe(false);
    expect(reading.correct).toBe(false);
  });
});

describe('sweepPhase', () => {
  // Two unit arrows θ apart sum to 2·cos(θ/2); 180° apart to start with, 2·sin(θ/2).
  const cases: { type: 'AND' | 'OR' | 'XOR'; first: number }[] = [
    { type: 'AND', first: 2 * Math.acos(0.75) * 180 / Math.PI },
    { type: 'OR', first: 2 * Math.acos(0.25) * 180 / Math.PI },
    { type: 'XOR', first: 2 * Math.asin(0.25) * 180 / Math.PI },
  ];
  for (const { type, first } of cases) {
    it(`${type}(1,1) flips where the sum crosses its threshold`, async () => {
      const points = (await sweepPhase(type, [1, 1], defaultSettings, backend))!;
      expect(points).toHaveLength(361);
      const flips = findFlips(points);
      expect(flips).toHaveLength(2);
      // The backend's interpolated delay shortens the right arrow by up to 0.5%,
      // which can move a crossing by one whole-degree step.
      expect(Math.abs(flips[0].phase - first)).toBeLessThan(1.5);
      expect(Math.abs(flips[1].phase - (360 - first))).toBeLessThan(1.5);
      expect(flips[0].from).toBe(flips[1].to);
    });
  }

  it('never flips when the right speaker is silent', async () => {
    const points = (await sweepPhase('AND', [1, 0], defaultSettings, backend))!;
    expect(findFlips(points)).toEqual([]);
    expect(points.every(point => Math.abs(point.sum.amplitude - 1) < 1e-5)).toBe(true);
  });

  it('NOT(1) cancels only while the reference stays half a cycle away', async () => {
    const flips = findFlips((await sweepPhase('NOT', [1], defaultSettings, backend))!);
    expect(flips.map(flip => flip.phase)).toEqual([30, 331]);
    expect(flips[0]).toMatchObject({ from: 0, to: 1 });
  });

  it('unbalanced speakers cannot cancel at any phase', async () => {
    const points = (await sweepPhase('XOR', [1, 1], { ...defaultSettings, rightGain: 0.4 }, backend))!;
    expect(points.every(point => point.output === 1)).toBe(true);
  });

  it('yields between chunks and can be abandoned', async () => {
    let pauses = 0;
    const points = await sweepPhase('OR', [1, 1], defaultSettings, backend, { pause: async () => { pauses++; } });
    expect(points).toHaveLength(361);
    expect(pauses).toBe(4);
    expect(await sweepPhase('OR', [1, 1], defaultSettings, backend, { cancelled: () => true })).toBeNull();
  });

  it('takes an independent capture at every step', async () => {
    const noisy = (await sweepPhase('AND', [1, 0], { ...defaultSettings, noise: 0.5 }, backend))!;
    const amplitudes = new Set(noisy.map(point => point.sum.amplitude.toFixed(6)));
    expect(amplitudes.size).toBeGreaterThan(300);
  });
});

describe('mixSeed', () => {
  it('gives neighbouring captures unrelated jitter', () => {
    const firstDraw = (seed: number) => seededRandom(seed)();
    // Unmixed neighbours start almost identically, which is why the seeds are scrambled.
    expect(Math.abs(firstDraw(11) - firstDraw(10))).toBeLessThan(0.001);
    const draws = Array.from({ length: 200 }, (_, n) => firstDraw(mixSeed(7, n)));
    const steps = draws.slice(1).map((draw, n) => Math.abs(draw - draws[n]));
    expect(steps.reduce((total, step) => total + step, 0) / steps.length).toBeGreaterThan(0.2);
    expect(new Set(draws.map(draw => Math.floor(draw * 4))).size).toBe(4);
  });

  it('is deterministic', () => {
    expect(mixSeed(3, 4)).toBe(mixSeed(3, 4));
    expect(mixSeed(3, 4)).not.toBe(mixSeed(3, 5));
  });
});

describe('inputCombinations', () => {
  it('lists two rows for NOT and four otherwise', () => {
    expect(inputCombinations('NOT')).toEqual([[0], [1]]);
    expect(inputCombinations('XOR').map(inputs => truthTable('XOR', inputs as Bit[]))).toEqual([0, 1, 1, 0]);
  });
});
