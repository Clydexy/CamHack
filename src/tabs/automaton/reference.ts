// Digital annotation only. Nothing in this file feeds the acoustic path: it exists to say
// which acoustic bits diverged, and the simulation never imports it.
import type { Bit, GateType } from '../../engine/acoustic';
import type { EdgeMode } from './rules';

// Wolfram numbering: bit (L C R read as a binary number) of the rule number.
export function ruleOutput(rule: number, left: Bit, centre: Bit, right: Bit): Bit {
  return ((rule >> (left << 2 | centre << 1 | right)) & 1) as Bit;
}

export function neighbourBit(row: ArrayLike<Bit | null>, cell: number, edge: EdgeMode): Bit | null {
  const cells = row.length;
  if (cell >= 0 && cell < cells) return row[cell];
  return edge === 'wrap' ? row[(cell + cells) % cells] : 0;
}

export function referenceRow(rule: number, previous: Bit[], edge: EdgeMode): Bit[] {
  return previous.map((_, cell) => ruleOutput(rule,
    neighbourBit(previous, cell - 1, edge)!, previous[cell], neighbourBit(previous, cell + 1, edge)!));
}

// Rows 0..generations of the automaton, row 0 being `start`.
export function referenceRows(rule: number, start: Bit[], generations: number, edge: EdgeMode): Bit[][] {
  const rows = [start.slice()];
  for (let generation = 1; generation <= generations; generation++) rows.push(referenceRow(rule, rows[generation - 1], edge));
  return rows;
}

export function gateTruth(type: GateType, inputs: Bit[]): Bit {
  const [a, b] = inputs;
  switch (type) {
    case 'AND': return (a & b) as Bit;
    case 'OR': return (a | b) as Bit;
    case 'XOR': return (a ^ b) as Bit;
    case 'NOT': return (1 - a) as Bit;
  }
}
