import { describe, expect, it } from 'vitest';
import { seededRandom } from '../../engine/acoustic';
import { fixedFormat, formatName, magnitudeOf, referenceEscape, referenceStep, toNumber, toWord, wrap } from './fixedPoint';
import { AcousticExecutor, buildIteration, iteratePixel, newWires, type OrbitPoint } from './iteration';
import { readSigned, writeWord } from './netlist';

const random = seededRandom(1234);
const between = (low: number, high: number) => low + random() * (high - low);

describe('fixed-point format', () => {
  const format = fixedFormat(12);
  it('converts and wraps like a 12-bit register', () => {
    expect(formatName(format)).toBe('Q4.8');
    expect(toWord(format, 1.5)).toBe(384);
    expect(toNumber(format, toWord(format, -2.25))).toBe(-2.25);
    expect(wrap(format, 2047)).toBe(2047);
    expect(wrap(format, 2048)).toBe(-2048);
    expect(wrap(format, -2049)).toBe(2047);
    expect(magnitudeOf(format, -2048)).toBe(0);
  });
  it('matches floating point on an exactly representable step', () => {
    // z = 1.5 − 0.5i, c = 0.25 + 0.75i: z² + c = 2.25 − 0.25 + 0.25 + (−1.5 + 0.75)i
    const step = referenceStep(format, toWord(format, 1.5), toWord(format, -0.5), toWord(format, 0.25), toWord(format, 0.75));
    expect([toNumber(format, step.x), toNumber(format, step.y), step.escaped]).toEqual([2.25, -0.75, false]);
    expect(referenceStep(format, toWord(format, 2), toWord(format, 0), 0, 0).escaped).toBe(false);
    expect(referenceStep(format, toWord(format, 2), 1, 0, 0).escaped).toBe(false);
    expect(referenceStep(format, toWord(format, 2), 16, 0, 0).escaped).toBe(true);
  });
  it('classifies well-known points', () => {
    const escape = (re: number, im: number) => referenceEscape(format, toWord(format, re), toWord(format, im), 64);
    expect(escape(0, 0)).toBe(64);
    expect(escape(-1, 0)).toBe(64);
    expect(escape(-0.125, 0.75)).toBe(64);
    expect(escape(1, 1)).toBeLessThan(3);
    expect(escape(0.5, 0)).toBeLessThan(8);
  });
});

describe('gate-level iteration with perfect synchronisation', () => {
  for (const bits of [6, 10, 12, 14, 16, 20, 26]) {
    it(`is bit-exact against the digital reference at ${bits} bits`, () => {
      const format = fixedFormat(bits);
      const circuit = buildIteration(format);
      const executor = new AcousticExecutor();
      const wires = newWires(circuit.net);
      const top = 2 ** (bits - 1);
      const anyWord = () => Math.floor(random() * 2 * top) - top;
      const edge = [0, 1, -1, top - 1, -top, -top + 1, format.scale * 2, -format.scale * 2];
      const trials = bits > 16 ? 120 : 400;
      for (let trial = 0; trial < trials; trial++) {
        // Arbitrary bit patterns, including ones no healthy orbit reaches.
        const [x, y, cx, cy] = trial < edge.length ** 2
          ? [edge[trial % edge.length], edge[Math.floor(trial / edge.length)], anyWord(), anyWord()]
          : [anyWord(), anyWord(), anyWord(), anyWord()];
        writeWord(wires, circuit.x, x); writeWord(wires, circuit.y, y);
        writeWord(wires, circuit.cx, cx); writeWord(wires, circuit.cy, cy);
        executor.run(circuit.net, wires, 0, circuit.net.gateCount);
        const expected = referenceStep(format, x, y, cx, cy);
        const label = `z = (${x}, ${y}), c = (${cx}, ${cy})`;
        expect(wires[circuit.escaped] === 1, label).toBe(expected.escaped);
        expect(readSigned(wires, circuit.nextX), label).toBe(expected.x);
        expect(readSigned(wires, circuit.nextY), label).toBe(expected.y);
      }
      expect(executor.errors).toBe(0);
      expect(executor.gates).toBe(trials * circuit.net.gateCount);
    });
  }

  for (const bits of [10, 12, 16]) {
    it(`follows whole orbits exactly at ${bits} bits`, () => {
      const format = fixedFormat(bits);
      const circuit = buildIteration(format);
      const executor = new AcousticExecutor();
      const wires = newWires(circuit.net);
      const limit = 40;
      let inside = 0, outside = 0;
      for (let trial = 0; trial < 150; trial++) {
        const cx = toWord(format, between(-2.2, 0.8)), cy = toWord(format, between(-1.2, 1.2));
        const orbit: OrbitPoint[] = [];
        const count = iteratePixel(circuit, executor, wires, cx, cy, limit, orbit);
        expect(count, `c = (${cx}, ${cy})`).toBe(referenceEscape(format, cx, cy, limit));
        let x = cx, y = cy;
        for (const point of orbit) {
          expect([point.x, point.y]).toEqual([x, y]);
          ({ x, y } = referenceStep(format, x, y, cx, cy));
        }
        if (count === limit) inside++; else outside++;
      }
      expect(inside).toBeGreaterThan(10);
      expect(outside).toBeGreaterThan(10);
      expect(executor.errors).toBe(0);
    });
  }

  it('stops playing gates once the escape wire reads 1', () => {
    const format = fixedFormat(12);
    const circuit = buildIteration(format);
    const executor = new AcousticExecutor();
    // c = 2 + 2i escapes on the first test, so only the escape stage is played.
    expect(iteratePixel(circuit, executor, newWires(circuit.net), toWord(format, 2), toWord(format, 2), 50)).toBe(0);
    expect(executor.gates).toBe(circuit.escapeGates);
    expect(circuit.escapeGates).toBeLessThan(circuit.net.gateCount / 2);
  });
});

describe('out of sync', () => {
  const format = fixedFormat(12);
  const circuit = buildIteration(format);
  const orbitOf = (executor: AcousticExecutor, seed: number) => {
    executor.reseed(seed);
    const orbit: OrbitPoint[] = [];
    const count = iteratePixel(circuit, executor, newWires(circuit.net), toWord(format, -0.5), toWord(format, 0.5), 30, orbit);
    return { count, orbit };
  };

  it('misreads gates and leaves the reference orbit under a large phase error', () => {
    const executor = new AcousticExecutor();
    executor.tune({ phase: 60, jitter: 0, noise: 0 });
    const { count, orbit } = orbitOf(executor, 5);
    expect(executor.errors).toBeGreaterThan(0);
    expect(orbit[0].firstError).toBeGreaterThanOrEqual(0);
    expect(orbit[0].errors).toBeGreaterThan(0);
    // With every gate read correctly this point never escapes; here the orbit goes elsewhere.
    const c = [toWord(format, -0.5), toWord(format, 0.5)] as const;
    expect(referenceEscape(format, ...c, 30)).toBe(30);
    const next = referenceStep(format, ...c, ...c);
    expect(count < 30 || orbit[1].x !== next.x || orbit[1].y !== next.y).toBe(true);
  });

  it('is reproducible from the seed, and different seeds give different noise', () => {
    const executor = new AcousticExecutor();
    executor.tune({ phase: 20, jitter: 12, noise: 0.4 });
    const first = orbitOf(executor, 99);
    const errors = executor.errors;
    expect(errors).toBeGreaterThan(0);
    expect(orbitOf(executor, 99)).toEqual(first);
    expect(executor.errors).toBe(2 * errors);
    expect(orbitOf(executor, 100)).not.toEqual(first);
  });

  it('survives a phase error below the XOR threshold', () => {
    const executor = new AcousticExecutor();
    executor.tune({ phase: 25, jitter: 0, noise: 0 });
    const { count } = orbitOf(executor, 1);
    expect(executor.errors).toBe(0);
    expect(count).toBe(referenceEscape(format, toWord(format, -0.5), toWord(format, 0.5), 30));
  });
});
