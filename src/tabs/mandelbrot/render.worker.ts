// Renders spans of pixels off the main thread. One job at a time; the main thread hands out
// spans in scanline order and stops handing them out to cancel.
import { fixedFormat } from './fixedPoint';
import { AcousticExecutor, buildIteration, newWires, type IterationCircuit } from './iteration';
import { renderPixel, type RenderJob } from './job';

export type WorkerRequest =
  | { kind: 'job'; job: RenderJob }
  | { kind: 'span'; from: number; to: number };

export interface SpanResult {
  jobId: number;
  from: number;
  /** Iterations survived, one per pixel of the span. */
  counts: Uint16Array;
  gates: number;
  errors: number;
  /** Time this worker spent computing the span. */
  ms: number;
}

// The DOM typings describe a window; this file runs in a dedicated worker.
interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: SpanResult, transfer: Transferable[]): void;
}
const scope = self as unknown as WorkerScope;

const executor = new AcousticExecutor();
let job: RenderJob | null = null;
let circuit: IterationCircuit | null = null;
let wires = new Uint8Array(0);

scope.onmessage = ({ data }) => {
  if (data.kind === 'job') {
    job = data.job;
    circuit = buildIteration(fixedFormat(job.bits));
    wires = newWires(circuit.net);
    return;
  }
  if (!job || !circuit) return;
  const { from, to } = data;
  const counts = new Uint16Array(to - from);
  const gatesBefore = executor.gates, errorsBefore = executor.errors;
  const started = performance.now();
  for (let index = from; index < to; index++) counts[index - from] = renderPixel(job, circuit, executor, wires, index);
  scope.postMessage({
    jobId: job.id, from, counts,
    gates: executor.gates - gatesBefore,
    errors: executor.errors - errorsBefore,
    ms: performance.now() - started,
  }, [counts.buffer]);
};
