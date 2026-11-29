// A run seen as blocks of sound: one microphone capture each, with the gates decoded from it.
import type { Bit, GateType } from '../../engine/acoustic';
import type { Trace } from '../../engine/circuit';
import { digitalReference } from '../../engine/reference';
import type { MultiplierRun } from '../../shared/runStore';
import type { BlockFlag } from './overlay';

export interface GateReading {
  id: string;
  type: GateType;
  wires: string[];
  inputs: Bit[];
  // The bit decoded from the sound, or null when the capture was unusable.
  output: Bit | null;
  // What a digital circuit would give. For annotation only.
  reference: Bit | null;
  frequency: number;
  // Fitted carrier amplitude in units of one speaker, and the threshold it was compared with.
  amplitude: number | null;
  threshold: number | null;
}

export interface CaptureBlock {
  key: string;
  label: string;
  gates: GateReading[];
  // Microphone samples in units of one speaker; null when nothing usable was captured.
  samples: Float32Array | null;
  sampleRate: number;
  flag: BlockFlag;
}

export function flagFor(gates: GateReading[], hasSamples: boolean): BlockFlag {
  if (!hasSamples || gates.some(gate => gate.output === null)) return 'invalid';
  return gates.some(gate => gate.reference !== null && gate.output !== gate.reference) ? 'diverged' : 'ok';
}

// Normalised copies of captures, remembered so a growing run only processes its new traces.
const normalised = new WeakMap<Float32Array, { scale: number; samples: Float32Array | null }>();

// Physical captures are raw microphone samples; dividing by the calibration scale puts them
// in the same units as a simulated capture. A capture containing NaN (a failed microphone)
// has no usable samples.
function normalise(microphone: Float32Array, scale: number): Float32Array | null {
  const cached = normalised.get(microphone);
  if (cached && cached.scale === scale) return cached.samples;
  let samples: Float32Array | null = null;
  if (microphone.length && microphone.every(Number.isFinite)) {
    samples = scale === 1 ? microphone : microphone.map(sample => sample / scale);
  }
  normalised.set(microphone, { scale, samples });
  return samples;
}

function readingOf(trace: Trace, reference: Record<string, Bit | null>): GateReading {
  const { gate, capture } = trace;
  const measured = capture?.measurement.valid ? capture.measurement.amplitude : null;
  return {
    id: gate.id, type: gate.type, wires: gate.inputs, inputs: trace.inputs, output: trace.output,
    reference: reference[gate.id] ?? null,
    frequency: capture?.config.frequency ?? 0,
    amplitude: measured !== null && Number.isFinite(measured) ? measured : null,
    threshold: capture?.threshold ?? null,
  };
}

// Lays a multiplier run out in time order. Gates that shared one capture (a multi-carrier
// batch) form one block; otherwise each gate is its own block.
export function blocksOfRun(run: Pick<MultiplierRun, 'circuit' | 'traces' | 'a' | 'b'>): CaptureBlock[] {
  const reference = digitalReference(run.circuit, run.a, run.b).values;
  const blocks: CaptureBlock[] = [];
  let openBatch: number | undefined;
  for (const trace of run.traces) {
    const reading = readingOf(trace, reference);
    const last = blocks[blocks.length - 1];
    if (trace.batch !== undefined && trace.batch === openBatch && last) {
      last.gates.push(reading);
      last.label = `#${trace.batch} ×${last.gates.length}`;
      last.flag = flagFor(last.gates, last.samples !== null);
      continue;
    }
    openBatch = trace.batch;
    const { capture } = trace;
    const scale = capture?.calibrationScale && Number.isFinite(capture.calibrationScale) && capture.calibrationScale > 0
      ? capture.calibrationScale : 1;
    const samples = capture && capture.valid ? normalise(capture.microphone, scale) : null;
    blocks.push({
      key: trace.gate.id, label: trace.gate.id, gates: [reading], samples,
      sampleRate: capture?.config.sampleRate ?? 48000,
      flag: flagFor([reading], samples !== null),
    });
  }
  return blocks;
}

export const carriersOf = (blocks: CaptureBlock[]) =>
  [...new Set(blocks.flatMap(block => block.gates.map(gate => gate.frequency)).filter(frequency => frequency > 0))].sort((a, b) => a - b);
