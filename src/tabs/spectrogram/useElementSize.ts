import { useEffect, useState, type RefObject } from 'react';

export interface ElementSize { width: number; height: number; ratio: number }

// CSS size of an element plus the device pixel ratio, kept current through resizes, zoom
// and moves between screens, so a canvas can match its backing store to real pixels.
export function useElementSize(ref: RefObject<HTMLElement | null>): ElementSize {
  const [size, setSize] = useState<ElementSize>({ width: 0, height: 0, ratio: 1 });
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const next = { width: element.clientWidth, height: element.clientHeight, ratio: window.devicePixelRatio || 1 };
      setSize(previous => previous.width === next.width && previous.height === next.height && previous.ratio === next.ratio ? previous : next);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    // A resolution media query matches one ratio only, so it has to be re-armed after every change.
    let query: MediaQueryList | null = null;
    const onRatioChange = () => { measure(); watchRatio(); };
    const watchRatio = () => {
      query?.removeEventListener('change', onRatioChange);
      query = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      query.addEventListener('change', onRatioChange);
    };
    watchRatio();
    measure();
    return () => {
      observer.disconnect();
      query?.removeEventListener('change', onRatioChange);
    };
  }, [ref]);
  return size;
}
