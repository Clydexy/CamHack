// React binding for Transport: drives it from animation frames and mirrors its state.
import { useCallback, useEffect, useRef, useState } from 'react';
import { reachedSlots, Transport, type TransportHost, type TransportStatus } from './transport';

// Animation frames stop in a hidden page; this timer keeps the run moving there.
const WATCHDOG_MS = 80;

export function useTransport(host: TransportHost) {
  const latest = useRef(host);
  latest.current = host;
  const [transport] = useState(() => new Transport(() => latest.current));
  const [state, setState] = useState<{ status: TransportStatus; position: number }>({ status: 'idle', position: 0 });
  const sync = useCallback(() => setState({ status: transport.status, position: transport.position }), [transport]);

  useEffect(() => {
    if (state.status !== 'playing') return;
    let frame = 0; let watchdog = 0;
    const beat = () => {
      cancelAnimationFrame(frame); clearTimeout(watchdog);
      transport.tick();
      sync();
      frame = requestAnimationFrame(beat);
      watchdog = window.setTimeout(beat, WATCHDOG_MS);
    };
    beat();
    return () => { cancelAnimationFrame(frame); clearTimeout(watchdog); };
  }, [state.status, transport, sync]);

  const { slots, totalBeats } = host;
  useEffect(() => { transport.retarget(); sync(); }, [slots, totalBeats, transport, sync]);

  const play = useCallback(() => { transport.play(); sync(); }, [transport, sync]);
  const pause = useCallback(() => { transport.pause(); sync(); }, [transport, sync]);
  const step = useCallback(() => { transport.step(); sync(); }, [transport, sync]);
  const reset = useCallback(() => { transport.reset(); sync(); }, [transport, sync]);
  const finish = useCallback(() => { transport.finish(); sync(); }, [transport, sync]);

  return { ...state, reached: reachedSlots(state.status, state.position, slots), play, pause, step, reset, finish };
}
