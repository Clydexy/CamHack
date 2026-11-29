import { describe, expect, it } from 'vitest';
import { seededRandom, type Bit } from '../../engine/acoustic';
import { captureCount, carrierBank } from './carriers';
import { referenceRows } from './reference';
import { buildAutomaton, RULE_NUMBERS, type EdgeMode, type RuleNumber } from './rules';
import { AcousticAutomaton, IN_SYNC, type GenerationResult, type SyncSettings } from './simulation';

function randomRow(cells: number, seed: number): Bit[] {
  const random = seededRandom(seed);
  return Array.from({ length: cells }, () => (random() < 0.5 ? 1 : 0) as Bit);
}

function centreSeed(cells: number): Bit[] {
  return Array.from({ length: cells }, (_, cell) => (cell === cells >> 1 ? 1 : 0) as Bit);
}

async function run(rule: RuleNumber, start: Bit[], generations: number, edge: EdgeMode, carriers: number,
  sync: SyncSettings | ((generation: number) => SyncSettings) = IN_SYNC, prepare?: (automaton: AcousticAutomaton, generation: number) => void) {
  const automaton = new AcousticAutomaton(buildAutomaton(rule, start.length, generations, edge), start, carriers);
  const results: GenerationResult[] = [];
  while (!automaton.finished) {
    const generation = automaton.completed + 1;
    prepare?.(automaton, generation);
    results.push(await automaton.step(typeof sync === 'function' ? sync(generation) : sync));
  }
  return { automaton, results, rows: [start, ...results.map(result => result.bits)] };
}

describe('acoustic automaton in sync', () => {
  for (const rule of RULE_NUMBERS) for (const edge of ['zero', 'wrap'] as EdgeMode[]) {
    it(`rule ${rule} with ${edge} edges matches the digital reference on shared captures`, async () => {
      const start = randomRow(11, rule);
      const { rows } = await run(rule, start, 6, edge, 26);
      expect(rows).toEqual(referenceRows(rule, start, 6, edge));
    });
  }

  it('gives the same rows with 1, 8 or 26 carriers and counts the captures', async () => {
    const start = randomRow(30, 5);
    const reference = referenceRows(30, start, 3, 'wrap');
    for (const carriers of [1, 8, 26]) {
      const { rows, results } = await run(30, start, 3, 'wrap', carriers);
      expect(rows, `${carriers} carriers`).toEqual(reference);
      const captures = results.reduce((total, result) => total + result.captures, 0);
      expect(captures).toBe(captureCount({ cells: 30, generations: 3, gatesPerCell: 2 }, carriers));
      expect(results.every(result => result.gates.length === 60)).toBe(true);
    }
    expect(captureCount({ cells: 30, generations: 3, gatesPerCell: 2 }, 26)).toBe(12);
    expect(captureCount({ cells: 30, generations: 3, gatesPerCell: 2 }, 1)).toBe(180);
  });

  it('puts each column of a capture on its own carrier and still cancels exactly', async () => {
    const { results, automaton } = await run(90, [1, 1, 1, 1, 1, 1, 1, 1], 1, 'wrap', 26);
    expect(automaton.bank).toEqual(carrierBank(8));
    expect(results[0].captures).toBe(1);
    expect(results[0].gates.map(gate => gate.frequency)).toEqual(automaton.bank);
    // Eight XOR(1,1) gates play at once; each carrier's fitted amplitude is still zero.
    for (const gate of results[0].gates) expect(gate.amplitude).toBeLessThan(1e-4);
  });

  it('separates carriers that hold different bits in one capture', async () => {
    const { results } = await run(90, [1, 0, 0, 1, 1, 0, 1, 0], 1, 'wrap', 26);
    expect(results[0].bits).toEqual([0, 1, 1, 1, 1, 0, 0, 0]);
    // Amplitude 1 where exactly one speaker plays, 0 where none or both do.
    for (const gate of results[0].gates) expect(gate.amplitude).toBeCloseTo(gate.inputs[0] ^ gate.inputs[1], 3);
  });
});

describe('acoustic automaton out of sync', () => {
  it('tolerates a small phase error and fails past the XOR threshold', async () => {
    const start = randomRow(16, 9);
    const reference = referenceRows(90, start, 4, 'wrap');
    expect((await run(90, start, 4, 'wrap', 26, { phase: 20, jitter: 0, noise: 0 })).rows).toEqual(reference);

    const skewed = await run(90, start, 1, 'wrap', 26, { phase: 40, jitter: 0, noise: 0 });
    for (const gate of skewed.results[0].gates) {
      const both = gate.inputs[0] === 1 && gate.inputs[1] === 1;
      // Two unit tones 180° + 40° apart leave 2·sin(20°) at the microphone.
      if (both) expect(gate.amplitude).toBeCloseTo(2 * Math.sin(20 * Math.PI / 180), 2);
      expect(gate.output).toBe(both ? 1 : gate.inputs[0] ^ gate.inputs[1]);
    }
    expect(skewed.rows[1]).not.toEqual(reference[1]);
  });

  it('applies new sync settings only to gates evaluated afterwards', async () => {
    const start = centreSeed(17);
    const reference = referenceRows(90, start, 4, 'zero');
    // Out of sync during generation 2 only, where the centre cell hears both speakers.
    const { rows, results } = await run(90, start, 4, 'zero', 26, generation => ({ phase: generation === 2 ? 60 : 0, jitter: 0, noise: 0 }));
    expect(rows[1]).toEqual(reference[1]);
    expect(rows[2].map((bit, cell) => bit ^ reference[2][cell])).toEqual(start);
    expect(results[1].gates.every(gate => gate.phase === 60)).toBe(true);
    expect(results[2].gates.every(gate => gate.phase === 0)).toBe(true);
    // Back in sync, every later gate is right again, but the wrong cell keeps spreading.
    expect(rows[4]).not.toEqual(reference[4]);
  });

  it('jitter breaks some gates but not all, and repeats for the same seed', async () => {
    const start = randomRow(24, 3);
    const sync = { phase: 0, jitter: 60, noise: 0 };
    const first = await run(90, start, 3, 'wrap', 26, sync);
    const second = await run(90, start, 3, 'wrap', 26, sync);
    expect(first.rows).toEqual(second.rows);
    const interfering = first.results[0].gates.filter(gate => gate.inputs[0] === 1 && gate.inputs[1] === 1);
    const broken = interfering.filter(gate => gate.output === 1);
    expect(interfering.length).toBeGreaterThan(3);
    expect(broken.length).toBeGreaterThan(0);
    expect(broken.length).toBeLessThan(interfering.length);
  });

  it('shrugs off moderate noise and is broken by overwhelming noise', async () => {
    const start = randomRow(16, 4);
    const reference = referenceRows(90, start, 2, 'wrap');
    expect((await run(90, start, 2, 'wrap', 26, { phase: 0, jitter: 0, noise: 4 })).rows).toEqual(reference);
    expect((await run(90, start, 2, 'wrap', 26, { phase: 0, jitter: 0, noise: 400 })).rows).not.toEqual(reference);
  });

  it('an armed fault flips one gate, and the scar spreads as the rule dictates', async () => {
    const start = centreSeed(17);
    const reference = referenceRows(90, start, 8, 'zero');
    const { rows, results, automaton } = await run(90, start, 8, 'zero', 26, IN_SYNC,
      (machine, generation) => { if (generation === 1) machine.armFault(); });

    const faulted = results.flatMap(result => result.gates).filter(gate => gate.faulted);
    expect(faulted).toHaveLength(1);
    // Generation 1 has no gate with both speakers playing, so the fault waits for generation 2.
    expect(faulted[0].gate.id).toBe('g2c8.xor1');
    expect(automaton.lastFault).toBe('g2c8.xor1');
    expect(automaton.faultArmed).toBe(false);
    expect(faulted[0]).toMatchObject({ inputs: [1, 1], output: 1, phase: 180 });
    expect(faulted[0].amplitude).toBeCloseTo(2, 3);

    // Rule 90 is linear, so the damage is the triangle grown from the flipped cell.
    const scar = referenceRows(90, start, 6, 'zero');
    for (let generation = 0; generation <= 8; generation++) {
      const difference = rows[generation].map((bit, cell) => bit ^ reference[generation][cell]);
      expect(difference, `generation ${generation}`).toEqual(generation < 2 ? start.map(() => 0) : scar[generation - 2]);
    }
  });

  it('abandons a generation when the pause hook throws', async () => {
    const automaton = new AcousticAutomaton(buildAutomaton(90, 8, 2, 'zero'), centreSeed(8), 26);
    await expect(automaton.step(IN_SYNC, () => { throw new Error('cancelled'); })).rejects.toThrow('cancelled');
    expect(automaton.completed).toBe(0);
  });
});
