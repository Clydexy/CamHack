import { describe, expect, it } from 'vitest';
import type { Bit } from '../../engine/acoustic';
import { Board, INHERITED, MATCH, ORIGIN, type GateReading } from './board';
import { captureCount, carrierBank, formatDuration, hardwareSeconds, hardwareSegments } from './carriers';
import { gateTruth, referenceRows, ruleOutput } from './reference';

const centre = (cells: number): Bit[] => Array.from({ length: cells }, (_, cell) => (cell === cells >> 1 ? 1 : 0) as Bit);
const xorReading = (generation: number, cell: number, inputs: Bit[], output: Bit): GateReading =>
  ({ generation, cell, type: 'XOR', inputs, output, amplitude: output, threshold: 0.5, cellOutput: true });

describe('digital reference', () => {
  it('reads a rule number as its truth table', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7].map(n => ruleOutput(90, (n >> 2 & 1) as Bit, (n >> 1 & 1) as Bit, (n & 1) as Bit))).toEqual([0, 1, 0, 1, 1, 0, 1, 0]);
    expect(ruleOutput(110, 1, 1, 1)).toBe(0);
    expect(ruleOutput(30, 1, 0, 0)).toBe(1);
  });

  it('applies the chosen edge', () => {
    expect(referenceRows(90, [1, 0, 0, 0], 1, 'zero')[1]).toEqual([0, 1, 0, 0]);
    expect(referenceRows(90, [1, 0, 0, 0], 1, 'wrap')[1]).toEqual([0, 1, 0, 1]);
  });

  it('knows each gate', () => {
    expect(gateTruth('AND', [1, 1])).toBe(1);
    expect(gateTruth('OR', [0, 0])).toBe(0);
    expect(gateTruth('XOR', [1, 1])).toBe(0);
    expect(gateTruth('NOT', [0])).toBe(1);
  });
});

describe('board', () => {
  it('marks nothing while the sound agrees with the reference', () => {
    const start = centre(9);
    const board = new Board({ rule: 90, cells: 9, generations: 4, edge: 'zero' }, start, 'simulated');
    board.reference.slice(1).forEach((row, index) => board.setRow(index + 1, row));
    expect(board.completed).toBe(4);
    expect(board.stats.cellsWrong).toBe(0);
    expect(board.marks.flat().every(mark => mark === MATCH)).toBe(true);
    expect(board.cone.flat().some(Boolean)).toBe(false);
  });

  it('separates the cell where a fault happened from the cells that inherit it', () => {
    const start = centre(9);
    const board = new Board({ rule: 90, cells: 9, generations: 4, edge: 'zero' }, start, 'simulated');
    board.setRow(1, board.reference[1]);
    // Generation 2: the centre cell hears 1 and 1 and should cancel, but comes out 1.
    const faulty = board.reference[2].slice();
    faulty[4] = 1;
    board.setRow(2, faulty);
    // After that every gate works; the rows follow the rule from the damaged row.
    const damaged = referenceRows(90, faulty, 2, 'zero');
    board.setRow(3, damaged[1]);
    board.setRow(4, damaged[2]);

    expect(board.marks[2]).toEqual([0, 0, 0, 0, ORIGIN, 0, 0, 0, 0]);
    expect(board.marks[3]).toEqual([0, 0, 0, INHERITED, 0, INHERITED, 0, 0, 0]);
    expect(board.marks[4]).toEqual([0, 0, INHERITED, 0, 0, 0, INHERITED, 0, 0]);
    expect(board.stats).toMatchObject({ cellsWrong: 5, origins: 1 });
    // Rule 90 never reads the centre, so the cone widens through left and right neighbours only.
    expect(board.cone[3]).toEqual([false, false, false, true, false, true, false, false, false]);
    expect(board.cone[4]).toEqual([false, false, true, false, true, false, true, false, false]);
  });

  it('counts gate errors from each gate\'s own inputs and fills cells from output gates', () => {
    const board = new Board({ rule: 90, cells: 3, generations: 1, edge: 'zero' }, [1, 0, 1], 'physical');
    board.addGate(xorReading(1, 0, [0, 0], 0));
    expect(board.latest).toBe(1);
    expect(board.completed).toBe(0);
    board.addGate(xorReading(1, 1, [1, 1], 1));   // should have cancelled
    board.addGate({ ...xorReading(1, 2, [0, 0], 1), cellOutput: false });   // an inner gate: counted, not drawn
    expect(board.rows[1]).toEqual([0, 1, null]);
    expect(board.stats).toMatchObject({ gates: 3, gateErrors: 2, cellsWrong: 1 });
    expect(board.marks[1][1]).toBe(ORIGIN);
    expect(board.amplitudes[1][1]).toBe(1);
    expect(Number.isNaN(board.amplitudes[1][2])).toBe(true);
    // A later row event repeats known cells without counting them twice.
    board.setRow(1, [0, 1, 0]);
    expect(board.completed).toBe(1);
    expect(board.stats.cellsWrong).toBe(1);
  });

  it('refuses a cell whose row above is unknown', () => {
    const board = new Board({ rule: 90, cells: 3, generations: 2, edge: 'zero' }, [1, 0, 1], 'simulated');
    expect(() => board.setCell(2, 1, 0)).toThrow();
  });
});

describe('carriers and capture counts', () => {
  it('offers distinct whole-cycle carriers', () => {
    for (const count of [1, 8, 26]) {
      const bank = carrierBank(count);
      expect(new Set(bank).size).toBe(count);
      expect(bank.every(frequency => frequency % 5 === 0 && frequency >= 100 && frequency < 5000)).toBe(true);
    }
  });

  it('counts captures and speaker time', () => {
    const shape = { cells: 64, generations: 32, gatesPerCell: 1 };
    expect([1, 8, 26].map(carriers => captureCount(shape, carriers))).toEqual([2048, 256, 96]);
    expect(captureCount({ cells: 16, generations: 8, gatesPerCell: 4 }, 26)).toBe(32);
    // 32 gates on one carrier: 20 calibration tones, 32 gates, 3 five-tone pilots.
    expect(hardwareSegments(32)).toBe(67);
    expect(hardwareSeconds(32)).toBeCloseTo(34.304, 6);
    expect(hardwareSegments(0)).toBe(0);
    expect(formatDuration(26.6)).toBe('27 s');
    expect(formatDuration(1100)).toBe('18 min');
  });
});
