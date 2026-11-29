// Source B: a synthetic performance. A 4-bit multiplier where every gate plays the next note
// of a pentatonic scale, rendered to samples (never played) and shown as a score, or replayed
// through the same scrolling view the live microphone uses.
import { useEffect, useMemo, useState } from 'react';
import { Card, ModeBadge, Stat } from '../../shared/ui';
import { axisFor, describePitch } from './axis';
import { MAX_DISPLAY_HZ } from './blockSpectra';
import { GateDetail } from './GateDetail';
import { frameProducer, liveBinHz, replayReader } from './live';
import { performGates, type SyntheticPerformance } from './performance';
import { noteLane, UNIT_CEILING_DB, UNIT_REFERENCE, type SourceProps } from './settings';
import { runSliced } from './slices';
import { SpectrogramCanvas } from './SpectrogramCanvas';
import { stftAsync, type Spectrogram } from './stft';
import { WaterfallPanel } from './WaterfallPanel';

const GATE_MS = 250;
const FRAME = 2048;
// 10 ms at 48 kHz: every gate spans exactly 25 columns.
const HOP = 480;

interface Score { tune: SyntheticPerformance; spectrogram: Spectrogram }

// Synthesises and analyses the performance in short slices, reporting progress. The two
// stages take a similar time, so each counts for half.
function useScore(a: number, b: number, enabled: boolean) {
  const [score, setScore] = useState<Score | null>(null);
  const [progress, setProgress] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    setProgress(0);
    void (async () => {
      const tune = await runSliced(performGates(a, b, { gateMs: GATE_MS }), signal);
      setProgress(0.5);
      const spectrogram = await stftAsync(tune.audio,
        { size: FRAME, hop: HOP, sampleRate: tune.sampleRate, centered: true, maxFrequency: MAX_DISPLAY_HZ },
        { signal, onProgress: fraction => setProgress(0.5 + fraction / 2) });
      setScore({ tune, spectrogram });
    })().catch(error => { if (!signal.aborted) throw error; });
    return () => controller.abort();
  }, [a, b, enabled]);
  const current = !!score && score.tune.a === a && score.tune.b === b;
  return { score, rendering: !current, progress };
}

function OperandInput({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return <label className="tab-select spectrogram-operand">{label}
    <input type="number" min={0} max={15} value={value}
      onChange={event => onChange(Math.max(0, Math.min(15, Math.round(+event.target.value) || 0)))}/>
  </label>;
}

export function ScoreView({ active, scale, rangeDb }: SourceProps) {
  const [a, setA] = useState(13);
  const [b, setB] = useState(11);
  const [mode, setMode] = useState<'score' | 'replay'>('score');
  const [replay, setReplay] = useState(0);
  const [selected, setSelected] = useState<number | null>(null);
  // Nothing is rendered until the tab has been shown once.
  const [started, setStarted] = useState(active);
  useEffect(() => { if (active) setStarted(true); }, [active]);
  const { score, rendering, progress } = useScore(a, b, started);

  const tune = score?.tune ?? null;
  const producer = useMemo(
    () => tune && mode === 'replay' ? frameProducer(replayReader(tune.audio, tune.sampleRate), tune.sampleRate) : null,
    // `replay` restarts the stream from the first gate.
    [tune, mode, replay]);

  const floorDb = UNIT_CEILING_DB - rangeDb;
  const badge = <ModeBadge mode="simulated"/>;
  if (!score || !tune) {
    return <Card title="Synthetic performance" aside={badge}>
      <p className="tab-note" role="status">Rendering the performance… {Math.round(progress * 100)}%</p>
    </Card>;
  }

  const { blocks, carriers, sampleRate, samplesPerGate } = tune;
  const axis = axisFor(scale, carriers, sampleRate / 2);
  const lanes = carriers.map(noteLane);
  const gateSeconds = samplesPerGate / sampleRate;
  const notesPlayed = blocks.filter(block => (block.gates[0].amplitude ?? 0) > 0.25).length;
  const chosen = selected !== null && selected < blocks.length ? selected : null;

  return <>
    <Card title="Synthetic performance: a tune made of gates" aside={badge}>
      <div className="tab-stack">
        <div className="tab-row spectrogram-toolbar">
          <OperandInput label="A (0–15)" value={a} onChange={setA}/>
          <OperandInput label="B (0–15)" value={b} onChange={setB}/>
          <div className="spectrogram-segmented" role="group" aria-label="View">
            <button className={`ghost-button ${mode === 'score' ? 'active' : ''}`} aria-pressed={mode === 'score'} onClick={() => setMode('score')}>Whole score</button>
            <button className={`ghost-button ${mode === 'replay' ? 'active' : ''}`} aria-pressed={mode === 'replay'}
              onClick={() => { setMode('replay'); setReplay(count => count + 1); }}>Replay as waterfall</button>
          </div>
          {rendering && <span className="tab-note" role="status">Rendering… {Math.round(progress * 100)}%</span>}
        </div>
        <div className="stat-row">
          <Stat label="Operands" value={`${tune.a} × ${tune.b}`}/>
          <Stat label="Product read from sound" value={tune.product ?? '—'} tone={tune.product === tune.expected ? 'good' : 'bad'}/>
          <Stat label="Gates" value={blocks.length}/>
          <Stat label="Notes sounded · rests" value={`${notesPlayed} · ${blocks.length - notesPlayed}`}/>
          <Stat label="Scale" value={`${describePitch(carriers[0]).note}–${describePitch(carriers[carriers.length - 1]).note}`}/>
          <Stat label="Length" value={`${(blocks.length * gateSeconds).toFixed(0)} s`}/>
        </div>
        {mode === 'score'
          ? <SpectrogramCanvas active={active} binHz={score.spectrogram.binHz} axis={axis} floorDb={floorDb} ceilDb={UNIT_CEILING_DB}
              lanes={lanes} levelReference={UNIT_REFERENCE}
              ariaLabel={`Spectrogram of a synthetic ${tune.a} × ${tune.b} multiplier run, one note per gate`}
              timeline={{
                kind: 'blocks', columns: score.spectrogram.columns, columnsPerBlock: samplesPerGate / HOP, totalBlocks: blocks.length,
                labels: blocks.map(block => block.label), flags: blocks.map(block => block.flag), secondsPerBlock: gateSeconds,
                selected: chosen, onSelect: setSelected,
                describeTime: (index, fraction) => `${((index + fraction) * gateSeconds).toFixed(2)} s · ${blocks[index].label}`,
              }}/>
          : <WaterfallPanel active={active} producer={producer} streamKey={`${tune.a}×${tune.b}/${replay}`}
              binHz={liveBinHz(sampleRate)} axis={axis} floorDb={floorDb} ceilDb={UNIT_CEILING_DB} lanes={lanes}
              levelReference={UNIT_REFERENCE} notice="Starting the replay…"
              ariaLabel="Scrolling spectrogram replaying the synthetic performance in real time, silently"/>}
        <p className="tab-note">
          No sound is played and no microphone is used: the stereo samples are rendered offline, mixed to mono as left + right, and every bit is
          decoded from that mix before it feeds the next gate. Each gate lasts {GATE_MS} ms on the next note of a C major pentatonic scale.
          A loud note is two speakers agreeing (1 AND 1), a soft one a single speaker, and a rest is either two zeros or an XOR whose
          speakers cancelled.
        </p>
      </div>
    </Card>
    {mode === 'score' && <GateDetail block={chosen === null ? null : blocks[chosen]} axis={axis} floorDb={floorDb} ceilDb={UNIT_CEILING_DB} badge={badge}/>}
  </>;
}
