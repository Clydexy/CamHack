// "Run on speakers": the same multiplication on the real hardware through the Python bridge,
// with retries and pilots but one carrier. Renders nothing unless the bridge is running.
import { useEffect, useReducer, useRef, useState } from 'react';
import { bridgeAvailable, stopTool, streamTool } from '../../shared/bridge';
import { ModeBadge } from '../../shared/ui';
import { hardwareEvent, idleHardwareRun, runnerParams, type HardwareRunState } from './hardware';
import type { StrategyParams } from './model';

type Action = { kind: 'event'; event: Parameters<typeof hardwareEvent>[1] } | { kind: 'end'; phase: 'stopped' | 'failed'; message: string };

function reduce(state: HardwareRunState, action: Action): HardwareRunState {
  return action.kind === 'event' ? hardwareEvent(state, action.event) : { ...state, phase: action.phase, message: action.message };
}

export function HardwareRun({ a, b, params, active }: { a: number; b: number; params: StrategyParams; active: boolean }) {
  const [available, setAvailable] = useState(false);
  const [state, dispatch] = useReducer(reduce, idleHardwareRun);
  const current = useRef<{ id: string; controller: AbortController } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    bridgeAvailable(controller.signal).then(setAvailable);
    return () => controller.abort();
  }, []);

  const stop = () => {
    const run = current.current;
    if (!run) return;
    current.current = null;
    run.controller.abort();
    void stopTool(run.id).catch(() => undefined);
    dispatch({ kind: 'end', phase: 'stopped', message: 'Stopped.' });
  };
  // The speakers must not keep playing behind another tab, or after this one is closed.
  useEffect(() => { if (!active) stop(); }, [active]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => stop, []); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async () => {
    const run = { id: `robustness-${Date.now()}`, controller: new AbortController() };
    current.current = run;
    dispatch({ kind: 'event', event: { event: 'calibrating', seconds: 0 } });
    try {
      await streamTool('robustness', runnerParams(a, b, params), run.id, run.controller.signal, event => dispatch({ kind: 'event', event }));
    } catch (error) {
      if (current.current === run) dispatch({ kind: 'end', phase: 'failed', message: error instanceof Error ? error.message : String(error) });
    } finally {
      if (current.current === run) current.current = null;
    }
  };

  if (!available) return null;
  const busy = state.phase === 'calibrating' || state.phase === 'running';
  const { result } = state;
  return <div className="robustness-hardware">
    <div className="tab-row">
      {busy
        ? <button className="ghost-button" onClick={stop}>Stop</button>
        : <button className="primary-button" onClick={start}>Run {a} × {b} on speakers</button>}
      <ModeBadge mode="physical"/>
      <span className="tab-note mono">{statusLine(state)}</span>
    </div>
    <p className="tab-note">
      One carrier at 2.2 kHz with retries and pilots from the settings on the left; 16 spare segments are reserved for retries before playback starts.
      Keep hands away from the laptop while it plays.
    </p>
    {state.gates.length > 0 && <div className="robustness-hardware-gates">
      {state.gates.map(gate => <i key={gate.id} title={`${gate.id}: ${gate.attempts} capture${gate.attempts > 1 ? 's' : ''}${gate.doubtful ? ', still inside the margin' : ''}`}
        className={`${result?.divergences.includes(gate.id) ? 'wrong' : ''} ${gate.attempts > 1 ? 'retried' : ''}`}>{gate.output}</i>)}
    </div>}
    {result && <p className="tab-note robustness-claim">
      Speakers computed <b>{result.product}</b>; the digital reference is {result.reference}{result.matches ? ', so the product is right' : `, with ${result.divergences.length} gates diverging`}.
      {' '}{result.retries} of {result.spares} spare segments went on retries; the run used {result.secondsUsed.toFixed(1)} s of its {state.scheduledSeconds.toFixed(1)} s schedule.
    </p>}
  </div>;
}

function statusLine(state: HardwareRunState): string {
  switch (state.phase) {
    case 'calibrating': return 'calibrating the speakers…';
    case 'running': return `gate ${state.gates.length} of 64 · speakers add at ${state.constructivePhase}° · ${state.pilots} pilot pairs`;
    case 'complete': return 'finished';
    case 'idle': return '';
    default: return state.message;
  }
}
