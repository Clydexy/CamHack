import { describe, expect, it } from 'vitest';
import { calibrationsFromTraces, driftRecord, parseCalibrations } from './calibrations';
import { syntheticPhysicalRun } from './testSupport';

// The shape tools/run_physical_multiplier.py writes into its final `complete` event.
const row = (segment: number, phase: number, scale: number) => ({
  segment, scale, left: scale * 0.97, right: scale * 1.03,
  constructive_phase_deg: phase, destructive_phase_deg: (phase + 180) % 360,
});
const summary = {
  event: 'complete', auto_phase: true, recalibrate_every: 8, carrier_hz: 2200,
  calibrations: [row(13, 330, 0.0121), row(23, 345, 0.0119), row(33, 0, 0.0124), row(43, 15, 0.0118)],
  skipped_pilots: [{ segment: 53, left: 0.0001, right: 0.012, noise_floor: 0.0001 }],
};

describe('parseCalibrations', () => {
  it('reads the runner\'s calibration list', () => {
    const calibrations = parseCalibrations(summary);
    expect(calibrations).toHaveLength(4);
    expect(calibrations[0]).toEqual({ position: 13, scale: 0.0121, constructivePhaseDeg: 330, left: 0.0121 * 0.97, right: 0.0121 * 1.03 });
  });

  it('survives a missing, malformed or partly broken list', () => {
    expect(parseCalibrations(undefined)).toEqual([]);
    expect(parseCalibrations({})).toEqual([]);
    expect(parseCalibrations({ calibrations: 'none' })).toEqual([]);
    const mixed = { calibrations: [null, { segment: 3 }, row(9, -30, 0.01), { ...row(5, 90, 0.01), scale: NaN }, row(4, 400, 0.02)] };
    expect(parseCalibrations(mixed).map(calibration => [calibration.position, calibration.constructivePhaseDeg])).toEqual([[4, 40], [9, 330]]);
  });
});

describe('driftRecord', () => {
  it('unwraps a phase that drifts through 360°', () => {
    const record = driftRecord({ physical: true, traces: [], summary })!;
    expect(record.source).toBe('reported');
    expect(record.unwrappedPhaseDeg).toEqual([330, 345, 360, 375]);
    expect(record).toMatchObject({ skippedPilots: [53], recalibrateEvery: 8, autoPhase: true });
  });

  it('is null for a simulated run or a run with nothing to report', () => {
    expect(driftRecord({ physical: false, traces: [], summary })).toBeNull();
    expect(driftRecord({ physical: true, traces: [] })).toBeNull();
  });

  it('falls back to the gates received so far while the run is still playing', () => {
    const run = syntheticPhysicalRun(5, 3, undefined, 3);
    const record = driftRecord({ physical: true, traces: run.traces })!;
    expect(record.source).toBe('trace');
    // The synthetic room never recalibrates: one calibration, with XOR's 180° removed.
    expect(record.calibrations).toEqual([{ position: 1, scale: 0.0123, constructivePhaseDeg: 75 }]);
    expect(record.recalibrateEvery).toBeNull();
  });
});

describe('calibrationsFromTraces', () => {
  it('reports a new calibration wherever the scale or phase changes between gates', () => {
    const run = syntheticPhysicalRun(5, 3, undefined, 3);
    const traces = run.traces.map((trace, index) => index < 10 ? trace : {
      ...trace, capture: { ...trace.capture!, calibrationScale: 0.02, config: { ...trace.capture!.config, phase: trace.capture!.config.phase + 15 } },
    });
    expect(calibrationsFromTraces(traces)).toEqual([
      { position: 1, scale: 0.0123, constructivePhaseDeg: 75 },
      { position: 11, scale: 0.02, constructivePhaseDeg: 90 },
    ]);
  });

  it('does not mistake a change of carrier for a recalibration', () => {
    const run = syntheticPhysicalRun(5, 3, undefined, 3);
    const twoCarriers = run.traces.map((trace, index) => index % 2 ? trace : {
      ...trace, capture: { ...trace.capture!, calibrationScale: 0.02, config: { ...trace.capture!.config, frequency: 2640 } },
    });
    expect(calibrationsFromTraces(twoCarriers)).toEqual([]);
    expect(driftRecord({ physical: true, traces: twoCarriers })).toBeNull();
  });

  it('ignores simulated captures, which carry no calibration scale', () => {
    const run = syntheticPhysicalRun(5, 3, undefined, 3);
    const stripped = run.traces.map(trace => ({ ...trace, capture: { ...trace.capture!, calibrationScale: undefined } }));
    expect(calibrationsFromTraces(stripped)).toEqual([]);
  });
});
