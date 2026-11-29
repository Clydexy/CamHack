// A synthetic performance: the stereo audio a multi-pitch run of the multiplier would play,
// rendered offline (never played) and decoded from its own samples. Each gate takes the next
// note of a pentatonic scale, so the computation becomes a tune.
import { thresholdFor, type Bit } from '../../engine/acoustic';
import { buildMultiplier, inputValues, readOutput, type Circuit, type Gate } from '../../engine/circuit';
import { digitalReference } from '../../engine/reference';
import { renderTones } from '../../shared/audio';
import { gridWindow, pentatonic } from '../../shared/music';
import { flagFor, type CaptureBlock, type GateReading } from './blocks';
import { goertzel } from './goertzel';
import { runToEnd } from './slices';

export interface PerformanceOptions { width?: number; gateMs?: number; root?: string; notes?: number; sampleRate?: number }

export interface SyntheticPerformance {
  circuit: Circuit;
  a: number;
  b: number;
  // Product read from the decoded output wires, and the arithmetic answer for comparison.
  product: number | null;
  expected: number;
  carriers: number[];
  // Mono mix (left + right) of the whole run, one gate after another.
  audio: Float32Array;
  sampleRate: number;
  samplesPerGate: number;
  blocks: CaptureBlock[];
}

// The gate's two speaker signals, encoded as the engine does: bit 0 is silence, bit 1 a unit
// sine, and the right speaker is inverted for XOR and NOT.
function gateTone(gate: Gate, inputs: Bit[], frequency: number) {
  const inverted = gate.type === 'XOR' || gate.type === 'NOT';
  return { frequency, left: inputs[0], right: gate.type === 'NOT' ? 1 : inputs[1], rightPhase: inverted ? Math.PI : 0 };
}

// Renders and decodes the run one gate per step, so a caller can spread the work over several
// tasks. Each step yields the number of gates done so far.
export function* performGates(a: number, b: number, options: PerformanceOptions = {}): Generator<number, SyntheticPerformance> {
  const { width = 4, gateMs = 250, root = 'C6', notes = 10, sampleRate = 48000 } = options;
  const circuit = buildMultiplier(width);
  const carriers = pentatonic(root, notes);
  const samplesPerGate = Math.round(gateMs / 1000 * sampleRate);
  // Carriers sit on the 5 Hz grid, so the middle 200 ms holds whole cycles of each and skips
  // the fade at either end of the note.
  const window = Math.min(gridWindow(sampleRate), samplesPerGate);
  const windowStart = Math.floor((samplesPerGate - window) / 2);
  const audio = new Float32Array(circuit.gates.length * samplesPerGate);
  const values = inputValues(a, b, width);
  const reference = digitalReference(circuit, a, b).values;
  const blocks: CaptureBlock[] = [];

  for (const [index, gate] of circuit.gates.entries()) {
    const frequency = carriers[index % carriers.length];
    const samples = audio.subarray(index * samplesPerGate, (index + 1) * samplesPerGate);
    const inputs = gate.inputs.map(wire => values[wire]);
    let reading: GateReading = {
      id: gate.id, type: gate.type, wires: gate.inputs, inputs: [], output: null,
      reference: reference[gate.id] ?? null, frequency, amplitude: null, threshold: thresholdFor(gate.type),
    };
    if (inputs.every(bit => bit !== null)) {
      const [left, right] = renderTones([gateTone(gate, inputs as Bit[], frequency)], gateMs, sampleRate);
      for (let i = 0; i < samples.length; i++) samples[i] = left[i] + right[i];
      // The bit comes from the mixed samples alone: project onto the carrier, then threshold.
      const { amplitude } = goertzel(samples, frequency, sampleRate, windowStart, window);
      reading = { ...reading, inputs: inputs as Bit[], amplitude, output: amplitude > thresholdFor(gate.type) ? 1 : 0 };
    }
    values[gate.id] = reading.output;
    blocks.push({ key: gate.id, label: gate.id, gates: [reading], samples, sampleRate, flag: flagFor([reading], true) });
    yield blocks.length;
  }

  return { circuit, a, b, product: readOutput(circuit, values), expected: a * b, carriers, audio, sampleRate, samplesPerGate, blocks };
}

export const renderPerformance = (a: number, b: number, options: PerformanceOptions = {}) => runToEnd(performGates(a, b, options));
