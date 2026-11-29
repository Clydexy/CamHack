import { describe, expect, it } from 'vitest';
import { idealConfig, SimulatedAcousticBackend, type Bit } from '../../engine/acoustic';
import { evaluateGate } from '../../engine/circuit';
import { ruleOutput } from './reference';
import { buildAutomaton, cellWire, gateIndex, ruleNeighbours, RULE_NUMBERS, RULES, startWire, ZERO_WIRE, type EdgeMode, type RuleNumber } from './rules';

const backend = new SimulatedAcousticBackend();
const BITS: Bit[] = [0, 1];

// Runs a gate list through the engine's acoustic gate with ideal settings, one gate at a time.
async function runAcoustically(rule: RuleNumber, start: Bit[], generations: number, edge: EdgeMode) {
  const circuit = buildAutomaton(rule, start.length, generations, edge);
  const values: Record<string, Bit | null> = { [ZERO_WIRE]: 0 };
  start.forEach((bit, cell) => { values[startWire(cell)] = bit; });
  for (const gate of circuit.gates) values[gate.id] = (await evaluateGate(gate, values, idealConfig, backend)).output;
  return (generation: number, cell: number) => values[cellWire(rule, generation, cell)];
}

describe('rule circuits', () => {
  it('names gates by generation and cell and wires them to the previous generation', () => {
    const { gates, gatesPerCell } = buildAutomaton(90, 16, 4, 'zero');
    expect(gatesPerCell).toBe(1);
    expect(gates).toHaveLength(16 * 4);
    const gate = gates.find(candidate => candidate.id === 'g3c7.xor1')!;
    expect(gate).toMatchObject({ type: 'XOR', inputs: ['g2c6.xor1', 'g2c8.xor1'], group: 'g3c7', column: 7, row: 3 });
    expect(gates.find(candidate => candidate.id === 'g1c7.xor1')!.inputs).toEqual(['g0c6', 'g0c8']);
  });

  it('builds each rule from the gates of its formula', () => {
    const shape = (rule: RuleNumber) => buildAutomaton(rule, 8, 2, 'zero').gates.filter(gate => gate.group === 'g2c3')
      .map(gate => `${gate.id.split('.')[1]}(${gate.inputs.join(',')})`);
    expect(shape(150)).toEqual(['xor1(g1c2.xor2,g1c3.xor2)', 'xor2(g2c3.xor1,g1c4.xor2)']);
    expect(shape(30)).toEqual(['or1(g1c3.xor1,g1c4.xor1)', 'xor1(g1c2.xor1,g2c3.or1)']);
    expect(shape(110)).toEqual([
      'xor1(g1c3.or1,g1c4.or1)', 'not1(g1c2.or1)', 'and1(g1c3.or1,g2c3.not1)', 'or1(g2c3.xor1,g2c3.and1)',
    ]);
  });

  it('ties the edges to zero or wraps them around', () => {
    const edgeInputs = (edge: EdgeMode) => {
      const { gates } = buildAutomaton(90, 8, 1, edge);
      return [gates[0].inputs, gates[7].inputs];
    };
    expect(edgeInputs('zero')).toEqual([['zero', 'g0c1'], ['g0c6', 'zero']]);
    expect(edgeInputs('wrap')).toEqual([['g0c7', 'g0c1'], ['g0c6', 'g0c0']]);
  });

  it('lists every gate after the wires it reads', () => {
    for (const rule of RULE_NUMBERS) for (const edge of ['zero', 'wrap'] as EdgeMode[]) {
      const circuit = buildAutomaton(rule, 5, 3, edge);
      const known = new Set([ZERO_WIRE, ...Array.from({ length: 5 }, (_, cell) => startWire(cell))]);
      for (const [index, gate] of circuit.gates.entries()) {
        expect(gate.inputs.every(wire => known.has(wire)), `${gate.id} reads ${gate.inputs}`).toBe(true);
        expect(gate.inputs).toHaveLength(gate.type === 'NOT' ? 1 : 2);
        expect(gateIndex(circuit, gate.row, gate.column, index % circuit.gatesPerCell)).toBe(index);
        known.add(gate.id);
      }
      expect(circuit.gates).toHaveLength(5 * 3 * RULES[rule].gates.length);
    }
  });

  it('knows which neighbours a rule reads', () => {
    expect(ruleNeighbours(90)).toEqual([-1, 1]);
    for (const rule of [30, 110, 150] as RuleNumber[]) expect(ruleNeighbours(rule)).toEqual([-1, 0, 1]);
  });

  it('rejects rules and sizes it cannot build', () => {
    expect(() => buildAutomaton(184 as RuleNumber, 8, 8, 'zero')).toThrow();
    expect(() => buildAutomaton(90, 0, 8, 'zero')).toThrow();
    expect(() => buildAutomaton(90, 8, 1.5, 'zero')).toThrow();
  });
});

describe('rules match their truth tables through acoustic gates', () => {
  for (const rule of RULE_NUMBERS) {
    for (const left of BITS) for (const centre of BITS) for (const right of BITS) {
      it(`rule ${rule}: ${left}${centre}${right} → ${ruleOutput(rule, left, centre, right)}`, async () => {
        const fixed = await runAcoustically(rule, [left, centre, right], 1, 'zero');
        expect(fixed(1, 1)).toBe(ruleOutput(rule, left, centre, right));
        // With wrap-around every one of the three cells has two real neighbours.
        const wrapped = await runAcoustically(rule, [left, centre, right], 1, 'wrap');
        expect(wrapped(1, 0)).toBe(ruleOutput(rule, right, left, centre));
        expect(wrapped(1, 1)).toBe(ruleOutput(rule, left, centre, right));
        expect(wrapped(1, 2)).toBe(ruleOutput(rule, centre, right, left));
      });
    }
  }

  it('reads zero beyond a fixed edge', async () => {
    for (const rule of RULE_NUMBERS) {
      const cell = await runAcoustically(rule, [1, 1], 1, 'zero');
      expect(cell(1, 0), `rule ${rule} left edge`).toBe(ruleOutput(rule, 0, 1, 1));
      expect(cell(1, 1), `rule ${rule} right edge`).toBe(ruleOutput(rule, 1, 1, 0));
    }
  });

  it('rule 90 draws the Sierpinski triangle from one cell', async () => {
    const start: Bit[] = [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0];
    const cell = await runAcoustically(90, start, 7, 'zero');
    const picture = Array.from({ length: 8 }, (_, generation) =>
      start.map((_, column) => cell(generation, column) ? '#' : '.').join(''));
    expect(picture).toEqual([
      '.......#.......',
      '......#.#......',
      '.....#...#.....',
      '....#.#.#.#....',
      '...#.......#...',
      '..#.#.....#.#..',
      '.#...#...#...#.',
      '#.#.#.#.#.#.#.#',
    ]);
  });
});
