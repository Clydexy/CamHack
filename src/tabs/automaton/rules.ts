// Elementary cellular automata written as lists of the app's two-speaker gates.
// tools/feature_automaton.py bundles this file to get the same wiring, so keep it free of
// runtime imports.
import type { GateType } from '../../engine/acoustic';
import type { Gate } from '../../engine/circuit';

export type RuleNumber = 30 | 90 | 110 | 150;
export type EdgeMode = 'zero' | 'wrap';

// Where a gate input comes from: a neighbour in the previous generation, or the output of
// an earlier gate of the same cell (its position in the cell's gate list).
type Source = 'L' | 'C' | 'R' | number;
interface CellGate { type: GateType; inputs: Source[] }
export interface RuleDefinition { formula: string; gates: CellGate[] }

// Gates are listed in evaluation order and the last one carries the cell's new bit.
export const RULES: Record<RuleNumber, RuleDefinition> = {
  90: { formula: 'L XOR R', gates: [{ type: 'XOR', inputs: ['L', 'R'] }] },
  150: { formula: '(L XOR C) XOR R', gates: [
    { type: 'XOR', inputs: ['L', 'C'] },
    { type: 'XOR', inputs: [0, 'R'] },
  ] },
  30: { formula: 'L XOR (C OR R)', gates: [
    { type: 'OR', inputs: ['C', 'R'] },
    { type: 'XOR', inputs: ['L', 0] },
  ] },
  110: { formula: '(C XOR R) OR (C AND NOT L)', gates: [
    { type: 'XOR', inputs: ['C', 'R'] },
    { type: 'NOT', inputs: ['L'] },
    { type: 'AND', inputs: ['C', 1] },
    { type: 'OR', inputs: [0, 2] },
  ] },
};
export const RULE_NUMBERS: RuleNumber[] = [90, 150, 30, 110];

export const ZERO_WIRE = 'zero';
export const startWire = (cell: number) => `g0c${cell}`;
const cellName = (generation: number, cell: number) => `g${generation}c${cell}`;

// Ids of one cell's gates: type plus a per-type counter, e.g. xor1, xor2 or xor1, not1, and1, or1.
function gateSuffixes(rule: RuleNumber): string[] {
  const seen: Partial<Record<GateType, number>> = {};
  return RULES[rule].gates.map(({ type }) => {
    seen[type] = (seen[type] ?? 0) + 1;
    return `${type.toLowerCase()}${seen[type]}`;
  });
}

// The wire that carries the bit of `cell` after `generation`; generation 0 is the starting row.
export function cellWire(rule: RuleNumber, generation: number, cell: number): string {
  if (generation === 0) return startWire(cell);
  return `${cellName(generation, cell)}.${gateSuffixes(rule).at(-1)}`;
}

// Offsets (-1 left, 0 centre, 1 right) of the neighbours a rule actually reads.
export function ruleNeighbours(rule: RuleNumber): number[] {
  const used = new Set(RULES[rule].gates.flatMap(gate => gate.inputs));
  return [used.has('L') ? [-1] : [], used.has('C') ? [0] : [], used.has('R') ? [1] : []].flat();
}

export interface AutomatonCircuit {
  rule: RuleNumber; cells: number; generations: number; edge: EdgeMode;
  gatesPerCell: number;
  // Generation by generation, cell by cell, each cell's gates in evaluation order.
  gates: Gate[];
}

export function buildAutomaton(rule: RuleNumber, cells: number, generations: number, edge: EdgeMode): AutomatonCircuit {
  if (!(rule in RULES)) throw new Error(`Rule ${rule} has no gate circuit.`);
  if (!Number.isInteger(cells) || cells < 1) throw new Error('The automaton needs at least one cell.');
  if (!Number.isInteger(generations) || generations < 0) throw new Error('Generations must be a whole number.');
  const template = RULES[rule].gates;
  const suffixes = gateSuffixes(rule);
  const gates: Gate[] = [];

  const neighbourWire = (generation: number, cell: number) => {
    if (cell >= 0 && cell < cells) return cellWire(rule, generation, cell);
    return edge === 'wrap' ? cellWire(rule, generation, (cell + cells) % cells) : ZERO_WIRE;
  };

  for (let generation = 1; generation <= generations; generation++) {
    for (let cell = 0; cell < cells; cell++) {
      const group = cellName(generation, cell);
      const sources: Record<string, string> = {
        L: neighbourWire(generation - 1, cell - 1),
        C: neighbourWire(generation - 1, cell),
        R: neighbourWire(generation - 1, cell + 1),
      };
      for (const [step, gate] of template.entries()) {
        const inputs = gate.inputs.map(source => typeof source === 'number' ? `${group}.${suffixes[source]}` : sources[source]);
        gates.push({ id: `${group}.${suffixes[step]}`, type: gate.type, inputs, group, column: cell, row: generation });
      }
    }
  }
  return { rule, cells, generations, edge, gatesPerCell: template.length, gates };
}

// Position in `circuit.gates` of gate number `step` of a cell.
export function gateIndex(circuit: AutomatonCircuit, generation: number, cell: number, step: number): number {
  return ((generation - 1) * circuit.cells + cell) * circuit.gatesPerCell + step;
}
