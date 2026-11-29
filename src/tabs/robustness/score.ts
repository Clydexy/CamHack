// Comparison against the digital reference. This is annotation only: nothing computed here
// is ever fed back into the acoustic path in strategy.ts.
import type { Bit, GateType } from '../../engine/acoustic';
import type { Circuit } from '../../engine/circuit';
import { digitalReference } from '../../engine/reference';
import type { RunResult } from './strategy';

export interface Score {
  reference: number;
  productCorrect: boolean;
  /** Per gate: the decoded bit differs from the digital reference's bit for that wire. */
  wrong: boolean[];
  /** Per gate: the decoded bit is not the gate's function of the inputs it was given. */
  misread: boolean[];
  wrongCount: number;
}

const truth = (type: GateType, inputs: Bit[]): number =>
  type === 'AND' ? inputs[0] & inputs[1] : type === 'OR' ? inputs[0] | inputs[1] : type === 'XOR' ? inputs[0] ^ inputs[1] : 1 - inputs[0];

export function scoreRun(circuit: Circuit, a: number, b: number, run: RunResult): Score {
  const reference = digitalReference(circuit, a, b);
  const wrong = run.records.map(record => record.output !== reference.values[record.gate.id]);
  const misread = run.records.map(record => record.output !== truth(record.gate.type, record.inputs));
  return {
    reference: reference.product, productCorrect: run.product === reference.product,
    wrong, misread, wrongCount: wrong.filter(Boolean).length,
  };
}
