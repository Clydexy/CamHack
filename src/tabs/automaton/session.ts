// Everything the tab does over time: the simulated run loop, its controls, and a run on the
// speakers. Plain TypeScript; the component subscribes and redraws when `version` changes.
import { seededRandom, type Bit } from '../../engine/acoustic';
import { streamTool, stopTool } from '../../shared/bridge';
import { Board } from './board';
import { applyHardwareEvent, HARDWARE_IDLE, hardwareParams, hardwareProblem, type HardwareProgress } from './hardware';
import { buildAutomaton, cellWire, type AutomatonCircuit, type EdgeMode, type RuleNumber } from './rules';
import { AcousticAutomaton, IN_SYNC, type GenerationResult, type SyncSettings } from './simulation';

export interface Settings { rule: RuleNumber; cells: number; generations: number; edge: EdgeMode; carriers: number }
export type StartMode = 'centre' | 'random' | 'custom';
export type RunState = 'ready' | 'running' | 'paused' | 'finished';

export const DEFAULT_SETTINGS: Settings = { rule: 90, cells: 64, generations: 32, edge: 'zero', carriers: 26 };

// Longest stretch of gate maths before the browser gets a turn.
const SLICE_MS = 8;

class Cancelled extends Error {}

// A task, not a microtask, so input and painting can run in between.
function nextTask(): Promise<void> {
  return new Promise(resolve => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => { channel.port1.close(); resolve(); };
    channel.port2.postMessage(null);
  });
}

const sleep = (milliseconds: number) => milliseconds > 0
  ? new Promise<void>(resolve => { setTimeout(resolve, milliseconds); })
  : nextTask();

export function startRow(mode: StartMode, cells: number, previous: Bit[], randomSeed: number): Bit[] {
  if (mode === 'centre') return Array.from({ length: cells }, (_, cell) => (cell === cells >> 1 ? 1 : 0) as Bit);
  if (mode === 'custom') return Array.from({ length: cells }, (_, cell) => previous[cell] ?? 0);
  const random = seededRandom(randomSeed);
  return Array.from({ length: cells }, () => (random() < 0.5 ? 1 : 0) as Bit);
}

export class AutomatonSession {
  settings: Settings = DEFAULT_SETTINGS;
  startMode: StartMode = 'centre';
  start: Bit[] = startRow('centre', DEFAULT_SETTINGS.cells, [], 1);
  sync: SyncSettings = IN_SYNC;
  // Target generations per second; the acoustic maths may be slower than this.
  speed = 12;
  state: RunState = 'ready';
  circuit!: AutomatonCircuit;
  board!: Board;
  automaton!: AcousticAutomaton;
  hardware: HardwareProgress = HARDWARE_IDLE;
  // Called after each simulated generation, e.g. to play it.
  onGeneration: ((result: GenerationResult) => void) | null = null;
  version = 0;

  private listeners = new Set<() => void>();
  // Bumped whenever the automaton is rebuilt, which abandons a generation in flight.
  private epoch = 0;
  private loopId = 0;
  private inFlight: Promise<boolean> | null = null;
  private randomSeed = 1;
  private hardwareRun: { id: string; abort: AbortController } | null = null;
  private stepping = false;

  constructor() { this.rebuild(); }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  getVersion = () => this.version;

  private emit() {
    this.version++;
    this.listeners.forEach(listener => listener());
  }

  get hardwareBusy() { return this.hardware.state === 'calibrating' || this.hardware.state === 'running'; }
  get faultArmed() { return this.automaton.faultArmed; }
  get lastFault() { return this.automaton.lastFault; }
  // False once the user has paused, so a generation that finishes afterwards stays silent.
  get audible() { return this.state === 'running' || this.stepping; }
  // The start row can be edited until the first generation exists.
  get editable() { return this.board.source === 'simulated' && this.state === 'ready' && !this.inFlight; }

  // Fresh board and automaton from the current settings and start row.
  private rebuild() {
    const { rule, cells, generations, edge, carriers } = this.settings;
    this.epoch++;
    this.loopId++;
    this.inFlight = null;
    this.circuit = buildAutomaton(rule, cells, generations, edge);
    this.board = new Board({ rule, cells, generations, edge }, this.start, 'simulated');
    this.automaton = new AcousticAutomaton(this.circuit, this.start, carriers);
    this.state = 'ready';
    if (!this.hardwareBusy) this.hardware = HARDWARE_IDLE;
  }

  configure(change: Partial<Settings>) {
    if (this.hardwareBusy) return;
    this.settings = { ...this.settings, ...change };
    this.start = startRow(this.startMode, this.settings.cells, this.start, this.randomSeed);
    this.rebuild();
    this.emit();
  }

  // Choosing "random" again rolls a new row.
  setStartMode(mode: StartMode) {
    if (this.hardwareBusy) return;
    if (mode === 'random') this.randomSeed++;
    this.startMode = mode;
    this.start = startRow(mode, this.settings.cells, this.start, this.randomSeed);
    this.rebuild();
    this.emit();
  }

  toggleStartCell(cell: number) {
    if (!this.editable || this.hardwareBusy || cell < 0 || cell >= this.settings.cells) return;
    this.startMode = 'custom';
    this.start = this.start.map((bit, index) => (index === cell ? 1 - bit : bit) as Bit);
    this.rebuild();
    this.emit();
  }

  reset() {
    if (this.hardwareBusy) return;
    this.rebuild();
    this.emit();
  }

  setSpeed(speed: number) { this.speed = speed; this.emit(); }

  // Takes effect from the next capture on; cells already decoded keep their bits.
  setSync(change: Partial<SyncSettings>) { this.sync = { ...this.sync, ...change }; this.emit(); }

  resynchronise() {
    this.sync = IN_SYNC;
    this.automaton.disarmFault();
    this.emit();
  }

  armFault() {
    if (this.board.source !== 'simulated' || this.automaton.finished) return;
    this.automaton.armFault();
    this.emit();
  }

  run() {
    if (this.hardwareBusy || this.state === 'running') return;
    if (this.board.source === 'physical' || this.automaton.finished) this.rebuild();
    this.state = 'running';
    this.emit();
    void this.loop(++this.loopId);
  }

  // The generation being computed still finishes and is shown.
  pause() {
    if (this.state !== 'running') return;
    this.state = 'paused';
    this.loopId++;
    this.emit();
  }

  async step() {
    if (this.hardwareBusy || this.state === 'running') return;
    if (this.board.source === 'physical' || this.automaton.finished) this.rebuild();
    this.state = 'paused';
    this.stepping = true;
    this.emit();
    try {
      await this.advance();
    } finally {
      this.stepping = false;
    }
  }

  private async loop(id: number) {
    try {
      while (id === this.loopId && this.state === 'running') {
        const began = performance.now();
        if (!await this.advance()) return;
        await sleep(1000 / this.speed - (performance.now() - began));
      }
    } catch (error) {
      console.error(error);
      if (id === this.loopId) { this.state = 'paused'; this.emit(); }
    }
  }

  // Computes one generation, joining the one in flight if there is one.
  // Resolves false if the automaton was rebuilt meanwhile.
  private advance(): Promise<boolean> {
    if (this.inFlight) return this.inFlight;
    const flight: Promise<boolean> = this.computeGeneration().finally(() => {
      // A rebuild may already have started another generation; leave that one alone.
      if (this.inFlight === flight) this.inFlight = null;
    });
    this.inFlight = flight;
    return flight;
  }

  private async computeGeneration(): Promise<boolean> {
    const { epoch, automaton, board, circuit } = this;
    if (automaton.finished) return false;
    let sliceStart = performance.now();
    const pause = async () => {
      if (epoch !== this.epoch) throw new Cancelled();
      if (performance.now() - sliceStart < SLICE_MS) return;
      await nextTask();
      if (epoch !== this.epoch) throw new Cancelled();
      sliceStart = performance.now();
    };
    let result: GenerationResult;
    try {
      result = await automaton.step(this.sync, pause);
    } catch (error) {
      if (error instanceof Cancelled) return false;
      throw error;
    }
    if (epoch !== this.epoch) return false;
    for (const gate of result.gates) {
      board.addGate({
        generation: result.generation, cell: gate.gate.column, type: gate.type, inputs: gate.inputs, output: gate.output,
        amplitude: gate.amplitude, threshold: gate.threshold,
        cellOutput: gate.gate.id === cellWire(circuit.rule, result.generation, gate.gate.column),
      });
    }
    board.recordCaptures(result.captures);
    this.onGeneration?.(result);
    // Also when the last generation was already in flight as the user paused.
    if (automaton.finished) this.state = 'finished';
    this.emit();
    return true;
  }

  // Runs the same automaton on the speakers through the bridge and draws rows as they arrive.
  async runOnSpeakers() {
    if (this.hardwareBusy || hardwareProblem(this.settings)) return;
    this.rebuild();
    const { rule, cells, generations, edge } = this.settings;
    const board = new Board({ rule, cells, generations, edge }, this.start, 'physical');
    this.board = board;
    const run = { id: crypto.randomUUID(), abort: new AbortController() };
    this.hardwareRun = run;
    this.hardware = { ...HARDWARE_IDLE, state: 'calibrating', message: 'Starting the audio runner.' };
    this.emit();
    try {
      await streamTool('automaton', hardwareParams(this.settings, this.start), run.id, run.abort.signal, event => {
        this.hardware = applyHardwareEvent(board, event, this.hardware);
        this.emit();
      });
      if (this.hardware.state !== 'complete') this.hardware = { ...this.hardware, state: 'complete' };
    } catch (error) {
      this.hardware = run.abort.signal.aborted
        ? { ...this.hardware, state: 'stopped', message: 'Stopped.' }
        : { ...this.hardware, state: 'error', message: error instanceof Error ? error.message : String(error) };
    } finally {
      if (this.hardwareRun === run) this.hardwareRun = null;
      this.emit();
    }
  }

  stopSpeakers() {
    const run = this.hardwareRun;
    if (!run) return;
    void stopTool(run.id).catch(() => undefined);
    run.abort.abort();
  }

  // For unmounting: stop computing and release the speakers.
  dispose() {
    this.pause();
    this.epoch++;
    this.stopSpeakers();
  }
}
