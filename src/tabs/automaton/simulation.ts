// The automaton computed by sound: every gate goes through the engine's acoustic gate, and
// the gates of a generation that sit on different carriers share one microphone capture.
import { idealConfig, SimulatedAcousticBackend, type AcousticBackend, type AcousticConfig, type Bit, type GateType } from '../../engine/acoustic';
import { evaluateGate, type Gate } from '../../engine/circuit';
import { gridWindow } from '../../shared/music';
import { carrierBank, columnCarrier } from './carriers';
import { ChordBackend } from './chord';
import { cellWire, gateIndex, startWire, ZERO_WIRE, type AutomatonCircuit } from './rules';

// How far out of sync the speakers are. Phase and jitter are degrees of each gate's own
// carrier; noise is the peak of uniform room noise, in units of one speaker's tone.
export interface SyncSettings { phase: number; jitter: number; noise: number }
export const IN_SYNC: SyncSettings = { phase: 0, jitter: 0, noise: 0 };

export interface GateResult {
  gate: Gate; type: GateType; inputs: Bit[]; output: Bit;
  amplitude: number; threshold: number; frequency: number;
  // Phase error of the right speaker in degrees, including an injected flip.
  phase: number; faulted: boolean;
}
export interface GenerationResult { generation: number; bits: Bit[]; gates: GateResult[]; captures: number }

// Spreads consecutive gate numbers over the seed space; the engine's generator gives
// neighbouring seeds nearly the same first draw, which would turn jitter into a slow sweep.
function mixSeed(base: number, index: number): number {
  let x = (base ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return (x ^ (x >>> 16)) >>> 0;
}

// Both speakers must be playing for their relative phase to matter.
const speakersInterfere = (type: GateType, inputs: (Bit | null)[]) => inputs[0] === 1 && (type === 'NOT' || inputs[1] === 1);

export class AcousticAutomaton {
  readonly bank: number[];
  // Wire values decoded so far. Only start cells and decoded gate outputs are ever written.
  private readonly values: Record<string, Bit | null> = { [ZERO_WIRE]: 0 };
  private readonly air: ChordBackend;
  private completedGenerations = 0;
  private captures = 0;
  private armed = false;
  // Id of the gate whose phase the last injected fault flipped.
  lastFault: string | null = null;

  constructor(readonly circuit: AutomatonCircuit, start: Bit[], carriers: number,
    private readonly seed = idealConfig.seed, backend: AcousticBackend = new SimulatedAcousticBackend()) {
    if (start.length !== circuit.cells) throw new Error('The starting row must have one bit per cell.');
    start.forEach((bit, cell) => { this.values[startWire(cell)] = bit; });
    this.bank = carrierBank(Math.min(carriers, circuit.cells));
    this.air = new ChordBackend(backend);
  }

  get completed() { return this.completedGenerations; }
  get finished() { return this.completedGenerations >= this.circuit.generations; }
  get faultArmed() { return this.armed; }

  // The next cell-output gate at which both speakers play gets its phase flipped by 180°.
  armFault() { this.armed = true; }
  disarmFault() { this.armed = false; }

  // Computes the next generation. `pause` is awaited between gates; it may yield to the
  // browser, or throw to abandon the run.
  async step(sync: SyncSettings, pause: () => Promise<void> | void = () => undefined): Promise<GenerationResult> {
    if (this.finished) throw new Error('Every generation has been computed.');
    const { circuit } = this;
    const generation = this.completedGenerations + 1;
    const results: GateResult[] = [];
    const capturesBefore = this.captures;

    for (let step = 0; step < circuit.gatesPerCell; step++) {
      const layer = Array.from({ length: circuit.cells }, (_, cell) => gateIndex(circuit, generation, cell, step));
      const faulted = step === circuit.gatesPerCell - 1 ? this.chooseFault(layer) : -1;
      for (let first = 0; first < circuit.cells; first += this.bank.length) {
        const block = layer.slice(first, first + this.bank.length);
        results.push(...await this.capture(block, faulted, sync, pause));
      }
    }
    const bits = Array.from({ length: circuit.cells }, (_, cell) => this.values[cellWire(circuit.rule, generation, cell)] as Bit);
    this.completedGenerations = generation;
    return { generation, bits, gates: results, captures: this.captures - capturesBefore };
  }

  // Picks the gate nearest the middle column whose speakers both play, if a fault is armed.
  private chooseFault(layer: number[]): number {
    if (!this.armed) return -1;
    const middle = (this.circuit.cells - 1) / 2;
    let chosen = -1;
    for (const index of layer) {
      const gate = this.circuit.gates[index];
      if (!speakersInterfere(gate.type, gate.inputs.map(wire => this.values[wire]))) continue;
      if (chosen < 0 || Math.abs(gate.column - middle) < Math.abs(this.circuit.gates[chosen].column - middle)) chosen = index;
    }
    if (chosen >= 0) {
      this.armed = false;
      this.lastFault = this.circuit.gates[chosen].id;
    }
    return chosen;
  }

  // One capture: the listed gates (one per carrier) play together and are decoded from the
  // same microphone signal.
  private async capture(block: number[], faulted: number, sync: SyncSettings, pause: () => Promise<void> | void): Promise<GateResult[]> {
    const pending = [];
    for (const index of block) {
      const gate = this.circuit.gates[index];
      const config: AcousticConfig = {
        ...idealConfig,
        sampleCount: gridWindow(idealConfig.sampleRate),
        frequency: columnCarrier(this.bank, gate.column),
        phase: sync.phase + (index === faulted ? 180 : 0),
        jitter: sync.jitter,
        noise: sync.noise,
        seed: mixSeed(this.seed, index),
      };
      // evaluateGate encodes both speakers and hands them to the shared air before it waits.
      pending.push(evaluateGate(gate, this.values, config, this.air));
      await pause();
    }
    await this.air.flush(sync.noise, mixSeed(this.seed ^ 0x5bd1e995, this.captures), pause);
    this.captures++;

    const traces = await Promise.all(pending);
    return traces.map((trace, position) => {
      const capture = trace.capture;
      if (!capture || trace.output === null) throw new Error(`Gate ${trace.gate.id} could not be measured.`);
      this.values[trace.gate.id] = trace.output;
      return {
        gate: trace.gate, type: trace.gate.type, inputs: trace.inputs, output: trace.output,
        amplitude: capture.measurement.amplitude, threshold: capture.threshold,
        frequency: capture.config.frequency, phase: capture.config.phase, faulted: block[position] === faulted,
      };
    });
  }
}
