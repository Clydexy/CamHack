// Runs sweeps on a small pool of workers, keeps the latest result per kind for the whole
// session, and remembers finished sweeps across reloads.
import { useSyncExternalStore } from 'react';
import { model, training } from './model';
import { cliffMidpoints, insertPoint, PRODUCT_COUNT, SWEEP_AXIS, type CurveId, type SweepKind, type SweepResult } from './sweep';
import type { SweepAnswer, SweepTask } from './sweep.worker';

export interface SweepState extends SweepResult {
  status: 'idle' | 'running' | 'done' | 'failed';
  done: number;
  total: number;
  fromCache: boolean;
  error?: string;
}

const IDLE: SweepState = { classifier: [], multiplier: [], status: 'idle', done: 0, total: 0, fromCache: false };
const states: Record<SweepKind, SweepState> = { phase: IDLE, jitter: IDLE, skew: IDLE };
const listeners = new Set<() => void>();

function publish(kind: SweepKind, state: SweepState) {
  states[kind] = state;
  listeners.forEach(listener => listener());
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function useSweep(kind: SweepKind): SweepState {
  return useSyncExternalStore(subscribe, () => states[kind]);
}

// Bump when the measurement itself changes; retrained weights change the key on their own.
const MEASUREMENT_VERSION = 1;

function fingerprint(): string {
  const text = JSON.stringify([MEASUREMENT_VERSION, model, training, SWEEP_AXIS, PRODUCT_COUNT]);
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16);
}
const cacheKey = (kind: SweepKind) => `phase-shift.neuron.sweep.${kind}.${fingerprint()}`;

function readCache(kind: SweepKind): SweepResult | null {
  try {
    const stored = JSON.parse(localStorage.getItem(cacheKey(kind)) ?? 'null') as SweepResult | null;
    return stored && Array.isArray(stored.classifier) && Array.isArray(stored.multiplier) ? stored : null;
  } catch { return null; }
}

function writeCache(kind: SweepKind, result: SweepResult) {
  try { localStorage.setItem(cacheKey(kind), JSON.stringify(result)); } catch { /* storage is optional */ }
}

const poolSize = () => Math.max(2, Math.min(6, (navigator.hardwareConcurrency || 4) - 2));

type Job = Omit<SweepTask, 'id'>;

// Starts the sweep unless it is already running or finished. `force` measures again even if
// a result is cached.
export function startSweep(kind: SweepKind, force = false) {
  if (states[kind].status === 'running' || (states[kind].status === 'done' && !force)) return;
  const cached = force ? null : readCache(kind);
  if (cached) {
    const count = cached.classifier.length + cached.multiplier.length;
    publish(kind, { ...cached, status: 'done', done: count, total: count, fromCache: true });
    return;
  }

  let result: SweepResult = { classifier: [], multiplier: [] };
  // Both curves grow from left to right together.
  const queue: Job[] = SWEEP_AXIS.flatMap(x => (['multiplier', 'classifier'] as CurveId[]).map(curve => ({ kind, curve, x })));
  const running = new Map<number, Job>();
  let total = queue.length; let done = 0; let nextId = 0;
  const report = (status: SweepState['status'], error?: string) =>
    publish(kind, { ...result, status, done, total, fromCache: false, error });

  let workers: Worker[] = [];
  const idle: Worker[] = [];
  const stop = () => { workers.forEach(worker => worker.terminate()); workers = []; };
  const fail = (message: string) => { stop(); report('failed', message); };

  const pump = () => {
    while (idle.length && queue.length) {
      const job = queue.shift()!;
      const id = nextId++;
      running.set(id, job);
      idle.pop()!.postMessage({ id, ...job } satisfies SweepTask);
    }
    if (!queue.length && !running.size) {
      stop();
      writeCache(kind, result);
      report('done');
    }
  };

  const busy = (curve: CurveId) => queue.some(job => job.curve === curve) || [...running.values()].some(job => job.curve === curve);

  const receive = (worker: Worker, answer: SweepAnswer) => {
    const job = running.get(answer.id);
    if (!job) return;
    running.delete(answer.id);
    idle.push(worker);
    result = { ...result, [job.curve]: insertPoint(result[job.curve], { x: job.x, y: answer.y }) };
    done++;
    // The multiplier fails in steps. Once a round of its points is in, bisect each step.
    if (job.curve === 'multiplier' && !busy('multiplier')) {
      const refinements = cliffMidpoints(result.multiplier).map(x => ({ kind, curve: 'multiplier' as CurveId, x }));
      queue.unshift(...refinements);
      total += refinements.length;
    }
    report('running');
    pump();
  };

  report('running');
  try {
    workers = Array.from({ length: poolSize() }, () => new Worker(new URL('./sweep.worker.ts', import.meta.url), { type: 'module' }));
  } catch (error) {
    fail(error instanceof Error ? error.message : 'Workers are unavailable.');
    return;
  }
  for (const worker of workers) {
    worker.onmessage = ({ data }: MessageEvent<SweepAnswer>) => receive(worker, data);
    worker.onerror = event => fail(event.message || 'A sweep worker stopped.');
    idle.push(worker);
  }
  pump();
}
