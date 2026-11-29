import { describe, expect, it } from 'vitest';
import type { ToolEvent } from '../../shared/bridge';
import { hardwareEvent, idleHardwareRun, runnerParams } from './hardware';
import { DEFAULT_PARAMS } from './model';

// Lines printed by `tools/feature_robustness.py --simulate` (drift, no pilots, three spares), shortened.
const lines = [
  '{"event": "calibrating", "segments": 81, "seconds": 41.472}',
  '{"event": "calibrated", "segment": 13, "scale": 0.0276, "left": 0.028, "right": 0.0272, "measured_phase_deg": 172.8, "constructive_phase_deg": 180}',
  '{"event": "gate", "gate": "p00.and1", "type": "AND", "number": 1, "inputs": [1, 1], "output": 1, "amplitudes": [1.9997], "evidence": 1.9997, "threshold": 1.5, "threshold_margin": 0.4997, "doubtful": false, "attempts": 1, "last_segment": 14}',
  '{"event": "retry", "gate": "fa3_0.xor1", "attempt": 1, "amplitude": 0.3138, "spares_left": 2}',
  '{"event": "gate", "gate": "fa3_0.xor1", "type": "XOR", "number": 26, "inputs": [1, 1], "output": 0, "amplitudes": [0.3138, 0.3273, 0.341], "evidence": 0.3138, "threshold": 0.5, "threshold_margin": 0.1862, "doubtful": true, "attempts": 3, "last_segment": 41}',
  '{"event": "pilot", "segment": 44, "scale": 0.0276, "left": 0.028, "right": 0.0272, "measured_phase_deg": 190.1, "constructive_phase_deg": 195}',
  '{"event": "complete", "simulated": true, "operands": [13, 11], "binary": "11111111", "decimal": 255, "digital_reference": 143, "matches_reference": false, "gate_divergences": [{"gate": "ha4_2.xor1", "expected": 0, "decoded": 1}], "retries_used": 3, "retried_gates": 2, "spare_segments": 3, "spares_unused": 0, "gates_left_doubtful": 6, "segments_scheduled": 81, "segments_used": 81, "seconds_scheduled": 41.472, "seconds_used": 41.472}',
];

describe('hardware run state', () => {
  it('follows the runner’s events to a result', () => {
    const states = lines.map(line => JSON.parse(line) as ToolEvent)
      .reduce((history, event) => [...history, hardwareEvent(history[history.length - 1], event)], [idleHardwareRun]);
    expect(states[1]).toMatchObject({ phase: 'calibrating', scheduledSeconds: 41.472, gates: [] });
    expect(states[2]).toMatchObject({ phase: 'running', constructivePhase: 180 });
    expect(states[4]).toBe(states[3]);
    expect(states[5].gates).toEqual([
      { id: 'p00.and1', output: 1, attempts: 1, doubtful: false },
      { id: 'fa3_0.xor1', output: 0, attempts: 3, doubtful: true },
    ]);
    expect(states[6]).toMatchObject({ pilots: 1, constructivePhase: 195 });
    expect(states[7]).toMatchObject({ phase: 'complete', result: {
      product: 255, reference: 143, matches: false, divergences: ['ha4_2.xor1'], retries: 3, spares: 3, sparesUnused: 0, secondsUsed: 41.472,
    } });
  });
  it('starts afresh when a new run begins', () => {
    const finished = { ...idleHardwareRun, phase: 'complete' as const, pilots: 4, gates: [{ id: 'p00.and1', output: 1, attempts: 1, doubtful: false }] };
    expect(hardwareEvent(finished, { event: 'calibrating', seconds: 55.296 })).toEqual({ ...idleHardwareRun, phase: 'calibrating', scheduledSeconds: 55.296 });
  });
  it('sends the tab’s strategy settings under the runner’s parameter names', () => {
    expect(runnerParams(13, 11, DEFAULT_PARAMS)).toEqual({
      a: 13, b: 11, margin: 0.35, max_retries: 2, combine: 'strongest', recalibrate_every: 8, pilot_blend: 0.4,
    });
  });
});
