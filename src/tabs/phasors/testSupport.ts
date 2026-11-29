// Test-only: synthesises the events the hardware runner streams, so the physical
// paths of this tab can be exercised without a speaker or a microphone.
import { thresholdFor, type Bit } from '../../engine/acoustic';
import { buildMultiplier, inputValues, type Trace } from '../../engine/circuit';
import { toPhysicalTrace } from '../../physical';
import type { RunSource } from './constellation';
import { fitPhasor, toRadians } from './phasor';

const RATE = 48000;
const WINDOW = RATE / 5;

export interface SyntheticRoom {
  frequency: number;
  /** Phase each speaker's tone has picked up by the time the microphone hears it, degrees. */
  leftPathDeg: number;
  rightPathDeg: number;
  /** Right-speaker phase the runner settled on for gates that add; XOR uses this plus 180°. */
  constructivePhaseDeg: number;
  /** Amplitude of one speaker at the microphone, which is also the calibration scale. */
  heardLevel: number;
}

export const quietRoom: SyntheticRoom = {
  frequency: 2200, leftPathDeg: 211, rightPathDeg: 136, constructivePhaseDeg: 75, heardLevel: 0.0123,
};

function base64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  let binary = '';
  for (let start = 0; start < bytes.length; start += 4096) binary += String.fromCharCode(...bytes.subarray(start, start + 4096));
  return btoa(binary);
}

const tone = (amplitude: number, frequency: number, phaseDeg: number) =>
  Float32Array.from({ length: WINDOW }, (_, n) => amplitude * Math.sin(2 * Math.PI * frequency * n / RATE + toRadians(phaseDeg)));

/** Runs the multiplier wiring the way tools/run_physical_multiplier.py does, against a made-up room. */
export function syntheticPhysicalRun(a: number, b: number, room: SyntheticRoom = quietRoom, width = 4): RunSource {
  const circuit = buildMultiplier(width);
  const values = inputValues(a, b, width);
  const leftLevel = 0.035; const rightLevel = 0.05;
  const traces: Trace[] = circuit.gates.map((gate, index) => {
    const inputs = gate.inputs.map(wire => values[wire]) as Bit[];
    const speakerPhase = (room.constructivePhaseDeg + (gate.type === 'XOR' ? 180 : 0)) % 360;
    const left = tone(inputs[0] * leftLevel, room.frequency, 0);
    const right = tone(inputs[1] * rightLevel, room.frequency, speakerPhase);
    const heardLeft = tone(inputs[0] * room.heardLevel, room.frequency, room.leftPathDeg);
    const heardRight = tone(inputs[1] * room.heardLevel, room.frequency, speakerPhase + room.rightPathDeg);
    const microphone = heardLeft.map((sample, n) => sample + heardRight[n]);
    const normalised = fitPhasor(microphone, { frequency: room.frequency, sampleRate: RATE }).amplitude / room.heardLevel;
    const threshold = thresholdFor(gate.type);
    const output = (normalised > threshold ? 1 : 0) as Bit;
    values[gate.id] = output;
    return toPhysicalTrace({
      event: 'gate', gate: gate.id, batch: index + 1, left_level: leftLevel, right_level: rightLevel, inputs, output,
      timestamp: index, normalized_amplitude: normalised, calibration_scale: room.heardLevel, threshold,
      speaker_phase_deg: speakerPhase, sample_rate: RATE, frequency: room.frequency,
      left: base64(left), right: base64(right), microphone: base64(microphone),
    }, gate);
  });
  return { circuit, traces, a, b, physical: true };
}
