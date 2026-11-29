import { describe, expect, it } from 'vitest';
import { seededRandom } from '../../engine/acoustic';
import { add, exceedsPowerOfTwo, magnitude, multiply, negateIf, square, subtract, sumColumns } from './arithmetic';
import { AcousticExecutor, newWires } from './iteration';
import { NetlistBuilder, readSigned, readWord, writeWord, type Word } from './netlist';
import { AND, NOT, OR, XOR } from './waveGate';

// Builds a unit, then plays it gate by gate through sampled waves with perfect synchronisation.
function unit(inputWidths: number[], wire: (n: NetlistBuilder, inputs: Word[]) => Word) {
  const n = new NetlistBuilder();
  const inputs = inputWidths.map(width => n.input(width));
  const output = wire(n, inputs);
  const net = n.build(output);
  const executor = new AcousticExecutor();
  const wires = newWires(net);
  const run = (...values: number[]) => {
    values.forEach((value, i) => writeWord(wires, inputs[i], value));
    executor.run(net, wires, 0, net.gateCount);
    return wires;
  };
  return {
    net, executor,
    unsigned: (...values: number[]) => readWord(run(...values), output),
    signed: (...values: number[]) => readSigned(run(...values), output),
  };
}

const random = seededRandom(7);
const below = (limit: number) => Math.floor(random() * limit);
const signedWord = (bits: number) => below(2 ** bits) - 2 ** (bits - 1);
const wrapTo = (bits: number, value: number) => {
  const low = ((value % 2 ** bits) + 2 ** bits) % 2 ** bits;
  return low >= 2 ** (bits - 1) ? low - 2 ** bits : low;
};

describe('gate-level arithmetic, played through waves', () => {
  it('adds every pair of 4-bit numbers, with either carry-in', () => {
    for (const carryIn of [0, 1]) {
      const adder = unit([4, 4, 1], (n, [a, b, c]) => { const { sum, carry } = add(n, a, b, c[0]); return [...sum, carry]; });
      for (let a = 0; a < 16; a++) for (let b = 0; b < 16; b++) expect(adder.unsigned(a, b, carryIn)).toBe(a + b + carryIn);
    }
  });

  for (const bits of [6, 12, 16, 22]) {
    it(`adds and subtracts ${bits}-bit two's complement words modulo 2^${bits}`, () => {
      const adder = unit([bits, bits], (n, [a, b]) => add(n, a, b).sum);
      const subtractor = unit([bits, bits], (n, [a, b]) => subtract(n, a, b));
      for (let trial = 0; trial < 300; trial++) {
        const a = signedWord(bits), b = signedWord(bits);
        expect(adder.signed(a, b), `${a} + ${b}`).toBe(wrapTo(bits, a + b));
        expect(subtractor.signed(a, b), `${a} − ${b}`).toBe(wrapTo(bits, a - b));
      }
      expect(adder.executor.errors + subtractor.executor.errors).toBe(0);
    });
  }

  it('negates on demand and takes magnitudes', () => {
    const negate = unit([8, 1], (n, [a, s]) => negateIf(n, a, s[0]));
    const abs = unit([8], (n, [x]) => magnitude(n, x));
    for (let value = -128; value < 128; value++) {
      expect(negate.signed(value, 0)).toBe(value);
      expect(negate.signed(value, 1)).toBe(wrapTo(8, -value));
      expect(abs.unsigned(value), `|${value}|`).toBe(Math.abs(value) % 128);
    }
  });

  it('multiplies every pair of 5-bit numbers and squares every 8-bit number', () => {
    const multiplier = unit([5, 5], (n, [a, b]) => multiply(n, a, b));
    for (let a = 0; a < 32; a++) for (let b = 0; b < 32; b++) expect(multiplier.unsigned(a, b)).toBe(a * b);
    const squarer = unit([8], (n, [a]) => square(n, a));
    for (let a = 0; a < 256; a++) expect(squarer.unsigned(a)).toBe(a * a);
  });

  for (const width of [9, 11, 13, 15, 19, 25]) {
    it(`multiplies and squares random ${width}-bit numbers`, () => {
      const multiplier = unit([width, width], (n, [a, b]) => multiply(n, a, b));
      const squarer = unit([width], (n, [a]) => square(n, a));
      const top = 2 ** width - 1;
      const cases = [[0, 0], [top, top], [top, 1], [1, top], ...Array.from({ length: 60 }, () => [below(top + 1), below(top + 1)])];
      for (const [a, b] of cases) {
        expect(multiplier.unsigned(a, b), `${a} × ${b}`).toBe(a * b);
        expect(squarer.unsigned(a), `${a}²`).toBe(a * a);
      }
      // A squarer should cost about half a multiplier, or its wiring is not sharing terms.
      expect(squarer.net.gateCount).toBeLessThan(multiplier.net.gateCount * 0.55);
    });
  }

  it('sums columns of arbitrary height', () => {
    const heights = [3, 1, 4, 1, 5, 2];
    const summer = unit(heights, (n, columns) => sumColumns(n, columns, 9));
    for (let trial = 0; trial < 300; trial++) {
      const values = heights.map(height => below(2 ** height));
      const popcount = (value: number) => value.toString(2).replaceAll('0', '').length;
      const expected = values.reduce((total, value, column) => total + popcount(value) * 2 ** column, 0);
      expect(summer.unsigned(...values)).toBe(expected);
    }
  });

  it('compares against a power of two', () => {
    const compare = unit([7], (n, [value]) => [exceedsPowerOfTwo(n, value, 4)]);
    for (let value = 0; value < 128; value++) expect(compare.unsigned(value), `${value} > 16`).toBe(value > 16 ? 1 : 0);
  });

  it('spends no gate on constants and none on unused results', () => {
    const n = new NetlistBuilder();
    const [a] = n.input(1);
    expect([n.and(a, 0), n.and(a, 1), n.or(a, 0), n.or(a, 1), n.xor(a, 0)]).toEqual([0, a, a, 1, a]);
    const inverted = n.xor(a, 1);
    const unused = n.and(a, inverted);
    const net = n.build([inverted]);
    expect(unused).toBeGreaterThan(inverted);
    expect(Array.from(net.op)).toEqual([NOT]);
    expect([AND, OR, XOR, NOT]).toEqual([0, 1, 2, 3]);
  });
});
