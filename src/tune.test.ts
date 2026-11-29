import { describe, expect, it } from 'vitest';
import { idealConfig, SimulatedAcousticBackend } from './engine/acoustic';
import { buildMultiplier, evaluateGate, inputValues, readOutput, type Trace } from './engine/circuit';
import { FIXED, gateTone, noteConfig, noteLevels, toMelodyTrace, tuneSchedule } from './tune';

const encode = (values: number[]) => btoa(String.fromCharCode(...new Uint8Array(new Float32Array(values).buffer)));

describe('tune', () => {
  const circuit = buildMultiplier(4);

  it('gives every gate a note of the song, or none for the fixed carrier', () => {
    expect(tuneSchedule(circuit, FIXED, false)).toBeNull();
    const schedule = tuneSchedule(circuit, 'jingle', false)!;
    expect(schedule.gates.map(entry => entry.gate.id)).toEqual(circuit.gates.map(gate => gate.id));
    expect(schedule.gates[0].note).toBe('E6');
    expect(tuneSchedule(circuit, 'jingle', true)!.gates.every(entry => Number.isInteger(entry.beats))).toBe(true);
  });

  it('captures whole cycles of every note', () => {
    for (const entry of tuneSchedule(circuit, 'ode', false)!.gates) {
      const config = noteConfig(idealConfig, entry.frequency);
      expect(Number.isInteger(config.frequency * config.sampleCount / config.sampleRate)).toBe(true);
    }
  });

  it('multiplies correctly with every gate on its own note', async () => {
    const backend = new SimulatedAcousticBackend();
    for (const [a, b] of [[13, 11], [15, 15], [0, 9], [7, 6]]) {
      const schedule = tuneSchedule(circuit, 'frere', false)!;
      const values = inputValues(a, b, 4);
      for (const [order, gate] of circuit.gates.entries()) {
        const trace = await evaluateGate(gate, values, noteConfig({ ...idealConfig, seed: order }, schedule.gates[order].frequency), backend);
        values[gate.id] = trace.output;
      }
      expect(readOutput(circuit, values)).toBe(a * b);
    }
  });

  it('plays input A left, B right, inverted for XOR, and rests on 0 0', () => {
    const xor = circuit.gates.find(gate => gate.type === 'XOR')!;
    const trace = (inputs: (0 | 1)[]): Trace => ({ gate: xor, inputs, capture: null, output: 0, timestamp: 0, status: 'completed' });
    expect(gateTone(trace([1, 1]), 1320)).toEqual({ frequency: 1320, left: 1, right: 1, rightPhase: Math.PI });
    expect(gateTone(trace([0, 0]), 1320)).toBeNull();
  });

  it('reads a hardware gate event into a trace', () => {
    const gate = circuit.gates[0];
    const microphone = Array.from({ length: 9600 }, (_, i) => 0.05 * Math.sin(2 * Math.PI * 1320 * i / 48000));
    const levels = noteLevels({ event: 'calibrated', notes: [{ frequency: 1320, left_level: 0.04, right_level: 0.05 }] });
    const trace = toMelodyTrace({
      event: 'gate', gate: gate.id, inputs: [1, 1], output: 1, frequency: 1320, normalized_amplitude: 2, threshold: 1.5,
      calibration_scale: 0.025, speaker_phase_deg: 300, microphone: encode(microphone), left: encode([0]), right: encode([0]),
    }, gate, levels);
    expect(trace.output).toBe(1);
    expect(trace.capture!.config).toMatchObject({ frequency: 1320, sampleCount: 9600, leftGain: 0.04, rightGain: 0.05, phase: 300 });
    expect(trace.capture!.measurement.amplitude).toBe(2);
    expect(() => toMelodyTrace({ event: 'gate', gate: gate.id }, gate, levels)).toThrow();
  });
});
