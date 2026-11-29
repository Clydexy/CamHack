import { useCallback, useEffect, useRef, useState } from 'react';
import { bridgeAvailable, stopTool, streamTool } from '../../shared/bridge';
import { Card, ModeBadge } from '../../shared/ui';
import { mixDrives } from './drives';
import { failedRun, latestPrediction, latestScores, NO_RUN, reduceEvent, runnerParams, type HardwareRun } from './hardware';
import { argmax } from './model';
import { referenceScores } from './reference';
import { ScoreChart } from './ScoreChart';

const STATUS: Record<HardwareRun['status'], string> = {
  idle: 'Plays about six seconds of quiet chords. Keep the laptop and the room still.',
  calibrating: 'Calibrating the ten carriers: left speaker alone, then right speaker alone…',
  listening: 'Playing the drive chords and reading the microphone…',
  done: 'Median of the chords heard.',
  failed: '',
};

// Offered only when the local audio bridge is running (npm run physical).
export function HardwareCard({ pixels, active }: { pixels: Float32Array; active: boolean }) {
  const [available, setAvailable] = useState(false);
  const [run, setRun] = useState(NO_RUN);
  // The drawing the current run was started with; the pad may change while it plays.
  const [played, setPlayed] = useState<Float32Array | null>(null);
  const current = useRef<{ id: string; abort: AbortController } | null>(null);

  useEffect(() => {
    const probe = new AbortController();
    void bridgeAvailable(probe.signal).then(found => { if (!probe.signal.aborted) setAvailable(found); });
    return () => probe.abort();
  }, []);

  const stop = useCallback(() => {
    const running = current.current;
    if (!running) return;
    current.current = null;
    running.abort.abort();
    void stopTool(running.id).catch(() => undefined);
    setRun(NO_RUN);
  }, []);
  // The speakers belong to whichever tab is showing.
  useEffect(() => { if (!active) stop(); }, [active, stop]);
  useEffect(() => stop, [stop]);

  const start = () => {
    stop();
    const running = { id: crypto.randomUUID(), abort: new AbortController() };
    current.current = running;
    setPlayed(pixels);
    setRun({ ...NO_RUN, status: 'calibrating' });
    const mine = () => current.current === running;
    streamTool('neuron', runnerParams(pixels), running.id, running.abort.signal, event => { if (mine()) setRun(previous => reduceEvent(previous, event)); })
      .catch((error: unknown) => { if (mine()) setRun(failedRun(error instanceof Error ? error.message : 'The run failed.')); })
      .finally(() => { if (mine()) current.current = null; });
  };

  if (!available) return null;
  const busy = run.status === 'calibrating' || run.status === 'listening';
  const scores = latestScores(run);
  const prediction = latestPrediction(run);
  const reference = played && referenceScores(played);

  // Only the runner's last line says whether it used the speakers or its synthetic room.
  const source = run.status === 'done' ? <ModeBadge mode={run.simulated ? 'simulated' : 'physical'}/> : undefined;

  return <Card title="The same chord on real speakers" aside={source}>
    <div className="tab-row">
      <button className="primary-button" disabled={busy} onClick={start}>Run on speakers</button>
      {busy && <button className="ghost-button" onClick={stop}>Stop</button>}
      <span className="tab-note" role="status">
        {run.status === 'failed' ? run.message : STATUS[run.status]}
        {run.status === 'listening' && ` ${Math.min(run.readings.length, run.expected)}/${run.expected}`}
      </span>
    </div>
    {scores && prediction !== null && played && reference && <>
      <ScoreChart acoustic={scores} reference={reference} drives={mixDrives(played)}
        prediction={prediction} referencePrediction={argmax(reference)}/>
      <p className="tab-note neuron-caption">Purple bars are the scores read from the microphone for the drawing as it was
        when the run started; grey bars are its dot products. The runner calibrates each carrier's loudness and cancelling
        phase first, then reads every score along a left-speaker pilot chord, as the simulation does.</p>
    </>}
  </Card>;
}
