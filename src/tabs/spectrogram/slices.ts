// Runs long computations in short slices so the page stays responsive.

export const nextTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));

// Drives a generator to completion, yielding to the event loop whenever `sliceMs` of work has
// been done. The generator should yield often (after each small unit of work). Rejects with
// the signal's reason if aborted between slices.
export async function runSliced<T>(work: Generator<unknown, T>, signal?: AbortSignal, sliceMs = 8): Promise<T> {
  for (;;) {
    const deadline = performance.now() + sliceMs;
    do {
      const step = work.next();
      if (step.done) return step.value;
    } while (performance.now() < deadline);
    await nextTask();
    signal?.throwIfAborted();
  }
}

// Drives a generator to completion without pausing.
export function runToEnd<T>(work: Generator<unknown, T>): T {
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
  }
}
