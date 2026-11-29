// Talking to tools/feature_automaton.py: what it accepts and how its events fill a board.
import type { Bit, GateType } from '../../engine/acoustic';
import type { ToolEvent } from '../../shared/bridge';
import type { Board } from './board';
import { formatDuration, hardwareSeconds } from './carriers';
import { cellWire, RULES, type EdgeMode, type RuleNumber } from './rules';

// Mirrors the limits the runner enforces: one gate takes 512 ms on its single carrier.
export const HARDWARE_LIMITS = { gates: 512, cells: 32, generations: 32 };

interface Shape { rule: RuleNumber; cells: number; generations: number; edge: EdgeMode }

export const hardwareGates = (shape: Shape) => shape.cells * shape.generations * RULES[shape.rule].gates.length;

// Why the speakers cannot run this automaton, or null if they can.
export function hardwareProblem(shape: Shape): string | null {
  if (shape.cells > HARDWARE_LIMITS.cells) return `The speakers take at most ${HARDWARE_LIMITS.cells} cells.`;
  if (shape.generations > HARDWARE_LIMITS.generations) return `The speakers take at most ${HARDWARE_LIMITS.generations} generations.`;
  const gates = hardwareGates(shape);
  if (gates > HARDWARE_LIMITS.gates) return `This needs ${gates} gates; the speakers take at most ${HARDWARE_LIMITS.gates}.`;
  return null;
}

export const hardwareDuration = (shape: Shape) => hardwareSeconds(hardwareGates(shape));

export function hardwareParams(shape: Shape, start: Bit[]) {
  return { rule: shape.rule, cells: shape.cells, generations: shape.generations, seed: start.join(''), wrap: shape.edge === 'wrap' };
}

export interface HardwareProgress {
  state: 'idle' | 'calibrating' | 'running' | 'complete' | 'stopped' | 'error';
  gates: number; totalGates: number; expectedSeconds: number; message: string;
}
export const HARDWARE_IDLE: HardwareProgress = { state: 'idle', gates: 0, totalGates: 0, expectedSeconds: 0, message: '' };

const GATE_TYPES: GateType[] = ['AND', 'OR', 'XOR', 'NOT'];
const isBit = (value: unknown): value is Bit => value === 0 || value === 1;
const isIndex = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;

// Applies one runner event to the board and returns the progress to show.
// Malformed events are ignored: the stream is another process's output.
export function applyHardwareEvent(board: Board, event: ToolEvent, progress: HardwareProgress): HardwareProgress {
  switch (event.event) {
    case 'calibrating': {
      const expectedSeconds = typeof event.expected_seconds === 'number' ? event.expected_seconds : progress.expectedSeconds;
      return {
        ...progress, state: 'calibrating', expectedSeconds,
        totalGates: isIndex(event.gates) ? event.gates : progress.totalGates,
        message: 'Listening to each speaker alone to find the phase at which they cancel.' +
          (expectedSeconds ? ` The run takes about ${formatDuration(expectedSeconds)}.` : ''),
      };
    }
    case 'gate': {
      const { generation, cell, type, inputs, output, normalized_amplitude: amplitude, threshold } = event;
      const valid = isIndex(generation) && isIndex(cell) && GATE_TYPES.includes(type as GateType) &&
        Array.isArray(inputs) && inputs.every(isBit) && isBit(output) && typeof amplitude === 'number' && typeof threshold === 'number';
      if (!valid) return progress;
      board.addGate({
        generation, cell, type: type as GateType, inputs: inputs as Bit[], output, amplitude, threshold,
        cellOutput: event.gate === cellWire(board.shape.rule, generation, cell),
      });
      board.recordCaptures(1);
      return {
        ...progress, state: 'running', gates: board.stats.gates,
        message: `Generation ${generation}, cell ${cell}: heard ${amplitude.toFixed(2)} against ${threshold}, decoded ${output}.`,
      };
    }
    case 'row':
      if (isIndex(event.generation) && Array.isArray(event.cells) && event.cells.length === board.shape.cells && event.cells.every(isBit)) {
        board.setRow(event.generation, event.cells as Bit[]);
      }
      return progress;
    case 'complete':
      return { ...progress, state: 'complete', message: 'The speakers finished every generation.' };
    default:
      return progress;
  }
}
