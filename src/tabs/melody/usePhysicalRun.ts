// Starts and follows a run on the real speakers. Offered only when the local audio bridge exists.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Circuit } from '../../engine/circuit';
import { bridgeAvailable, stopTool, streamTool } from '../../shared/bridge';
import { applyEvent, beginPhysicalRun, type PhysicalRun } from './physical';
import { scheduleSong } from './schedule';
import type { Song } from './songs';

export function usePhysicalRun() {
  const [available, setAvailable] = useState(false);
  const [run, setRun] = useState<PhysicalRun | null>(null);
  const session = useRef<{ id: string; abort: AbortController } | null>(null);

  useEffect(() => {
    const probe = new AbortController();
    void bridgeAvailable(probe.signal).then(found => { if (!probe.signal.aborted) setAvailable(found); });
    return () => probe.abort();
  }, []);

  const stop = useCallback(() => {
    const current = session.current;
    if (!current) return;
    session.current = null;
    current.abort.abort();
    void stopTool(current.id).catch(() => undefined);
    setRun(previous => previous && (previous.status === 'calibrating' || previous.status === 'playing') ? { ...previous, status: 'stopped' } : previous);
  }, []);

  const start = useCallback((circuit: Circuit, song: Song, a: number, b: number) => {
    if (session.current) return;
    const current = { id: crypto.randomUUID(), abort: new AbortController() };
    session.current = current;
    const mine = () => session.current === current;
    setRun(beginPhysicalRun(circuit, scheduleSong(circuit, song, { wholeBeats: true }), a, b));
    streamTool('melody', { a, b, width: circuit.outputs.length / 2, song: song.id }, current.id, current.abort.signal,
      event => { if (mine()) setRun(previous => previous && applyEvent(previous, event)); })
      .catch((error: unknown) => {
        if (mine()) setRun(previous => previous && { ...previous, status: 'failed', message: error instanceof Error ? error.message : String(error) });
      })
      .finally(() => { if (mine()) session.current = null; });
  }, []);

  const dismiss = useCallback(() => { stop(); setRun(null); }, [stop]);
  useEffect(() => stop, [stop]);

  return { available, run, start, stop, dismiss };
}
