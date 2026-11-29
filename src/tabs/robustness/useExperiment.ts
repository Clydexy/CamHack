// Starts an experiment on a small pool of workers and collects their reports into state.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Cell, ExperimentRequest } from './experiment';
import type { WorkerJob, WorkerReport } from './experiment.worker';
import type { StrategyId } from './model';

export interface ExperimentResult {
  request: ExperimentRequest;
  /** One row per x value: the totals of every strategy so far. */
  rows: Partial<Record<StrategyId, Cell>>[];
  running: boolean;
  cancelled: boolean;
  error: string | null;
  elapsedMs: number;
}

const poolSize = (jobs: number) => Math.max(1, Math.min(6, jobs, (navigator.hardwareConcurrency || 2) - 1));

/** Fraction of the requested trials completed, over all x values and strategies. */
export function progressOf(result: ExperimentResult): number {
  const { request, rows } = result;
  let done = 0;
  for (const row of rows) for (const id of request.strategies) done += row[id]?.trials ?? 0;
  return done / (request.trials * request.xValues.length * request.strategies.length);
}

export function useExperiment() {
  const [result, setResult] = useState<ExperimentResult | null>(null);
  const workers = useRef<Worker[]>([]);

  const stopWorkers = useCallback(() => {
    for (const worker of workers.current) worker.terminate();
    workers.current = [];
  }, []);

  const cancel = useCallback(() => {
    if (workers.current.length === 0) return;
    stopWorkers();
    setResult(previous => previous && { ...previous, running: false, cancelled: true });
  }, [stopWorkers]);

  const start = useCallback((request: ExperimentRequest) => {
    stopWorkers();
    const startedAt = performance.now();
    setResult({ request, rows: request.xValues.map(() => ({})), running: true, cancelled: false, error: null, elapsedMs: 0 });

    const size = poolSize(request.xValues.length);
    let remaining = size;
    const pool = Array.from({ length: size }, (_, slot) => {
      const worker = new Worker(new URL('./experiment.worker.ts', import.meta.url), { type: 'module' });
      // Deal the x values round-robin so each worker gets a mix of cheap and costly points.
      const job: WorkerJob = { request, xIndices: request.xValues.map((_, index) => index).filter(index => index % size === slot) };
      const fail = (message: string) => {
        if (workers.current !== pool) return;
        stopWorkers();
        setResult(previous => previous && { ...previous, running: false, error: message });
      };
      worker.onmessage = (event: MessageEvent<WorkerReport>) => {
        // A report can still be in flight after its pool was replaced or cancelled.
        if (workers.current !== pool) return;
        const report = event.data;
        const elapsedMs = performance.now() - startedAt;
        if (report.kind === 'error') return fail(report.message);
        if (report.kind === 'progress') {
          setResult(previous => previous && {
            ...previous, elapsedMs,
            rows: previous.rows.map((row, index) => index === report.xIndex ? report.cells : row),
          });
          return;
        }
        worker.terminate();
        remaining -= 1;
        if (remaining === 0) {
          workers.current = [];
          setResult(previous => previous && { ...previous, running: false, elapsedMs });
        }
      };
      worker.onerror = event => fail(event.message || 'The experiment worker failed to start.');
      worker.postMessage(job);
      return worker;
    });
    workers.current = pool;
  }, [stopWorkers]);

  useEffect(() => stopWorkers, [stopWorkers]);
  return { result, start, cancel };
}
