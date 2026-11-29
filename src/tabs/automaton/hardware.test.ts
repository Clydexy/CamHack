import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Bit } from '../../engine/acoustic';
import type { ToolEvent } from '../../shared/bridge';
import { Board } from './board';
import { applyHardwareEvent, HARDWARE_IDLE, HARDWARE_LIMITS, hardwareDuration, hardwareGates, hardwareParams, hardwareProblem } from './hardware';
import { referenceRows } from './reference';
import { AutomatonSession, startRow } from './session';

describe('speaker run limits', () => {
  it('describes the run for the runner', () => {
    expect(hardwareParams({ rule: 90, cells: 4, generations: 2, edge: 'wrap' }, [0, 1, 1, 0]))
      .toEqual({ rule: 90, cells: 4, generations: 2, seed: '0110', wrap: true });
  });

  it('refuses runs the speakers would take too long over', () => {
    expect(hardwareProblem({ rule: 90, cells: 16, generations: 16, edge: 'zero' })).toBeNull();
    expect(hardwareProblem({ rule: 90, cells: 64, generations: 4, edge: 'zero' })).toMatch(/32 cells/);
    expect(hardwareProblem({ rule: 90, cells: 16, generations: 40, edge: 'zero' })).toMatch(/32 generations/);
    expect(hardwareProblem({ rule: 110, cells: 16, generations: 16, edge: 'zero' })).toMatch(/1024 gates/);
    expect(hardwareGates({ rule: 110, cells: 16, generations: 8, edge: 'zero' })).toBe(HARDWARE_LIMITS.gates);
    expect(hardwareDuration({ rule: 90, cells: 8, generations: 4, edge: 'zero' })).toBeCloseTo(34.304, 6);
  });
});

describe('runner events', () => {
  const shape = { rule: 90, cells: 3, generations: 1, edge: 'zero' } as const;
  const gate = (cell: number, inputs: Bit[], output: Bit): ToolEvent => ({
    event: 'gate', gate: `g1c${cell}.xor1`, type: 'XOR', generation: 1, cell, inputs, output,
    normalized_amplitude: output ? 1.02 : 0.03, threshold: 0.5,
  });

  it('fill the board gate by gate', () => {
    const board = new Board(shape, [1, 0, 1], 'physical');
    let progress = applyHardwareEvent(board, { event: 'calibrating', gates: 3, expected_seconds: 9.2 }, HARDWARE_IDLE);
    expect(progress).toMatchObject({ state: 'calibrating', totalGates: 3, expectedSeconds: 9.2 });
    progress = applyHardwareEvent(board, gate(0, [0, 0], 0), progress);
    progress = applyHardwareEvent(board, gate(1, [1, 1], 1), progress);
    expect(progress).toMatchObject({ state: 'running', gates: 2 });
    expect(board.rows[1]).toEqual([0, 1, null]);
    expect(board.stats).toMatchObject({ gates: 2, captures: 2, gateErrors: 1, cellsWrong: 1 });
    expect(board.amplitudes[1][1]).toBeCloseTo(1.02, 5);
    progress = applyHardwareEvent(board, gate(2, [0, 0], 0), progress);
    progress = applyHardwareEvent(board, { event: 'row', generation: 1, cells: [0, 1, 0] }, progress);
    expect(board.completed).toBe(1);
    expect(applyHardwareEvent(board, { event: 'complete' }, progress).state).toBe('complete');
  });

  it('ignore malformed events', () => {
    const board = new Board(shape, [1, 0, 1], 'physical');
    const bad: ToolEvent[] = [
      { ...gate(0, [0, 0], 0), output: 2 },
      { ...gate(0, [0, 0], 0), cell: -1 },
      { ...gate(0, [0, 0], 0), type: 'NAND' },
      { ...gate(0, [0, 0], 0), normalized_amplitude: 'loud' },
      { event: 'row', generation: 1, cells: [0, 1] },
      { event: 'something-new' },
    ];
    for (const event of bad) expect(applyHardwareEvent(board, event, HARDWARE_IDLE)).toBe(HARDWARE_IDLE);
    expect(board.stats.gates).toBe(0);
    expect(board.rows[1]).toEqual([null, null, null]);
  });
});

// The real runner against its synthetic room: no audio device is opened with --simulate.
// Node modules are imported by name at run time because the project has no Node typings.
const nodeModule = (name: string) => import(/* @vite-ignore */ name);
const { execFileSync } = await nodeModule('node:child_process');
const fs = await nodeModule('node:fs');
const path = await nodeModule('node:path');
const os = await nodeModule('node:os');
const { fileURLToPath } = await nodeModule('node:url');
const root: string = fileURLToPath(new URL('../../../', import.meta.url));

function pythonReady(): boolean {
  try {
    execFileSync('python3', ['-c', 'import numpy'], { stdio: 'ignore' });
    return fs.existsSync(path.join(root, 'node_modules/.bin/esbuild'));
  } catch {
    return false;
  }
}

describe.skipIf(!pythonReady())('feature_automaton.py --simulate', () => {
  let staging = '';
  const simulate = (params: object, name: string): string => execFileSync('python3',
    ['-B', path.join(root, 'tools/feature_automaton.py'), '--params', JSON.stringify(params), '--output', path.join(staging, name), '--simulate'],
    { cwd: root, encoding: 'utf8' });
  const session = new AutomatonSession();
  let output = '';
  let events: ToolEvent[] = [];

  beforeAll(() => {
    staging = fs.mkdtempSync(path.join(os.tmpdir(), 'automaton-runner-'));
    session.configure({ rule: 110, cells: 8, generations: 3, edge: 'wrap' });
    session.toggleStartCell(1);
    output = simulate(hardwareParams(session.settings, session.start), 'rule110');
    events = output.trim().split('\n').map(line => JSON.parse(line) as ToolEvent);
  }, 120_000);

  afterAll(() => fs.rmSync(staging, { recursive: true, force: true }));
  afterEach(() => vi.unstubAllGlobals());

  it('emits calibrating, one gate per gate, one row per generation, then complete', () => {
    expect(events[0]).toMatchObject({ event: 'calibrating', gates: 96 });
    // The tab's estimate and the runner's own count of segments agree.
    expect(events[0].expected_seconds).toBeCloseTo(hardwareDuration(session.settings), 1);
    expect(events.at(-1)).toMatchObject({ event: 'complete', matches_reference: true, cells_wrong: 0, gates_completed: 96, simulated: true });
    const gates = events.filter(event => event.event === 'gate');
    expect(gates.map(event => event.gate)).toEqual(session.circuit.gates.map(gate => gate.id));
    for (const [index, event] of gates.entries()) {
      const gate = session.circuit.gates[index];
      expect(event).toMatchObject({ generation: gate.row, cell: gate.column, threshold: gate.type === 'AND' ? 1.5 : 0.5 });
      // NOT x is played as x XOR 1.
      expect(event.type).toBe(gate.type === 'NOT' ? 'XOR' : gate.type);
      if (gate.type === 'NOT') expect((event.inputs as Bit[])[1]).toBe(1);
      expect(Number(event.normalized_amplitude) > Number(event.threshold)).toBe(event.output === 1);
    }
    const rows = events.filter(event => event.event === 'row');
    expect(rows.map(event => event.cells)).toEqual(referenceRows(110, session.start, 3, 'wrap').slice(1));
  });

  it('streams into the tab as a physical board', async () => {
    const lines = new TextEncoder().encode(output);
    // The bridge answers with the runner's lines; here they arrive in two chunks.
    const request = vi.fn(async (_url: string, _init?: RequestInit) => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(lines.slice(0, 1000));
        controller.enqueue(lines.slice(1000));
        controller.close();
      },
    })));
    vi.stubGlobal('fetch', request);
    await session.runOnSpeakers();

    expect(request.mock.calls[0][0]).toBe('/api/physical/tool');
    expect(JSON.parse(String(request.mock.calls[0][1]!.body)))
      .toMatchObject({ tool: 'automaton', params: { rule: 110, cells: 8, generations: 3, seed: session.start.join(''), wrap: true } });
    expect(session.hardware).toMatchObject({ state: 'complete', gates: 96, totalGates: 96 });
    expect(session.board.source).toBe('physical');
    expect(session.board.rows).toEqual(referenceRows(110, session.start, 3, 'wrap'));
    expect(session.board.stats).toEqual({ gates: 96, captures: 96, gateErrors: 0, cellsWrong: 0, origins: 0 });
    expect(Number.isNaN(session.board.amplitudes[3][7])).toBe(false);

    // Running the simulation afterwards replaces the physical board.
    session.setSpeed(1000);
    session.run();
    expect(session.board.source).toBe('simulated');
    session.dispose();
  });

  it('shows the scar when the speakers drift faster than the pilots can follow', () => {
    const params = { rule: 90, cells: 16, generations: 6, seed: 'centre', wrap: false };
    const run = (drift: number, name: string) => simulate({ ...params, drift }, name).trim().split('\n').map(line => JSON.parse(line) as ToolEvent);
    const steady = run(2e-6, 'slow-drift');
    expect(steady.at(-1)).toMatchObject({ event: 'complete', matches_reference: true });
    // The measured cancel phase moved during the run and the pilots kept up with it.
    const phases = new Set((steady.at(-1)!.calibrations as { destructive_phase_deg: number }[]).map(entry => entry.destructive_phase_deg));
    expect(phases.size).toBeGreaterThan(2);

    const drifting = run(2e-5, 'fast-drift');
    const board = new Board({ rule: 90, cells: 16, generations: 6, edge: 'zero' }, startRow('centre', 16, [], 1), 'physical');
    let progress = HARDWARE_IDLE;
    for (const event of drifting) progress = applyHardwareEvent(board, event, progress);
    expect(progress.state).toBe('complete');
    expect(drifting.at(-1)).toMatchObject({ matches_reference: false });
    expect(board.stats.gateErrors).toBe((drifting.at(-1)!.gate_errors as unknown[]).length);
    expect(board.stats.cellsWrong).toBe(drifting.at(-1)!.cells_wrong);
    expect(board.stats.origins).toBeGreaterThan(0);
  }, 120_000);

  it('rejects parameters it cannot run', () => {
    const failure = (params: object, name: string) => {
      try {
        simulate(params, name);
      } catch (error) {
        const { status, stdout } = error as { status: number; stdout: string };
        return { status, event: JSON.parse(stdout.trim().split('\n').at(-1)!) as ToolEvent };
      }
      throw new Error('The runner accepted the parameters.');
    };
    expect(failure({ rule: 184 }, 'bad-rule')).toMatchObject({ status: 2, event: { event: 'error' } });
    expect(failure({ rule: 110, cells: 32, generations: 32 }, 'too-long').event.message).toMatch(/at most 512/);
    expect(failure({ rule: 90, cells: 8, seed: '0110' }, 'bad-seed').event.message).toMatch(/8 bits/);
  });
});
