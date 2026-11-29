import { describe, expect, it } from 'vitest';
import { acousticGate, idealConfig, SimulatedAcousticBackend } from '../../engine/acoustic';
import { mixSeed } from './gateLab';
import {
  defaultDrift, phaseTolerance, PILOT_PHASE_STEP, planGates, roomPhasePath, runDrift, slotsNeeded, type DriftSettings,
} from './driftModel';

const backend = new SimulatedAcousticBackend();
const still: DriftSettings = { ...defaultDrift, gates: 60, linearRate: 0, randomWalk: 0, noise: 0 };

describe('roomPhasePath', () => {
  it('starts in sync and drifts at the linear rate', () => {
    const path = roomPhasePath(101, { linearRate: 0.5, randomWalk: 0, seed: 1 });
    expect(path[0]).toBe(0);
    expect(path[100]).toBeCloseTo(50, 9);
  });

  it('random-walks with about the requested step', () => {
    const path = roomPhasePath(4001, { linearRate: 0, randomWalk: 2, seed: 5 });
    const steps = Array.from({ length: 4000 }, (_, n) => path[n + 1] - path[n]);
    const mean = steps.reduce((total, step) => total + step, 0) / steps.length;
    const deviation = Math.sqrt(steps.reduce((total, step) => total + (step - mean) ** 2, 0) / steps.length);
    expect(Math.abs(mean)).toBeLessThan(0.15);
    expect(deviation).toBeGreaterThan(1.8);
    expect(deviation).toBeLessThan(2.2);
  });

  it('is the same path for the same seed', () => {
    const settings = { linearRate: 0.1, randomWalk: 1, seed: 9 };
    expect(Array.from(roomPhasePath(50, settings))).toEqual(Array.from(roomPhasePath(50, settings)));
    expect(Array.from(roomPhasePath(50, { ...settings, seed: 10 }))).not.toEqual(Array.from(roomPhasePath(50, settings)));
  });
});

describe('planGates', () => {
  it('uses one gate type, or a mix of the multiplier\'s three', () => {
    expect(planGates({ gates: 50, mix: 'XOR', seed: 1 }).every(gate => gate.type === 'XOR' && gate.inputs.length === 2)).toBe(true);
    expect(planGates({ gates: 50, mix: 'NOT', seed: 1 }).every(gate => gate.inputs.length === 1)).toBe(true);
    expect(new Set(planGates({ gates: 200, mix: 'MIXED', seed: 1 }).map(gate => gate.type))).toEqual(new Set(['AND', 'XOR', 'OR']));
  });

  it('covers every input combination', () => {
    const combinations = new Set(planGates({ gates: 200, mix: 'AND', seed: 4 }).map(gate => gate.inputs.join('')));
    expect(combinations).toEqual(new Set(['00', '01', '10', '11']));
  });
});

describe('slotsNeeded', () => {
  it('counts the opening calibration and a pilot pair before every Nth gate', () => {
    expect(slotsNeeded(16, 0)).toBe(18);
    expect(slotsNeeded(16, 8)).toBe(20);
    expect(slotsNeeded(17, 8)).toBe(23);
    expect(slotsNeeded(0, 8)).toBe(2);
  });
});

describe('runDrift', () => {
  it('reads every gate right in a still room, with or without pilots', async () => {
    for (const mix of ['XOR', 'AND', 'OR', 'NOT', 'MIXED'] as const) {
      for (const pilotEvery of [0, 8]) {
        const run = (await runDrift({ ...still, mix }, pilotEvery, backend))!;
        expect(run.gates).toHaveLength(60);
        expect(run.misreads).toBe(0);
        expect(run.slots).toBe(slotsNeeded(60, pilotEvery));
        expect(run.pilots).toHaveLength(pilotEvery ? 8 : 1);
      }
    }
  });

  it('matches acousticGate sample for sample when nothing needs compensating', async () => {
    const settings = { ...still, mix: 'MIXED' as const, noise: 0.3 };
    const run = (await runDrift(settings, 0, backend))!;
    expect(run.pilots[0].speakerPhase).toBe(0);
    for (const gate of run.gates.slice(0, 20)) {
      const config = { ...idealConfig, noise: 0.3, phase: 0, seed: mixSeed(settings.seed, 10 + gate.slot) };
      const direct = await acousticGate(gate.type, gate.inputs, config, backend);
      expect(gate.amplitude * run.pilots[0].scale).toBeCloseTo(direct.measurement.amplitude, 9);
    }
  });

  it('misreads once an untracked drift passes the gate\'s tolerance', async () => {
    const run = (await runDrift({ ...still, gates: 120, linearRate: 1 }, 0, backend))!;
    const tolerance = phaseTolerance('XOR');
    for (const gate of run.gates) {
      const cancelling = gate.inputs[0] === 1 && gate.inputs[1] === 1;
      // Only XOR(1,1) depends on the phase; allow a degree for the backend's interpolation.
      if (!cancelling) expect(gate.misread).toBe(false);
      else if (Math.abs(gate.residual) < tolerance - 1.5) expect(gate.misread).toBe(false);
      else if (Math.abs(gate.residual) > tolerance + 1.5) expect(gate.misread).toBe(true);
    }
    expect(run.misreads).toBeGreaterThan(10);
  });

  it('pilots hold the residual to the compensation step plus the drift between pilots', async () => {
    const settings = { ...still, gates: 300, linearRate: 0.5 };
    const tracked = (await runDrift(settings, 8, backend))!;
    const untracked = (await runDrift(settings, 0, backend))!;
    expect(untracked.misreads).toBeGreaterThan(30);
    expect(tracked.misreads).toBe(0);
    // Half a step of rounding, then eight gates of drift before the next pilot.
    const worst = Math.max(...tracked.gates.map(gate => Math.abs(gate.residual)));
    expect(worst).toBeLessThanOrEqual(PILOT_PHASE_STEP / 2 + 0.5 * 9 + 0.5);
    expect(tracked.pilots.length).toBe(1 + Math.floor(299 / 8));
    expect(tracked.slots).toBe(untracked.slots + 2 * Math.floor(299 / 8));
  });

  it('both arms see the same room at the same time', async () => {
    const settings = { ...defaultDrift, gates: 80 };
    const tracked = (await runDrift(settings, 8, backend))!;
    const untracked = (await runDrift(settings, 0, backend))!;
    const room = roomPhasePath(slotsNeeded(80, 1), settings);
    for (const gate of [...tracked.gates, ...untracked.gates]) expect(gate.roomPhase).toBe(room[gate.slot]);
    expect(tracked.gates.map(gate => gate.inputs)).toEqual(untracked.gates.map(gate => gate.inputs));
  });

  it('pauses between chunks and stops when cancelled', async () => {
    let pauses = 0;
    const run = await runDrift({ ...still, gates: 100 }, 0, backend, { chunk: 25, pause: async () => { pauses++; } });
    expect(run!.gates).toHaveLength(100);
    expect(pauses).toBe(3);
    expect(await runDrift({ ...still, gates: 100 }, 0, backend, { chunk: 25, cancelled: () => true })).toBeNull();
  });
});

describe('phaseTolerance', () => {
  it('is where two unit arrows cross each threshold', () => {
    expect(phaseTolerance('XOR')).toBeCloseTo(28.96, 2);
    expect(phaseTolerance('NOT')).toBeCloseTo(28.96, 2);
    expect(phaseTolerance('MIXED')).toBeCloseTo(28.96, 2);
    expect(phaseTolerance('AND')).toBeCloseTo(82.82, 2);
    expect(phaseTolerance('OR')).toBeCloseTo(151.04, 2);
  });
});
