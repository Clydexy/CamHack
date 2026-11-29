// Runs part of an experiment off the main thread. A pool of these shares the sweep: each
// worker owns some x values and reports cumulative totals after every batch of trials.
// Cancelling is done by terminating the worker, so there is no stop message.
import { buildMultiplier } from '../../engine/circuit';
import { disturbanceAt, emptyCell, runTrial, type Cell, type ExperimentRequest } from './experiment';
import type { StrategyId } from './model';

export interface WorkerJob {
  request: ExperimentRequest;
  /** Indices into request.xValues that this worker computes. */
  xIndices: number[];
}

export type WorkerReport =
  | { kind: 'progress'; xIndex: number; cells: Partial<Record<StrategyId, Cell>> }
  | { kind: 'done' }
  | { kind: 'error'; message: string };

// A small first batch puts a rough curve on screen quickly; later batches refine it.
const FIRST_BATCH = 4;
const BATCH = 12;

async function run({ request, xIndices }: WorkerJob) {
  const circuit = buildMultiplier();
  const rows = xIndices.map(() => Object.fromEntries(request.strategies.map(id => [id, emptyCell()])) as Record<StrategyId, Cell>);
  for (let done = 0; done < request.trials;) {
    const batch = Math.min(done === 0 ? FIRST_BATCH : BATCH, request.trials - done);
    for (const [slot, xIndex] of xIndices.entries()) {
      const disturbance = disturbanceAt(request, request.xValues[xIndex]);
      for (let trial = done; trial < done + batch; trial++) {
        for (const id of request.strategies) {
          await runTrial(circuit, id, request.params, disturbance, request.seed, trial, rows[slot][id]);
        }
      }
      report({ kind: 'progress', xIndex, cells: rows[slot] });
    }
    done += batch;
  }
  report({ kind: 'done' });
}

const report = (message: WorkerReport) => postMessage(message);

addEventListener('message', (event: MessageEvent<WorkerJob>) => {
  run(event.data).catch(error => report({ kind: 'error', message: error instanceof Error ? error.message : String(error) }));
});
