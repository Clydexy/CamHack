// Runs one multiplication through the simulated room under a strategy. Every bit is decided
// from fitted carrier amplitudes of sampled captures; no digital result enters this file.
import { thresholdFor, type Bit } from '../../engine/acoustic';
import { inputValues, readOutput, type Circuit, type Gate } from '../../engine/circuit';
import { CARRIERS, WINDOW, type Disturbance, type Strategy, type StrategyParams } from './model';
import { Room, type Drive } from './room';
import { encodeTone, fitPhasor, toneTable, type Phasor, type ToneTable } from './signal';

/** What one carrier contributed to a gate decision. */
export interface CarrierEvidence {
  frequency: number;
  /** Normalised amplitude of each capture of this gate, in order. */
  amplitudes: number[];
  /** The combined evidence the bit is decided from (see `combine`). */
  combined: number;
  decision: Bit;
  /** False when the combined evidence is still within the retry margin of the threshold. */
  confident: boolean;
}

export interface GateRecord {
  gate: Gate;
  inputs: Bit[];
  threshold: number;
  carriers: CarrierEvidence[];
  /** Captures spent on this gate: 1 plus the retries. */
  attempts: number;
  output: Bit;
  /** Set when pilots were measured just before this gate. */
  pilot?: PilotRecord;
}

export interface PilotRecord {
  beforeGate: number;
  /** Right-channel phase correction per carrier after this pilot, in degrees. */
  compensationDeg: number[];
  captures: number;
}

export interface RunResult {
  product: number;
  values: Record<string, Bit | null>;
  records: GateRecord[];
  pilots: PilotRecord[];
  /** Every capture of the run: gates, retries and pilots. */
  captures: number;
}

// Pilots below this fraction of a speaker's nominal level are ignored, as the hardware
// runner ignores pilots that fade into its noise floor.
const PILOT_FLOOR = 0.2;

const tables = new Map<string, ToneTable>();
function tableFor(frequency: number, sampleCount: number) {
  const key = `${frequency}/${sampleCount}`;
  let table = tables.get(key);
  if (!table) tables.set(key, table = toneTable(frequency, sampleCount));
  return table;
}

/** Per-carrier calibration: how to drive the right speaker and how to scale what comes back. */
interface Channel {
  table: ToneTable;
  /** Phase added to the right speaker so that it arrives in step with the left, in radians. */
  compensation: number;
  /** Amplitude of one speaker alone at the microphone. */
  scale: number;
}

export async function runMultiplication(
  circuit: Circuit, a: number, b: number, strategy: Strategy, params: StrategyParams,
  disturbance: Disturbance, seed: number, sampleCount = WINDOW,
): Promise<RunResult> {
  const room = new Room(disturbance, seed);
  const carriers = strategy.diversity ? CARRIERS : CARRIERS.slice(0, 1);
  const channels: Channel[] = carriers.map(frequency => ({ table: tableFor(frequency, sampleCount), compensation: 0, scale: 1 }));
  const values = inputValues(a, b, circuit.outputs.length / 2);
  const records: GateRecord[] = [];
  const pilots: PilotRecord[] = [];
  const maxAttempts = strategy.retry ? 1 + params.maxRetries : 1;

  for (const [index, gate] of circuit.gates.entries()) {
    let pilot: PilotRecord | undefined;
    if (strategy.pilot && index % params.pilotEvery === 0) {
      pilot = await recalibrate(room, channels, index, index === 0 ? params.pilotStartPairs : 1, index === 0 ? 1 : params.pilotBlend);
      pilots.push(pilot);
    }
    const inputs = gate.inputs.map(wire => values[wire]) as Bit[];
    const threshold = thresholdFor(gate.type);
    const evidence: CarrierEvidence[] = channels.map(channel =>
      ({ frequency: channel.table.frequency, amplitudes: [], combined: 0, decision: 0, confident: false }));

    let attempts = 0;
    while (attempts < maxAttempts && !settled(evidence)) {
      const microphone = await room.capture(gateDrives(gate, inputs, channels), GATE, index, attempts);
      attempts += 1;
      for (const [k, channel] of channels.entries()) {
        const item = evidence[k];
        item.amplitudes.push(fitPhasor(microphone, channel.table).amplitude / channel.scale);
        item.combined = combine(item.amplitudes, gate, params.retryCombine);
        item.decision = item.combined > threshold ? 1 : 0;
        item.confident = Math.abs(item.combined - threshold) >= params.retryMargin;
      }
    }
    const output = vote(evidence);
    values[gate.id] = output;
    records.push({ gate, inputs, threshold, carriers: evidence, attempts, output, pilot });
  }
  return { product: readOutput(circuit, values)!, values, records, pilots, captures: room.captures };
}

// Capture kinds, used to key the room's random draws.
const GATE = 1;
const PILOT_LEFT = 2;
const PILOT_RIGHT = 3;

/** Bit 0 is silence, bit 1 a unit tone; XOR and NOT play the right speaker in antiphase. */
function gateDrives(gate: Gate, inputs: Bit[], channels: Channel[]): Drive[] {
  const inverted = gate.type === 'XOR' || gate.type === 'NOT';
  const rightBit = gate.type === 'NOT' ? 1 : inputs[1];
  return channels.map(channel => ({
    frequency: channel.table.frequency,
    left: encodeTone(channel.table, inputs[0]),
    right: encodeTone(channel.table, rightBit, (inverted ? Math.PI : 0) + channel.compensation),
  }));
}

/**
 * Combines the captures of one gate on one carrier into a single amplitude.
 *
 * `strongest`: a phase error can only weaken interference (a cancellation leaks, a
 * reinforcement sags), so keep the capture where the interference was strongest: the
 * smallest amplitude for the cancelling gates, the largest for the adding ones.
 * `mean`: the plain average, which is the better choice when noise dominates.
 */
function combine(amplitudes: number[], gate: Gate, rule: StrategyParams['retryCombine']) {
  if (rule === 'mean') return amplitudes.reduce((total, amplitude) => total + amplitude, 0) / amplitudes.length;
  return gate.type === 'XOR' || gate.type === 'NOT' ? Math.min(...amplitudes) : Math.max(...amplitudes);
}

/** A majority of the carriers must agree with confidence before a gate stops capturing. */
function settled(evidence: CarrierEvidence[]) {
  if (evidence[0].amplitudes.length === 0) return false;
  const needed = (evidence.length >> 1) + 1;
  const sure = evidence.filter(item => item.confident);
  const ones = sure.filter(item => item.decision === 1).length;
  return ones >= needed || sure.length - ones >= needed;
}

function vote(evidence: CarrierEvidence[]): Bit {
  const ones = evidence.filter(item => item.decision === 1).length;
  return ones * 2 > evidence.length ? 1 : 0;
}

/**
 * Plays left-only and right-only pilots on every carrier and updates each carrier's phase
 * correction and amplitude scale from them, as tools/run_physical_multiplier.py does.
 * `blend` is the weight of the new measurement against the previous estimate.
 */
async function recalibrate(room: Room, channels: Channel[], beforeGate: number, pairs: number, blend: number): Promise<PilotRecord> {
  const silence = new Float32Array(channels[0].table.sin.length);
  const tones = channels.map(channel => encodeTone(channel.table, 1));
  const measured: { left: Phasor; right: Phasor }[][] = channels.map(() => []);
  for (let pair = 0; pair < pairs; pair++) {
    const leftOnly = await room.capture(channels.map((channel, k) => ({ frequency: channel.table.frequency, left: tones[k], right: silence })), PILOT_LEFT, beforeGate, pair);
    const rightOnly = await room.capture(channels.map((channel, k) => ({ frequency: channel.table.frequency, left: silence, right: tones[k] })), PILOT_RIGHT, beforeGate, pair);
    for (const [k, channel] of channels.entries()) {
      measured[k].push({ left: fitPhasor(leftOnly, channel.table), right: fitPhasor(rightOnly, channel.table) });
    }
  }
  for (const [k, channel] of channels.entries()) {
    const usable = measured[k].filter(({ left, right }) => Math.min(left.amplitude, right.amplitude) > PILOT_FLOOR);
    if (usable.length === 0) continue;
    // Average unit vectors rather than angles so that 359° and 1° average to 0°, not 180°.
    let x = (1 - blend) * Math.cos(channel.compensation);
    let y = (1 - blend) * Math.sin(channel.compensation);
    let scale = 0;
    for (const { left, right } of usable) {
      x += blend * Math.cos(left.phase - right.phase) / usable.length;
      y += blend * Math.sin(left.phase - right.phase) / usable.length;
      scale += (left.amplitude + right.amplitude) / 2 / usable.length;
    }
    channel.compensation = Math.atan2(y, x);
    channel.scale = (1 - blend) * channel.scale + blend * scale;
  }
  return {
    beforeGate, captures: 2 * pairs,
    compensationDeg: channels.map(channel => channel.compensation * 180 / Math.PI),
  };
}
