// React state for the render on screen: the acoustic picture as it arrives, the reference
// picture, and the running tally.
import { useCallback, useEffect, useRef, useState } from 'react';
import { pixelCount, referenceImage, type RenderJob } from './job';
import { UNRENDERED } from './palette';
import { RenderSession, workerCount, type Progress } from './renderSession';

export interface RenderState {
  job: RenderJob;
  /** Acoustic escape counts; UNRENDERED where the scan has not arrived. Mutated in place. */
  counts: Uint16Array;
  reference: Uint16Array;
  /** Rendered pixels whose count differs from the reference. */
  wrong: number;
  progress: Progress;
}

const PUBLISH_MS = 50;

/** `visible` is false while another tab is showing: the render carries on, repaints wait. */
export function useRender(visible: boolean) {
  const [state, setState] = useState<RenderState | null>(null);
  const session = useRef<RenderSession | null>(null);
  const timer = useRef(0);
  const shown = useRef(visible);
  const publishLatest = useRef<(() => void) | null>(null);

  useEffect(() => {
    shown.current = visible;
    if (visible) publishLatest.current?.();
  }, [visible]);

  const stop = useCallback(() => session.current?.cancel(), []);

  const start = useCallback((job: RenderJob) => {
    session.current?.cancel();
    const live: RenderState = {
      job,
      counts: new Uint16Array(pixelCount(job)).fill(UNRENDERED),
      reference: referenceImage(job),
      wrong: 0,
      progress: { pixels: 0, gates: 0, errors: 0, elapsedMs: 0, workers: workerCount(), state: 'running' },
    };
    // Spans arrive in bursts, so publish at most every PUBLISH_MS. A timer rather than an
    // animation frame: frames stop when the window is hidden, and the tally should not.
    const publish = () => {
      clearTimeout(timer.current);
      timer.current = 0;
      setState({ ...live });
    };
    const current = new RenderSession(job, {
      onSpan(from, counts) {
        live.counts.set(counts, from);
        for (let i = 0; i < counts.length; i++) if (counts[i] !== live.reference[from + i]) live.wrong++;
      },
      onProgress(progress) {
        if (session.current !== current) return;
        live.progress = progress;
        if (progress.state !== 'running') publish();
        else if (shown.current && !timer.current) timer.current = window.setTimeout(publish, PUBLISH_MS);
      },
    });
    session.current = current;
    publishLatest.current = publish;
    publish();
  }, []);

  useEffect(() => () => {
    session.current?.cancel();
    clearTimeout(timer.current);
  }, []);

  return { state, start, stop };
}
