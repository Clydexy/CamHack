// The picture's data: bits decoded from sound, row by row, and how they compare with the
// digital reference. The comparison only annotates; it never reaches the acoustic path.
import type { Bit, GateType } from '../../engine/acoustic';
import { gateTruth, neighbourBit, referenceRows, ruleOutput } from './reference';
import { ruleNeighbours, type EdgeMode, type RuleNumber } from './rules';

export type Source = 'simulated' | 'physical';
export interface BoardShape { rule: RuleNumber; cells: number; generations: number; edge: EdgeMode }

// How a decoded cell relates to the reference automaton.
export const MATCH = 0;      // same bit
export const ORIGIN = 1;     // wrong, and its own gates produced the wrong bit for the inputs they heard
export const INHERITED = 2;  // wrong only because a cell above it was wrong
export type Mark = typeof MATCH | typeof ORIGIN | typeof INHERITED;

export interface BoardStats { gates: number; captures: number; gateErrors: number; cellsWrong: number; origins: number }

// One decoded gate, from the simulation or from the speakers.
export interface GateReading {
  generation: number; cell: number; type: GateType; inputs: Bit[]; output: Bit;
  // Fitted carrier amplitude in units of one speaker's tone, and the level it was compared with.
  amplitude: number; threshold: number;
  // True for the last gate of a cell, whose output is the cell's new bit.
  cellOutput: boolean;
}

export class Board {
  readonly reference: Bit[][];
  // rows[generation][cell]; null until that cell has been decoded.
  readonly rows: (Bit | null)[][];
  readonly marks: Mark[][];
  // Cells that an origin could have influenced, whether or not they came out wrong.
  readonly cone: boolean[][];
  // Amplitude and threshold behind each cell's bit, NaN until decoded.
  readonly amplitudes: Float32Array[];
  readonly thresholds: Float32Array[];
  readonly stats: BoardStats = { gates: 0, captures: 0, gateErrors: 0, cellsWrong: 0, origins: 0 };
  private readonly neighbours: number[];
  private decoded: number[];

  constructor(readonly shape: BoardShape, start: Bit[], readonly source: Source) {
    const { cells, generations } = shape;
    this.reference = referenceRows(shape.rule, start, generations, shape.edge);
    this.rows = Array.from({ length: generations + 1 }, (_, generation) => generation ? new Array<Bit | null>(cells).fill(null) : start.slice());
    this.marks = Array.from({ length: generations + 1 }, () => new Array<Mark>(cells).fill(MATCH));
    this.cone = Array.from({ length: generations + 1 }, () => new Array<boolean>(cells).fill(false));
    this.amplitudes = Array.from({ length: generations + 1 }, () => new Float32Array(cells).fill(NaN));
    this.thresholds = Array.from({ length: generations + 1 }, () => new Float32Array(cells).fill(NaN));
    this.decoded = Array.from({ length: generations + 1 }, (_, generation) => generation ? 0 : cells);
    this.neighbours = ruleNeighbours(shape.rule);
  }

  // Number of generations whose every cell is known (the starting row is not counted).
  get completed(): number {
    let generation = 0;
    while (generation < this.shape.generations && this.decoded[generation + 1] === this.shape.cells) generation++;
    return generation;
  }

  // The newest generation with at least one decoded cell.
  get latest(): number {
    const done = this.completed;
    return done < this.shape.generations && this.decoded[done + 1] > 0 ? done + 1 : done;
  }

  addGate(reading: GateReading) {
    this.stats.gates++;
    if (reading.output !== gateTruth(reading.type, reading.inputs)) this.stats.gateErrors++;
    if (!reading.cellOutput) return;
    const { generation, cell } = reading;
    if (this.setCell(generation, cell, reading.output)) {
      this.amplitudes[generation][cell] = reading.amplitude;
      this.thresholds[generation][cell] = reading.threshold;
    }
  }

  recordCaptures(count: number) { this.stats.captures += count; }

  // Stores a decoded cell and returns whether it was new. The generation above it must
  // already be complete.
  setCell(generation: number, cell: number, bit: Bit): boolean {
    const { rule, edge, cells } = this.shape;
    if (generation < 1 || generation > this.shape.generations || cell < 0 || cell >= cells) return false;
    if (this.rows[generation][cell] !== null) return false;
    const above = this.rows[generation - 1];
    const heard = [-1, 0, 1].map(offset => neighbourBit(above, cell + offset, edge));
    if (heard.some(input => input === null)) throw new Error(`Generation ${generation - 1} is incomplete.`);

    this.rows[generation][cell] = bit;
    this.decoded[generation]++;
    const wrong = bit !== this.reference[generation][cell];
    const consistent = bit === ruleOutput(rule, heard[0]!, heard[1]!, heard[2]!);
    const mark: Mark = !wrong ? MATCH : consistent ? INHERITED : ORIGIN;
    this.marks[generation][cell] = mark;
    if (wrong) this.stats.cellsWrong++;
    if (mark === ORIGIN) this.stats.origins++;
    this.cone[generation][cell] = mark === ORIGIN || this.neighbours.some(offset => this.inCone(generation - 1, cell + offset));
    return true;
  }

  setRow(generation: number, bits: Bit[]) {
    bits.forEach((bit, cell) => this.setCell(generation, cell, bit));
  }

  private inCone(generation: number, cell: number): boolean {
    const { cells, edge } = this.shape;
    if (cell >= 0 && cell < cells) return this.cone[generation][cell];
    return edge === 'wrap' && this.cone[generation][(cell + cells) % cells];
  }
}
