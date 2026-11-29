// A simulated multiplier run made inside this tab, for when the Multiplier tab has not run yet.
// It uses the same engine, so every bit is still decoded from sampled sound.
import { idealConfig, SimulatedAcousticBackend } from '../../engine/acoustic';
import { buildMultiplier, executeCircuit, inputValues, readOutput } from '../../engine/circuit';
import type { MultiplierRun } from '../../shared/runStore';

export interface LocalRunOptions { a?: number; b?: number; width?: number; phase?: number; noise?: number }

export async function runLocalMultiplier(options: LocalRunOptions = {}): Promise<MultiplierRun> {
  const { a = 13, b = 11, width = 4, phase = 0, noise = 0.02 } = options;
  const circuit = buildMultiplier(width);
  const { trace } = await executeCircuit(circuit, a, b, { ...idealConfig, phase, noise }, new SimulatedAcousticBackend());
  return { circuit, traces: trace, a, b, width, physical: false, carriers: 1, running: false };
}

// The product on the output wires, read from the decoded gate bits; null until every output is known.
export function decodedProduct(run: Pick<MultiplierRun, 'circuit' | 'traces' | 'a' | 'b' | 'width'>): number | null {
  const values = inputValues(run.a, run.b, run.width);
  for (const trace of run.traces) values[trace.gate.id] = trace.output;
  return readOutput(run.circuit, values);
}
