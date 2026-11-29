// Reads the product off the decoded output gates, as far as the playhead has come.
import type { Circuit } from '../../engine/circuit';
import type { GateResult } from './engine';
import type { Schedule } from './schedule';

export interface PartialProduct {
  value: number | null;  // null until every output bit has been decoded
  bits: string;          // most significant first; '·' for a bit not decoded yet, '?' for an invalid one
}

export function productSoFar(circuit: Circuit, schedule: Schedule, results: readonly (GateResult | undefined)[],
  revealed: (order: number) => boolean): PartialProduct {
  const orderOf = new Map(schedule.gates.map((entry, order) => [entry.gate.id, order]));
  const bits = circuit.outputs.map(wire => {
    const order = orderOf.get(wire);
    if (order === undefined) return wire === 'zero' ? '0' : '·';
    const result = results[order];
    return result && revealed(order) ? (result.output === null ? '?' : String(result.output)) : '·';
  });
  const known = bits.every(bit => bit === '0' || bit === '1');
  return {
    value: known ? bits.reduce((total, bit, place) => total + Number(bit) * 2 ** place, 0) : null,
    bits: bits.slice().reverse().join(''),
  };
}
