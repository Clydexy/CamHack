import { describe, expect, it } from 'vitest';
import { buildMultiplier } from '../../engine/circuit';
import { compareWithReference } from './annotate';
import { applyEvent, beginPhysicalRun, decodedGates, gateResultFromEvent } from './physical';
import { productSoFar } from './product';
import { scheduleSong } from './schedule';
import { songById } from './songs';
// Everything tools/feature_melody.py printed for 13 × 11, Jingle Bells, in a drifting synthetic room:
//   python3 -B tools/feature_melody.py --simulate --params '{"a":13,"b":11,"width":4,"song":"jingle","drift":3e-6}' --output <dir>
import transcript from './hardware.fixture.json';

const circuit = buildMultiplier(4);
const schedule = scheduleSong(circuit, songById('jingle'), { wholeBeats: true });

// As printed by tools/feature_melody.py --simulate for 13 × 11.
const gateEvent = (index: number, inputs: number[], output: number, amplitude: number) => ({
  event: 'gate', index, gate: schedule.gates[index].gate.id, type: schedule.gates[index].gate.type, inputs, output,
  note: schedule.gates[index].note, frequency: schedule.gates[index].frequency, normalized_amplitude: amplitude,
  threshold: schedule.gates[index].gate.type === 'AND' ? 1.5 : 0.5,
});

describe('hardware events', () => {
  it('maps a gate event to the roll', () => {
    const result = gateResultFromEvent(gateEvent(0, [1, 1], 1, 1.98), schedule.gates[0])!;
    expect(result).toMatchObject({ inputs: [1, 1], left: 1, right: 1, rightPhase: 0, amplitude: 1.98, threshold: 1.5, output: 1 });
  });
  it('rejects events for another gate or with malformed fields', () => {
    expect(gateResultFromEvent(gateEvent(1, [1, 1], 1, 2), schedule.gates[0])).toBeNull();
    expect(gateResultFromEvent({ ...gateEvent(0, [1, 1], 1, 2), output: 'yes' }, schedule.gates[0])).toBeNull();
    expect(gateResultFromEvent({ ...gateEvent(0, [1, 1], 1, 2), inputs: [1, 2] }, schedule.gates[0])).toBeNull();
  });
  it('follows a run from calibration to completion', () => {
    let run = beginPhysicalRun(circuit, schedule, 13, 11);
    expect(run.status).toBe('calibrating');
    run = applyEvent(run, { event: 'calibrating' });
    run = applyEvent(run, { event: 'calibrated', notes: [{ note: 'E6', frequency: 1320, scale: 0.02, constructive_phase_deg: 105 }] });
    expect(run.status).toBe('playing');
    expect(run.notes).toEqual([{ note: 'E6', frequency: 1320, scale: 0.02, phase: 105 }]);
    run = applyEvent(run, gateEvent(0, [1, 1], 1, 1.97));
    run = applyEvent(run, { event: 'pilot', segment: 12, notes: [{ note: 'E6', frequency: 1320, scale: 0.021, constructive_phase_deg: 120 }] });
    expect(run.notes).toEqual([{ note: 'E6', frequency: 1320, scale: 0.021, phase: 120 }]);
    run = applyEvent(run, gateEvent(1, [0, 1], 0, 0.99));
    expect(decodedGates(run)).toBe(2);
    expect(run.pilots).toBe(1);
    expect(productSoFar(circuit, schedule, run.results, order => order < decodedGates(run)).value).toBeNull();
    run = applyEvent(run, { event: 'complete', product: 143 });
    expect(run.status).toBe('complete');
    expect(run.product).toBe(143);
  });
  it('flags a hardware bit that differs from the reference', () => {
    let run = beginPhysicalRun(circuit, schedule, 13, 11);
    run = applyEvent(run, gateEvent(0, [1, 1], 0, 1.2));   // 13 × 11: a0 AND b0 should be 1
    const verdict = compareWithReference(circuit, 13, 11, schedule, run.results.map(result => result?.output));
    expect(verdict.wrong[0]).toBe(true);
    expect(verdict.wrongCount).toBe(1);
    expect(verdict.wrong.slice(1).every(flag => !flag)).toBe(true);
  });
});

describe('productSoFar', () => {
  it('shows only the output bits the playhead has reached', () => {
    const results = schedule.gates.map(() => ({ inputs: [], left: 0, right: 0, rightPhase: 0, amplitude: 0, threshold: 0.5, output: 1 as const, bassShift: null }));
    expect(productSoFar(circuit, schedule, results, () => false)).toEqual({ value: null, bits: '········' });
    expect(productSoFar(circuit, schedule, results, order => order === 0).bits).toBe('·······1');
    expect(productSoFar(circuit, schedule, results, () => true)).toEqual({ value: 255, bits: '11111111' });
  });
});

describe('a real runner transcript', () => {
  const replay = () => transcript.reduce((run, event) => applyEvent(run, event), beginPhysicalRun(circuit, schedule, 13, 11));
  it('is understood from the first event to the last', () => {
    const run = replay();
    expect(run.status).toBe('complete');
    expect(run.product).toBe(143);
    expect(decodedGates(run)).toBe(64);
    expect(run.notes.map(note => note.note)).toEqual(['C6', 'D6', 'E6', 'F6', 'G6']);
    expect(run.pilots).toBe(transcript.filter(event => event.event === 'pilot').length);
    expect(run.pilots).toBeGreaterThan(0);
  });
  it('plays the same note for each gate as the tab schedules', () => {
    const gates = transcript.filter(event => event.event === 'gate');
    expect(gates).toHaveLength(64);
    gates.forEach((event, order) => {
      expect(event.gate).toBe(schedule.gates[order].gate.id);
      expect(event.frequency).toBe(schedule.gates[order].frequency);
    });
  });
  it('agrees with the reference and reads out the product', () => {
    const run = replay();
    const verdict = compareWithReference(circuit, 13, 11, schedule, run.results.map(result => result?.output));
    expect(verdict.wrongCount).toBe(0);
    expect(productSoFar(circuit, schedule, run.results, () => true).value).toBe(143);
  });
});
