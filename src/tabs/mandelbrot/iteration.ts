// The gate-level circuit for one step of z ← z² + c, and the executor that plays its gates.
import { add, exceedsPowerOfTwo, magnitude, multiply, square, subtract } from './arithmetic';
import type { FixedFormat } from './fixedPoint';
import { NetlistBuilder, readSigned, writeWord, type Netlist, type Word } from './netlist';
import { IDEAL_OUTPUT, tuneAir, waveGate, type Air } from './waveGate';

export interface IterationCircuit {
  format: FixedFormat;
  net: Netlist;
  x: Word; y: Word; cx: Word; cy: Word;
  /** 1 when |z|² > 4. Decided by the first `escapeGates` gates. */
  escaped: number;
  escapeGates: number;
  nextX: Word; nextY: Word;
}

export const BLOCKS = {
  absX: '|x|', absY: '|y|', squareX: 'x²', squareY: 'y²', escape: '|z|² > 4',
  cross: 'x·y', nextX: 'x² − y² + cx', nextY: '2xy + cy',
} as const;

/**
 * Wires one iteration for `format`. Words are two's complement; the multipliers work on
 * magnitudes (the square of x needs no sign, the cross term gets its sign from one XOR).
 * Mirrors `referenceStep` operation for operation.
 */
export function buildIteration(format: FixedFormat): IterationCircuit {
  const { bits, fraction } = format;
  const n = new NetlistBuilder();
  const x = n.input(bits), y = n.input(bits), cx = n.input(bits), cy = n.input(bits);

  // Stage one: everything the escape test needs.
  const ax = n.block(BLOCKS.absX, () => magnitude(n, x));
  const ay = n.block(BLOCKS.absY, () => magnitude(n, y));
  const xx = n.block(BLOCKS.squareX, () => square(n, ax).slice(fraction));
  const yy = n.block(BLOCKS.squareY, () => square(n, ay).slice(fraction));
  const escaped = n.block(BLOCKS.escape, () => {
    const total = add(n, xx, yy);
    return exceedsPowerOfTwo(n, [...total.sum, total.carry], fraction + 2);
  });

  // Stage two: the next z. Only needed while the orbit has not escaped.
  const twiceCross = n.block(BLOCKS.cross, () => multiply(n, ax, ay).slice(fraction - 1, fraction - 1 + bits));
  const nextX = n.block(BLOCKS.nextX, () => add(n, subtract(n, xx.slice(0, bits), yy.slice(0, bits)), cx).sum);
  const nextY = n.block(BLOCKS.nextY, () => {
    const negative = n.xor(x[bits - 1], y[bits - 1]);
    return add(n, twiceCross.map(bit => n.xor(bit, negative)), cy, negative).sum;
  });

  const net = n.build([escaped, ...nextX, ...nextY]);
  const escapeGates = net.blocks.find(block => block.name === BLOCKS.cross)!.from;
  return { format, net, x, y, cx, cy, escaped, escapeGates, nextX, nextY };
}

/**
 * Plays gates through the wave gate, one capture each, and keeps the tally.
 * Each capture gets its own seed from a xorshift stream, so a run is reproducible from `reseed`.
 */
export class AcousticExecutor {
  gates = 0;
  /** Gates whose decoded bit differs from the truth table for the inputs they were given. */
  errors = 0;
  private seed = 1;

  /** Sets the disturbance for the gates that follow (shared by every executor on the thread). */
  tune(air: Air) {
    tuneAir(air);
  }

  reseed(seed: number) {
    this.seed = (seed | 0) || 1;
  }

  /** Evaluates gates [from, to) in place. Returns the first misread gate, or -1. */
  run(net: Netlist, wires: Uint8Array, from: number, to: number): number {
    const { op, a, b, out } = net;
    let seed = this.seed, errors = 0, firstError = -1;
    for (let g = from; g < to; g++) {
      seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
      const kind = op[g], left = wires[a[g]], right = wires[b[g]];
      const bit = waveGate(kind, left, right, seed);
      wires[out[g]] = bit;
      // Bookkeeping only: the truth table never reaches a wire.
      if (bit !== IDEAL_OUTPUT[kind * 4 + left * 2 + right]) {
        errors++;
        if (firstError < 0) firstError = g;
      }
    }
    this.seed = seed;
    this.gates += to - from;
    this.errors += errors;
    return firstError;
  }
}

export function newWires(net: Netlist): Uint8Array {
  const wires = new Uint8Array(net.wireCount);
  wires[1] = 1;
  return wires;
}

export interface OrbitPoint {
  x: number; y: number;
  /** Misread gates while computing the step that starts from this point. */
  errors: number;
  /** First misread gate of that step, or -1. */
  firstError: number;
}

/**
 * Iterates c through the circuit until the escape wire reads 1 or `limit` steps pass, and
 * returns the number of steps survived. Which gate plays next and when to stop is ordinary
 * control; every bit of z and the escape decision come from the executor's gates.
 * `orbit`, when given, receives z (as words) before each step.
 */
export function iteratePixel(circuit: IterationCircuit, executor: AcousticExecutor, wires: Uint8Array,
  cx: number, cy: number, limit: number, orbit?: OrbitPoint[]): number {
  const { net, x, y, nextX, nextY, escaped, escapeGates } = circuit;
  writeWord(wires, circuit.cx, cx);
  writeWord(wires, circuit.cy, cy);
  writeWord(wires, x, cx);
  writeWord(wires, y, cy);
  for (let i = 0; i < limit; i++) {
    const point = orbit && { x: readSigned(wires, x), y: readSigned(wires, y), errors: 0, firstError: -1 };
    if (point) orbit.push(point);
    const before = executor.errors;
    const early = executor.run(net, wires, 0, escapeGates);
    if (point) { point.errors = executor.errors - before; point.firstError = early; }
    if (wires[escaped]) return i;
    const late = executor.run(net, wires, escapeGates, net.gateCount);
    if (point) { point.errors = executor.errors - before; if (early < 0) point.firstError = late; }
    for (let k = 0; k < x.length; k++) {
      wires[x[k]] = wires[nextX[k]];
      wires[y[k]] = wires[nextY[k]];
    }
  }
  return limit;
}
