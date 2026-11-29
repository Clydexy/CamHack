// The acoustic run: every bit here is decided from sampled, superposed tones.
// Nothing in this file knows the right answer; comparison lives in annotate.ts.
import {
  decode, encode, estimateAmplitude, idealConfig, SimulatedAcousticBackend, thresholdFor,
  type AcousticBackend, type AcousticConfig, type Bit,
} from '../../engine/acoustic';
import { evaluateGate, inputValues, readOutput, type Circuit } from '../../engine/circuit';
import { gridWindow } from '../../shared/music';
import type { Schedule, ScheduledGate, Slot } from './schedule';
import type { SongNote } from './songs';

// Bass amplitude per speaker, against 1.0 for a gate tone.
export const BASS_LEVEL = 0.25;

export interface RunSettings {
  a: number; b: number;
  phase: number;   // constant right-channel phase error, degrees
  jitter: number;  // random phase error per capture, ± degrees
  // Accompaniment, looped over the run. null leaves the speakers to the gates.
  bass: readonly SongNote[] | null;
  seed?: number;
}

export interface GateResult {
  inputs: Bit[];
  left: number; right: number;  // tone amplitude on each speaker, 0 or 1
  rightPhase: number;           // radians; π makes the speakers cancel
  amplitude: number;            // fitted carrier amplitude at the microphone
  threshold: number;
  output: Bit | null;
  // |amplitude with the bass playing − amplitude without it|; null when there is no bass.
  bassShift: number | null;
}

export interface AcousticRun {
  circuit: Circuit;
  schedule: Schedule;
  settings: RunSettings;
  results: GateResult[];        // parallel to schedule.gates
  product: number | null;
  captures: number;
  maxBassShift: number | null;
}

export interface RunControl { cancelled: () => boolean; breathe: () => Promise<void> }

// Yields to the event loop once `budget` ms of work has piled up, so a long run never freezes the page.
// A message channel is used because timers are throttled in background tabs.
export function pacer(budget = 8): () => Promise<void> {
  let last = performance.now();
  return async () => {
    if (performance.now() - last < budget) return;
    await new Promise<void>(resolve => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => { channel.port1.close(); resolve(); };
      channel.port2.postMessage(null);
    });
    last = performance.now();
  };
}

// The backend draws a capture's jitter from the first value of its generator, which barely
// changes between neighbouring seeds. Hashing gives every capture an unrelated one.
export function captureSeed(base: number, slot: number): number {
  let hash = (base + Math.imul(slot + 1, 0x9e3779b9)) | 0;
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return (hash ^ (hash >>> 16)) >>> 0;
}

const unpaced: RunControl = { cancelled: () => false, breathe: async () => undefined };

export function bassAt(bass: readonly SongNote[], beat: number): SongNote {
  const length = bass.reduce((sum, note) => sum + note.beats, 0);
  let remaining = ((beat % length) + length) % length;
  for (const note of bass) {
    if (remaining < note.beats - 1e-9) return note;
    remaining -= note.beats;
  }
  return bass[bass.length - 1];
}

// Plays a bass tone on both speakers underneath whatever the gate transmits.
class AccompaniedBackend implements AcousticBackend {
  constructor(private inner: AcousticBackend, private frequency: number) {}
  calibrate() { return this.inner.calibrate(); }
  transmit(left: Float32Array, right: Float32Array, config: AcousticConfig) {
    const bass = encode(BASS_LEVEL, { ...config, frequency: this.frequency });
    const withBass = (samples: Float32Array) => samples.map((sample, i) => sample + bass[i]);
    return this.inner.transmit(withBass(left), withBass(right), config);
  }
}

type SpeakerDrive = Pick<GateResult, 'inputs' | 'left' | 'right' | 'rightPhase'>;

// Bit 0 is silence and bit 1 a unit tone: A on the left speaker, B on the right.
function speakerDrive(entry: ScheduledGate, inputs: Bit[]): SpeakerDrive {
  const inverted = entry.gate.type === 'XOR' || entry.gate.type === 'NOT';
  return { inputs, left: inputs[0], right: entry.gate.type === 'NOT' ? 1 : inputs[1], rightPhase: inverted ? Math.PI : 0 };
}

const unheard = (entry: ScheduledGate): GateResult =>
  ({ inputs: [], left: 0, right: 0, rightPhase: 0, amplitude: NaN, threshold: thresholdFor(entry.gate.type), output: null, bassShift: null });

// Song mode: the gate has the capture window to itself and is evaluated by the shared acousticGate.
async function soloCapture(entry: ScheduledGate, values: Record<string, Bit | null>, config: AcousticConfig,
  room: AcousticBackend, bass: SongNote | null): Promise<GateResult> {
  const backend = bass ? new AccompaniedBackend(room, bass.frequency) : room;
  const trace = await evaluateGate(entry.gate, values, config, backend);
  if (!trace.capture) return unheard(entry);
  const amplitude = trace.capture.measurement.amplitude;
  let bassShift: number | null = null;
  if (bass) {
    const dry = await evaluateGate(entry.gate, values, config, room);
    bassShift = Math.abs(amplitude - (dry.capture?.measurement.amplitude ?? NaN));
  }
  return { ...speakerDrive(entry, trace.inputs), amplitude, threshold: trace.capture.threshold, output: trace.output, bassShift };
}

// Chord mode: every gate of the batch transmits on its own carrier into the same window.
// The microphone signal is their sum; each carrier is then fitted on that one signal.
async function sharedCapture(entries: ScheduledGate[], values: Record<string, Bit | null>, base: AcousticConfig,
  room: AcousticBackend, bass: SongNote | null): Promise<GateResult[]> {
  const microphone = new Float32Array(base.sampleCount);
  const hear = async (left: Float32Array, right: Float32Array, config: AcousticConfig) => {
    const capture = await room.transmit(left, right, config);
    for (let i = 0; i < microphone.length; i++) microphone[i] += capture.microphone[i];
  };
  const drives: (SpeakerDrive | null)[] = [];
  for (const entry of entries) {
    const inputs = entry.gate.inputs.map(id => values[id]);
    if (inputs.some(bit => bit == null)) { drives.push(null); continue; }
    const drive = speakerDrive(entry, inputs as Bit[]);
    const config = { ...base, frequency: entry.frequency };
    await hear(encode(drive.left, config), encode(drive.right, config, drive.rightPhase), config);
    drives.push(drive);
  }
  const fit = () => entries.map(entry => estimateAmplitude(microphone, { frequency: entry.frequency, sampleRate: base.sampleRate }));
  const dry = bass ? fit() : null;
  if (bass) {
    const config = { ...base, frequency: bass.frequency };
    const tone = encode(BASS_LEVEL, config);
    await hear(tone, tone, config);
  }
  const measured = fit();
  return entries.map((entry, lane) => {
    const drive = drives[lane];
    if (!drive) return unheard(entry);
    const threshold = thresholdFor(entry.gate.type);
    return { ...drive, amplitude: measured[lane].amplitude, threshold, output: decode(measured[lane], threshold),
      bassShift: dry ? Math.abs(measured[lane].amplitude - dry[lane].amplitude) : null };
  });
}

// Evaluates the whole schedule slot by slot; a decoded bit becomes the input of later gates.
// Resolves to null if `control.cancelled()` turns true part-way.
export async function performRun(circuit: Circuit, schedule: Schedule, settings: RunSettings,
  control: RunControl = unpaced): Promise<AcousticRun | null> {
  const room = new SimulatedAcousticBackend();
  const values = inputValues(settings.a, settings.b, circuit.outputs.length / 2);
  const results: GateResult[] = [];
  const captureConfig = (slot: Slot): AcousticConfig => ({
    ...idealConfig, sampleCount: gridWindow(idealConfig.sampleRate), phase: settings.phase, jitter: settings.jitter,
    seed: captureSeed(settings.seed ?? idealConfig.seed, slot.index),
  });
  for (const slot of schedule.slots) {
    if (control.cancelled()) return null;
    const entries = slot.gates.map(order => schedule.gates[order]);
    const bass = settings.bass ? bassAt(settings.bass, slot.start) : null;
    const config = captureConfig(slot);
    const captured = schedule.mode === 'song'
      ? [await soloCapture(entries[0], values, { ...config, frequency: entries[0].frequency }, room, bass)]
      : await sharedCapture(entries, values, config, room, bass);
    captured.forEach((result, lane) => { values[entries[lane].gate.id] = result.output; results.push(result); });
    await control.breathe();
  }
  const shifts = results.flatMap(result => result.bassShift === null ? [] : [result.bassShift]);
  return {
    circuit, schedule, settings, results, product: readOutput(circuit, values), captures: schedule.slots.length,
    maxBassShift: shifts.length ? Math.max(...shifts) : null,
  };
}
