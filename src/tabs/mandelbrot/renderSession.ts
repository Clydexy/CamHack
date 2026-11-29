// Runs one render across a pool of workers and reports spans as they finish.
import { pixelCount, type RenderJob } from './job';
import type { SpanResult, WorkerRequest } from './render.worker';

export interface Progress {
  pixels: number;
  gates: number;
  errors: number;
  /** Wall-clock time since the render started (frozen once it finishes or is cancelled). */
  elapsedMs: number;
  workers: number;
  state: 'running' | 'finished' | 'cancelled' | 'failed';
  message?: string;
}

export interface SessionEvents {
  onSpan(from: number, counts: Uint16Array): void;
  onProgress(progress: Progress): void;
}

// Spans each worker holds at a time. More than one, so that a worker never idles while the
// main thread (busy with another tab, say) gets round to handing it the next.
const QUEUED_SPANS = 3;

export function workerCount(): number {
  const cores = typeof navigator === 'undefined' ? 4 : navigator.hardwareConcurrency || 4;
  return Math.max(1, Math.min(8, cores - 1));
}

export class RenderSession {
  private readonly workers: Worker[] = [];
  private readonly total: number;
  private readonly spanSize: number;
  private readonly started = performance.now();
  private nextPixel = 0;
  private readonly progress: Progress;

  constructor(readonly job: RenderJob, private readonly events: SessionEvents) {
    this.total = pixelCount(job);
    // Short spans keep the scan visibly moving even where every pixel runs to the limit.
    this.spanSize = Math.max(4, Math.ceil(job.width / 8));
    this.progress = { pixels: 0, gates: 0, errors: 0, elapsedMs: 0, workers: workerCount(), state: 'running' };
    for (let i = 0; i < this.progress.workers; i++) this.workers.push(this.spawn());
  }

  /** Stops at once: spans in flight are abandoned. */
  cancel() {
    if (this.progress.state !== 'running') return;
    this.finish('cancelled');
  }

  private spawn(): Worker {
    const worker = new Worker(new URL('./render.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<SpanResult>) => this.receive(worker, event.data);
    worker.onerror = event => this.finish('failed', event.message || 'A render worker stopped unexpectedly.');
    this.send(worker, { kind: 'job', job: this.job });
    for (let i = 0; i < QUEUED_SPANS; i++) this.assign(worker);
    return worker;
  }

  private send(worker: Worker, request: WorkerRequest) {
    worker.postMessage(request);
  }

  private assign(worker: Worker) {
    if (this.nextPixel >= this.total) return;
    const from = this.nextPixel;
    this.nextPixel = Math.min(this.total, from + this.spanSize);
    this.send(worker, { kind: 'span', from, to: this.nextPixel });
  }

  private receive(worker: Worker, result: SpanResult) {
    if (this.progress.state !== 'running' || result.jobId !== this.job.id) return;
    this.progress.pixels += result.counts.length;
    this.progress.gates += result.gates;
    this.progress.errors += result.errors;
    this.events.onSpan(result.from, result.counts);
    if (this.progress.pixels >= this.total) this.finish('finished');
    else {
      this.assign(worker);
      this.report();
    }
  }

  private finish(state: Progress['state'], message?: string) {
    if (this.progress.state !== 'running') return;
    this.progress.state = state;
    this.progress.message = message;
    for (const worker of this.workers) worker.terminate();
    this.workers.length = 0;
    this.report();
  }

  private report() {
    this.progress.elapsedMs = performance.now() - this.started;
    this.events.onProgress({ ...this.progress });
  }
}
