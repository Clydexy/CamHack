import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

// Width of an element in CSS pixels, so a chart can lay itself out at its real size and
// keep its text the same size on any screen. A hidden tab reports 0; the last width is kept.
export function useWidth<T extends HTMLElement>(initial = 720): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(initial);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const measured = Math.round(entry.contentRect.width);
      if (measured > 0) setWidth(measured);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}
