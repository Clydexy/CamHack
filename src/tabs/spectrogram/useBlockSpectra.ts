import { useEffect, useMemo, useState } from 'react';
import { hasSpectra, pendingColumns, spectraOf } from './blockSpectra';
import type { CaptureBlock } from './blocks';

const SLICE_MS = 10;

// Spectrogram columns for a list of blocks, in order. Blocks seen before are served from a
// cache; new ones are analysed a few milliseconds at a time (silent until done), so opening
// the tab on a long hardware run does not stall the page.
export function useBlockSpectra(blocks: CaptureBlock[], enabled: boolean): Float32Array[] {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let timer = 0;
    const work = () => {
      const deadline = performance.now() + SLICE_MS;
      let computed = false;
      for (const block of blocks) {
        if (hasSpectra(block)) continue;
        if (performance.now() > deadline) { timer = window.setTimeout(work, 0); break; }
        spectraOf(block);
        computed = true;
      }
      if (computed) setVersion(previous => previous + 1);
    };
    work();
    return () => window.clearTimeout(timer);
  }, [blocks, enabled]);
  // `version` is a dependency because finished spectra appear in the cache, not in `blocks`.
  return useMemo(() => blocks.flatMap(block => hasSpectra(block) ? spectraOf(block) : pendingColumns), [blocks, version]);
}
