// A flat gate list in typed arrays, and the builder that produces it.
// Wires are numbered; wire 0 is a constant 0 and wire 1 a constant 1.
import { AND, NOT, OR, XOR } from './waveGate';

export const ZERO = 0;
export const ONE = 1;

/** Wires of a binary number, least significant bit first. */
export type Word = number[];

export interface Block { name: string; from: number; to: number }

export interface Netlist {
  wireCount: number;
  gateCount: number;
  /** Per gate, in evaluation order: operation, input wires and output wire. NOT ignores `b`. */
  op: Uint8Array;
  a: Int32Array;
  b: Int32Array;
  out: Int32Array;
  /** Named, contiguous runs of gates (one per arithmetic unit). */
  blocks: Block[];
}

export class NetlistBuilder {
  private wires = 2;
  private readonly ops: number[] = [];
  private readonly lefts: number[] = [];
  private readonly rights: number[] = [];
  private readonly outs: number[] = [];
  private readonly gateBlock: number[] = [];
  private readonly blockNames: string[] = [];

  input(width: number): Word {
    return Array.from({ length: width }, () => this.wires++);
  }

  /** Gates created inside `build` are labelled `name`. Blocks do not nest. */
  block<T>(name: string, build: () => T): T {
    this.blockNames.push(name);
    return build();
  }

  // A gate with a constant input is a wire or a NOT, so no sound is spent on it.
  and(a: number, b: number): number {
    if (a === ZERO || b === ZERO) return ZERO;
    if (a === ONE) return b;
    if (b === ONE) return a;
    return this.gate(AND, a, b);
  }

  or(a: number, b: number): number {
    if (a === ONE || b === ONE) return ONE;
    if (a === ZERO) return b;
    if (b === ZERO) return a;
    return this.gate(OR, a, b);
  }

  xor(a: number, b: number): number {
    if (a === ZERO) return b;
    if (b === ZERO) return a;
    if (a === ONE) return this.not(b);
    if (b === ONE) return this.not(a);
    return this.gate(XOR, a, b);
  }

  not(a: number): number {
    if (a === ZERO) return ONE;
    if (a === ONE) return ZERO;
    return this.gate(NOT, a, ZERO);
  }

  /** Adds a gate without simplification (used when importing an existing circuit). */
  gate(op: number, a: number, b: number): number {
    if (this.blockNames.length === 0) this.blockNames.push('');
    const out = this.wires++;
    this.ops.push(op); this.lefts.push(a); this.rights.push(b); this.outs.push(out);
    this.gateBlock.push(this.blockNames.length - 1);
    return out;
  }

  /** Freezes the circuit, dropping every gate that no wire in `outputs` depends on. */
  build(outputs: number[]): Netlist {
    const needed = new Uint8Array(this.wires);
    for (const wire of outputs) needed[wire] = 1;
    const kept: number[] = [];
    for (let g = this.ops.length - 1; g >= 0; g--) {
      if (!needed[this.outs[g]]) continue;
      needed[this.lefts[g]] = 1;
      needed[this.rights[g]] = 1;
      kept.push(g);
    }
    kept.reverse();

    const blocks: Block[] = [];
    kept.forEach((g, index) => {
      const name = this.blockNames[this.gateBlock[g]];
      const last = blocks[blocks.length - 1];
      if (last && last.name === name) last.to = index + 1;
      else blocks.push({ name, from: index, to: index + 1 });
    });
    return {
      wireCount: this.wires,
      gateCount: kept.length,
      op: Uint8Array.from(kept, g => this.ops[g]),
      a: Int32Array.from(kept, g => this.lefts[g]),
      b: Int32Array.from(kept, g => this.rights[g]),
      out: Int32Array.from(kept, g => this.outs[g]),
      blocks,
    };
  }
}

/** Writes the low `word.length` bits of `value` (two's complement for negatives) onto wires. */
export function writeWord(wires: Uint8Array, word: Word, value: number) {
  let rest = value;
  for (let i = 0; i < word.length; i++) {
    const bit = ((rest % 2) + 2) % 2;
    wires[word[i]] = bit;
    rest = (rest - bit) / 2;
  }
}

/** Reads wires as an unsigned integer. */
export function readWord(wires: Uint8Array, word: Word): number {
  let value = 0;
  for (let i = word.length - 1; i >= 0; i--) value = value * 2 + wires[word[i]];
  return value;
}

/** Reads wires as a two's complement integer. */
export function readSigned(wires: Uint8Array, word: Word): number {
  const value = readWord(wires, word);
  return wires[word[word.length - 1]] ? value - 2 ** word.length : value;
}
