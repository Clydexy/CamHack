// Verification only: compares decoded bits with a plain digital computation.
// Nothing returned from here is ever fed back into the acoustic run.
import type { Bit } from '../../engine/acoustic';
import type { Circuit } from '../../engine/circuit';
import { digitalReference } from '../../engine/reference';
import type { Schedule } from './schedule';

export interface Verdict {
  expected: Bit[];     // parallel to schedule.gates
  wrong: boolean[];    // true where a decoded bit differs; false for gates not decoded yet
  wrongCount: number;
  firstWrong: number | null;
  reference: number;
}

export function compareWithReference(circuit: Circuit, a: number, b: number, schedule: Schedule,
  outputs: readonly (Bit | null | undefined)[]): Verdict {
  const { values, product } = digitalReference(circuit, a, b);
  const expected = schedule.gates.map(entry => values[entry.gate.id] as Bit);
  const wrong = expected.map((bit, order) => outputs[order] !== undefined && outputs[order] !== bit);
  const firstWrong = wrong.indexOf(true);
  return { expected, wrong, wrongCount: wrong.filter(Boolean).length, firstWrong: firstWrong < 0 ? null : firstWrong, reference: product };
}
