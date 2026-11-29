// Binary arithmetic wired from AND, OR, XOR and NOT gates. Every function adds gates to a
// NetlistBuilder and returns the wires that carry its result, least significant bit first.
import { buildMultiplier } from '../../engine/circuit';
import { OP_NAMES } from './waveGate';
import { ONE, ZERO, type NetlistBuilder, type Word } from './netlist';

export function halfAdder(n: NetlistBuilder, a: number, b: number): [sum: number, carry: number] {
  return [n.xor(a, b), n.and(a, b)];
}

// The same five gates as the Multiplier tab's full adder.
export function fullAdder(n: NetlistBuilder, a: number, b: number, c: number): [sum: number, carry: number] {
  const propagate = n.xor(a, b);
  const generate = n.and(a, b);
  return [n.xor(propagate, c), n.or(generate, n.and(propagate, c))];
}

/** Ripple-carry a + b + carryIn for words of equal width. `sum` wraps; `carry` is the bit above it. */
export function add(n: NetlistBuilder, a: Word, b: Word, carryIn = ZERO): { sum: Word; carry: number } {
  if (a.length !== b.length) throw new Error('add needs words of equal width');
  let carry = carryIn;
  const sum = a.map((bit, i) => {
    const [s, c] = fullAdder(n, bit, b[i], carry);
    carry = c;
    return s;
  });
  return { sum, carry };
}

/** a − b modulo 2^width, as a + NOT b + 1. */
export function subtract(n: NetlistBuilder, a: Word, b: Word): Word {
  return add(n, a, b.map(bit => n.not(bit)), ONE).sum;
}

/** Two's complement negation of `a` when `condition` is 1 (modulo 2^width), otherwise `a`. */
export function negateIf(n: NetlistBuilder, a: Word, condition: number): Word {
  let carry = condition;
  return a.map(bit => {
    const [s, c] = halfAdder(n, n.xor(bit, condition), carry);
    carry = c;
    return s;
  });
}

/** |x| of a two's complement word, one bit narrower. The most negative word comes out as 0. */
export function magnitude(n: NetlistBuilder, x: Word): Word {
  return negateIf(n, x.slice(0, -1), x[x.length - 1]);
}

/**
 * Adds up `columns` (wires of weight 2^index) with full and half adders, as the Multiplier tab
 * compresses its partial products. Returns `width` bits; anything above wraps away.
 */
export function sumColumns(n: NetlistBuilder, columns: number[][], width: number): Word {
  const pending = Array.from({ length: width + 1 }, (_, i) => [...(columns[i] ?? [])]);
  const result: Word = [];
  for (let column = 0; column < width; column++) {
    const wires = pending[column];
    while (wires.length > 1) {
      const [sum, carry] = wires.length >= 3
        ? fullAdder(n, wires.shift()!, wires.shift()!, wires.shift()!)
        : halfAdder(n, wires.shift()!, wires.shift()!);
      wires.push(sum);
      pending[column + 1].push(carry);
    }
    result.push(wires[0] ?? ZERO);
  }
  return result;
}

/** Unsigned a × b (2·width bits), wired exactly as the engine's `buildMultiplier`. */
export function multiply(n: NetlistBuilder, a: Word, b: Word): Word {
  if (a.length !== b.length) throw new Error('multiply needs words of equal width');
  const circuit = buildMultiplier(a.length);
  const wire = new Map<string, number>([['zero', ZERO]]);
  a.forEach((bit, i) => wire.set(`a${i}`, bit));
  b.forEach((bit, i) => wire.set(`b${i}`, bit));
  for (const gate of circuit.gates) {
    const [left, right = ZERO] = gate.inputs.map(id => wire.get(id)!);
    wire.set(gate.id, n.gate(OP_NAMES.indexOf(gate.type), left, right));
  }
  return circuit.outputs.map(id => wire.get(id)!);
}

/**
 * Unsigned a² (2·width bits). a_i·a_j and a_j·a_i are the same wire, so each pair costs one AND
 * moved up a column and a_i·a_i is a_i itself: about half the gates of a general multiplier.
 */
export function square(n: NetlistBuilder, a: Word): Word {
  const columns: number[][] = Array.from({ length: 2 * a.length }, () => []);
  for (let i = 0; i < a.length; i++) {
    columns[2 * i].push(a[i]);
    for (let j = i + 1; j < a.length; j++) columns[i + j + 1].push(n.and(a[i], a[j]));
  }
  return sumColumns(n, columns, 2 * a.length);
}

export function orAll(n: NetlistBuilder, wires: number[]): number {
  return wires.reduce((any, wire) => n.or(any, wire), ZERO);
}

/** 1 when the unsigned `value` is greater than 2^bit. */
export function exceedsPowerOfTwo(n: NetlistBuilder, value: Word, bit: number): number {
  const above = orAll(n, value.slice(bit + 1));
  const below = orAll(n, value.slice(0, bit));
  return n.or(above, n.and(value[bit], below));
}
