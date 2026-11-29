import { describe, expect, it } from 'vitest';
import { idealConfig, SimulatedAcousticBackend } from '../../engine/acoustic';
import { buildMultiplier, executeCircuit, readOutput } from '../../engine/circuit';
import { buildConstellation, defaultLocalRun, leftSpeakerDirection, runLocalMultiplier, type RunSource } from './constellation';
import { polar, wrapDegrees } from './phasor';
import { quietRoom, syntheticPhysicalRun } from './testSupport';

const backend = new SimulatedAcousticBackend();

async function simulatedRun(a: number, b: number, config = idealConfig, overrides = {}): Promise<RunSource> {
  const circuit = buildMultiplier();
  const { trace } = await executeCircuit(circuit, a, b, config, backend, overrides);
  return { circuit, traces: trace, a, b, physical: false };
}

const nearestLevel = (amplitude: number) => Math.abs(amplitude - Math.round(amplitude));

describe('constellation of a simulated run', () => {
  it('puts every gate on the 0, 1 or 2 level and none on the wrong side', async () => {
    const run = await simulatedRun(13, 11);
    const constellation = buildConstellation(run);
    expect(constellation.points).toHaveLength(run.circuit.gates.length);
    expect(constellation).toMatchObject({ reference: 'carrier', wrong: 0, misread: 0, unplotted: 0 });
    for (const point of constellation.points) {
      expect(nearestLevel(point.amplitude)).toBeLessThan(1e-5);
      expect(point.amplitude > point.threshold ? 1 : 0).toBe(point.output);
    }
  });

  it('plots the simulation against the carrier itself', async () => {
    const { points } = buildConstellation(await simulatedRun(13, 11));
    const leftOnly = points.filter(point => point.inputs[0] === 1 && point.inputs[1] === 0);
    const xorRightOnly = points.filter(point => point.type === 'XOR' && point.inputs[0] === 0 && point.inputs[1] === 1);
    expect(leftOnly.length).toBeGreaterThan(0);
    expect(xorRightOnly.length).toBeGreaterThan(0);
    for (const point of leftOnly) expect(point.phaseDeg).toBeCloseTo(0, 3);
    for (const point of xorRightOnly) expect(Math.abs(point.phaseDeg)).toBeCloseTo(180, 3);
  });

  it('separates the gate that misread from the gates that inherited its error', async () => {
    const constellation = buildConstellation(await simulatedRun(13, 11, idealConfig, { 'p02.and1': { phase: 180 } }));
    const misread = constellation.points.filter(point => point.misread);
    expect(misread.map(point => point.id)).toEqual(['p02.and1']);
    expect(misread[0]).toMatchObject({ wrong: true, output: 0, expected: 1 });
    expect(constellation.wrong).toBeGreaterThan(1);
    expect(misread[0].amplitude).toBeLessThan(0.01);
  });

  it('leaves out gates whose capture cannot be fitted', async () => {
    const run = await simulatedRun(13, 11, { ...idealConfig, microphoneFailed: true });
    expect(buildConstellation(run)).toMatchObject({ points: [], unplotted: run.traces.length, wrong: 0 });
  });

  it('handles a run with no traces yet', () => {
    const run: RunSource = { circuit: buildMultiplier(), traces: [], a: 3, b: 5, physical: false };
    expect(buildConstellation(run)).toMatchObject({ points: [], unplotted: 0, maxAmplitude: 0 });
  });
});

describe('constellation of a physical run', () => {
  it('normalises by the calibration scale', () => {
    const run = syntheticPhysicalRun(13, 11);
    const constellation = buildConstellation(run);
    expect(constellation.points).toHaveLength(run.circuit.gates.length);
    expect(constellation.wrong).toBe(0);
    for (const point of constellation.points) {
      expect(nearestLevel(point.amplitude)).toBeLessThan(1e-3);
      expect(point.amplitude).toBeCloseTo(run.traces[point.index].capture!.measurement.amplitude, 4);
      expect(point.frequency).toBe(2200);
    }
    expect(constellation.maxAmplitude).toBeCloseTo(2, 3);
  });

  // The remaining cases use a 3-bit multiplier: decoding 200 ms captures is slow in a test.
  it('measures angles from the left speaker heard alone, whatever the path delay', () => {
    for (const leftPathDeg of [97, 340]) {
      // Keep the speakers aligned: the right path plus its drive phase equals the left path.
      const room = { ...quietRoom, leftPathDeg, rightPathDeg: leftPathDeg - quietRoom.constructivePhaseDeg };
      const constellation = buildConstellation(syntheticPhysicalRun(5, 3, room, 3));
      expect(constellation.reference).toBe('left-only');
      const xorRightOnly = constellation.points.filter(point => point.type === 'XOR' && point.inputs[0] === 0 && point.inputs[1] === 1);
      expect(xorRightOnly.length).toBeGreaterThan(0);
      for (const point of constellation.points.filter(candidate => candidate.amplitude > 0.5)) {
        expect(Math.abs(wrapDegrees(point.phaseDeg - (xorRightOnly.includes(point) ? 180 : 0)))).toBeLessThan(0.01);
      }
    }
  });

  it('shows a misaligned right speaker as an angle off the left one', () => {
    const constellation = buildConstellation(syntheticPhysicalRun(5, 3, { ...quietRoom, rightPathDeg: quietRoom.rightPathDeg + 40 }, 3));
    const rightOnlyAnd = constellation.points.filter(point => point.type === 'AND' && point.inputs[0] === 0 && point.inputs[1] === 1);
    expect(rightOnlyAnd.length).toBeGreaterThan(0);
    for (const point of rightOnlyAnd) expect(point.phaseDeg).toBeCloseTo(40, 2);
    const bothOnAnd = constellation.points.filter(point => point.type === 'AND' && point.inputs[0] === 1 && point.inputs[1] === 1);
    expect(bothOnAnd.length).toBeGreaterThan(0);
    for (const point of bothOnAnd) expect(point.amplitude).toBeCloseTo(2 * Math.cos(20 * Math.PI / 180), 3);
  });

  it('flags gates that a speaker 100° out of sync pushed across a threshold', () => {
    const constellation = buildConstellation(syntheticPhysicalRun(5, 3, { ...quietRoom, rightPathDeg: quietRoom.rightPathDeg + 100 }, 3));
    // AND(1,1) now sums to 2·cos(50°) ≈ 1.29, under its 1.5 threshold.
    expect(constellation.points.find(point => point.id === 'p00.and1')).toMatchObject({ misread: true, wrong: true, output: 0 });
    expect(constellation.misread).toBeGreaterThan(0);
    expect(constellation.wrong).toBeGreaterThanOrEqual(constellation.misread);
  });

  it('falls back to gates with both speakers on when none played the left alone', () => {
    // The partial products of 7 × 7 all have both inputs high.
    const run = syntheticPhysicalRun(7, 7, quietRoom, 3);
    const constellation = buildConstellation({ ...run, traces: run.traces.slice(0, 9) });
    expect(constellation.reference).toBe('both-on');
    expect(constellation.points).toHaveLength(9);
    for (const point of constellation.points) expect(Math.abs(point.phaseDeg)).toBeLessThan(0.01);
  });

  it('gives each carrier of a multi-carrier run its own zero angle', () => {
    const aligned = (frequency: number, leftPathDeg: number) =>
      syntheticPhysicalRun(5, 3, { ...quietRoom, frequency, leftPathDeg, rightPathDeg: leftPathDeg - quietRoom.constructivePhaseDeg }, 3);
    const low = aligned(2200, 211); const high = aligned(2640, 40);
    const mixed = { ...low, traces: low.traces.map((trace, index) => index % 2 ? high.traces[index] : trace) };
    const constellation = buildConstellation(mixed);
    expect(new Set(constellation.points.map(point => point.frequency))).toEqual(new Set([2200, 2640]));
    expect(constellation.reference).not.toBe('none');
    for (const point of constellation.points.filter(candidate => candidate.amplitude > 0.5)) {
      const xorRightOnly = point.type === 'XOR' && point.inputs[0] === 0;
      expect(Math.abs(wrapDegrees(point.phaseDeg - (xorRightOnly ? 180 : 0)))).toBeLessThan(0.01);
    }
  });

  it('reports no reference when everything is silent', () => {
    expect(buildConstellation(syntheticPhysicalRun(0, 0, quietRoom, 3)).reference).toBe('none');
  });
});

describe('leftSpeakerDirection', () => {
  it('prefers left-only gates, then both-on, then right-only', () => {
    const leftOnly = { type: 'AND' as const, inputs: [1, 0] as (0 | 1)[], phasor: polar(1, 50), amplitude: 1 };
    const bothOn = { type: 'OR' as const, inputs: [1, 1] as (0 | 1)[], phasor: polar(2, 80), amplitude: 2 };
    const xorRight = { type: 'XOR' as const, inputs: [0, 1] as (0 | 1)[], phasor: polar(1, -70), amplitude: 1 };
    expect(leftSpeakerDirection([bothOn, leftOnly, xorRight])).toMatchObject({ reference: 'left-only' });
    expect(leftSpeakerDirection([bothOn, leftOnly, xorRight]).degrees).toBeCloseTo(50, 6);
    expect(leftSpeakerDirection([bothOn, xorRight]).degrees).toBeCloseTo(80, 6);
    // XOR drives the right speaker half a cycle late, so its direction is turned back.
    expect(leftSpeakerDirection([xorRight])).toMatchObject({ reference: 'right-only' });
    expect(leftSpeakerDirection([xorRight]).degrees).toBeCloseTo(110, 6);
  });

  it('ignores captures too quiet to have a direction', () => {
    const faint = { type: 'AND' as const, inputs: [1, 0] as (0 | 1)[], phasor: polar(0.05, 10), amplitude: 0.05 };
    expect(leftSpeakerDirection([faint])).toEqual({ degrees: 0, reference: 'none' });
  });
});

describe('runLocalMultiplier', () => {
  it('multiplies correctly when nothing is out of sync', async () => {
    const run = await runLocalMultiplier({ phase: 0, spread: 0, noise: 0, seed: 1 }, backend);
    expect(run.traces).toHaveLength(run.circuit.gates.length);
    expect(run.physical).toBe(false);
    const values = Object.fromEntries(run.traces.map(trace => [trace.gate.id, trace.output]));
    expect(readOutput(run.circuit, { ...values, zero: 0 })).toBe(143);
    expect(buildConstellation(run).wrong).toBe(0);
  });

  it('spreads the gates around the rings with the default disturbance', async () => {
    const constellation = buildConstellation(await runLocalMultiplier(defaultLocalRun, backend));
    const angles = constellation.points.filter(point => point.amplitude > 0.5 && point.inputs[0] === 0).map(point => point.phaseDeg);
    expect(Math.max(...angles) - Math.min(...angles)).toBeGreaterThan(10);
    expect(constellation.points.length).toBeGreaterThan(40);
  });

  it('is reproducible for a seed and changes with it', async () => {
    const first = buildConstellation(await runLocalMultiplier(defaultLocalRun, backend));
    const again = buildConstellation(await runLocalMultiplier(defaultLocalRun, backend));
    const other = buildConstellation(await runLocalMultiplier({ ...defaultLocalRun, seed: 8 }, backend));
    expect(again.points.map(point => point.i)).toEqual(first.points.map(point => point.i));
    expect(other.points.map(point => point.i)).not.toEqual(first.points.map(point => point.i));
  });
});
