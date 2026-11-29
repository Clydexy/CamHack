import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SimulatedAcousticBackend, type Bit, type GateType } from '../../engine/acoustic';
import { Card, ModeBadge, Range, Stat } from '../../shared/ui';
import { Canvas } from './Canvas';
import {
  configFor, defaultSettings, findFlips, GATE_TYPES, readGate, readTruthTable, sweepPhase,
  type BitFlip, type GateReading, type GateSettings, type SweepPoint,
} from './gateLab';
import { phaseBetween } from './phasor';
import { drawGateDiagram } from './planeCanvas';

const backend = new SimulatedAcousticBackend();
const yieldToPage = () => new Promise<void>(resolve => window.setTimeout(resolve, 0));
const DIAGRAM_SIZE = 440;
const MINI_SIZE = 132;
const SWEEP_DEGREES_PER_SECOND = 60;
const LIVE_INTERVAL_MS = 160;
const PHASE_PRESETS = [0, 45, 90, 125, 180];

/** Plot scale. It follows the gain sliders only so the view holds still while captures jitter. */
const extentFor = (settings: GateSettings) => Math.max(2.3, 1.12 * (settings.leftGain + settings.rightGain));

const formatInputs = (reading: GateReading) =>
  reading.type === 'NOT' ? `A=${reading.inputs[0]}` : `A=${reading.inputs[0]} B=${reading.inputs[1]}`;
const bitText = (bit: Bit | null) => bit === null ? '–' : String(bit);
const degrees = (value: number) => `${value.toFixed(0)}°`;

function describeFlips(flips: BitFlip[], locus: SweepPoint[] | null): string {
  if (!locus) return 'Measuring…';
  if (flips.length === 0) {
    const bit = locus[0]?.output;
    return `Never: it reads ${bitText(bit ?? null)} at every phase error.`;
  }
  const shown = flips.slice(0, 2).map(flip => `${flip.phase}° (${bitText(flip.from)}→${bitText(flip.to)})`).join(' and ');
  return flips.length > 2 ? `${shown}, then ${flips.length - 2} more crossings from noise` : shown;
}

export function GateExplorer({ active }: { active: boolean }) {
  const [type, setType] = useState<GateType>('AND');
  const [inputs, setInputs] = useState<[Bit, Bit]>([1, 1]);
  const [settings, setSettings] = useState<GateSettings>(defaultSettings);
  const [live, setLive] = useState(false);
  // Null until a sweep starts; then the phase error the animation has reached.
  const [sweptTo, setSweptTo] = useState<number | null>(null);
  const [sweeping, setSweeping] = useState(false);

  const [table, setTable] = useState<GateReading[]>([]);
  const [locus, setLocus] = useState<SweepPoint[] | null>(null);

  const gateInputs = useMemo<Bit[]>(() => type === 'NOT' ? [inputs[0]] : inputs, [type, inputs]);
  const { phase, leftGain, rightGain, noise, jitter, seed } = settings;

  // The four (or two) captures of the truth table under the current conditions.
  useEffect(() => {
    let stale = false;
    void readTruthTable(type, configFor({ phase, leftGain, rightGain, noise, jitter, seed }), backend)
      .then(readings => { if (!stale) setTable(readings); });
    return () => { stale = true; };
  }, [type, phase, leftGain, rightGain, noise, jitter, seed]);

  // The full sweep does not depend on the current phase error, so it is not redone while one animates.
  // It is 361 captures, done in chunks so dragging a slider stays smooth.
  useEffect(() => {
    let stale = false;
    void sweepPhase(type, gateInputs, { phase: 0, leftGain, rightGain, noise, jitter, seed }, backend, { pause: yieldToPage, cancelled: () => stale })
      .then(points => { if (points && !stale) setLocus(points); });
    return () => { stale = true; };
  }, [type, gateInputs, leftGain, rightGain, noise, jitter, seed]);

  // Sweep animation: advance the phase error in whole degrees so each frame is a point of the locus.
  const sweepPosition = useRef(0);
  useEffect(() => {
    if (!sweeping || !active) return;
    let frame = 0; let previous: number | null = null;
    const tick = (now: number) => {
      const elapsed = previous === null ? 0 : Math.min(now - previous, 100);
      previous = now;
      sweepPosition.current = Math.min(360, sweepPosition.current + elapsed / 1000 * SWEEP_DEGREES_PER_SECOND);
      const reached = Math.floor(sweepPosition.current);
      setSettings(current => current.phase === reached ? current : { ...current, phase: reached });
      setSweptTo(reached);
      if (reached >= 360) setSweeping(false); else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [sweeping, active]);

  // "Live" takes a fresh capture several times a second so noise and jitter are visible as motion.
  useEffect(() => {
    if (!live || !active) return;
    const timer = window.setInterval(() => setSettings(current => ({ ...current, seed: current.seed + 1 })), LIVE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [live, active]);

  const paused = !sweeping && sweptTo !== null && sweptTo < 360;
  const toggleSweep = () => {
    if (sweeping) { setSweeping(false); return; }
    if (!paused) {
      sweepPosition.current = 0;
      setSettings(current => ({ ...current, phase: 0 }));
      setSweptTo(0);
    }
    setSweeping(true);
  };
  const stopSweep = () => { setSweeping(false); setSweptTo(null); };
  const change = (patch: Partial<GateSettings>) => {
    // Moving the phase by hand takes over from the animation.
    if (patch.phase !== undefined) stopSweep();
    setSettings(current => ({ ...current, ...patch }));
  };
  const reset = () => { stopSweep(); setLive(false); setSettings(defaultSettings); };

  const reading = table.find(candidate => candidate.inputs.every((bit, n) => bit === gateInputs[n])) ?? null;
  const flips = useMemo(() => locus ? findFlips(locus) : [], [locus]);
  const extent = extentFor(settings);
  const correctCount = table.filter(candidate => candidate.correct).length;

  const drawMain = useCallback((context: CanvasRenderingContext2D) => {
    if (reading) drawGateDiagram(context, DIAGRAM_SIZE, reading, { extent, detailed: true, locus: locus ?? undefined, tracedTo: sweptTo, flips });
  }, [reading, extent, locus, sweptTo, flips]);

  const bothSpeaking = !!reading && reading.left.amplitude > 0.02 && reading.right.amplitude > 0.02;

  return <div className="tab-grid wide-side">
    <Card title="Gate" aside={<ModeBadge mode="simulated"/>}>
      <div className="phasors-field">
        <span className="phasors-field-label">Gate type</span>
        <div className="phasors-segments" role="group" aria-label="Gate type">
          {GATE_TYPES.map(option => <button key={option} type="button" className={option === type ? 'active' : ''}
            aria-pressed={option === type} onClick={() => setType(option)}>{option}</button>)}
        </div>
      </div>
      <div className="phasors-field">
        <span className="phasors-field-label">Input bits</span>
        <div className="tab-row">
          <BitToggle name="A" hint="left speaker" value={inputs[0]} onChange={bit => setInputs([bit, inputs[1]])}/>
          {type === 'NOT'
            ? <span className="tab-note">Right speaker plays a constant reference tone, half a cycle late.</span>
            : <BitToggle name="B" hint="right speaker" value={inputs[1]} onChange={bit => setInputs([inputs[0], bit])}/>}
        </div>
      </div>
      <Range label="Phase error" value={phase} unit="°" onChange={value => change({ phase: value })}/>
      <div className="phasors-presets">
        {PHASE_PRESETS.map(preset => <button key={preset} type="button" className={`ghost-button ${phase === preset ? 'active' : ''}`}
          onClick={() => change({ phase: preset })}>{preset}°</button>)}
      </div>
      <Range label="Left gain" value={leftGain} max={1.5} step={0.05} onChange={value => change({ leftGain: value })}/>
      <Range label="Right gain" value={rightGain} max={1.5} step={0.05} onChange={value => change({ rightGain: value })}/>
      <Range label="Noise" value={noise} max={1} step={0.02} onChange={value => change({ noise: value })}/>
      <Range label="Jitter" value={jitter} max={90} unit="°" onChange={value => change({ jitter: value })}/>
      <div className="tab-row phasors-actions">
        <button type="button" className="primary-button" onClick={toggleSweep}>
          {sweeping ? 'Pause sweep' : paused ? 'Resume sweep' : 'Sweep phase 0° → 360°'}
        </button>
        <button type="button" className={`ghost-button ${live ? 'active' : ''}`} aria-pressed={live} onClick={() => setLive(!live)}>
          {live ? 'Live captures on' : 'Live captures'}
        </button>
        <button type="button" className="ghost-button" onClick={() => change({ seed: seed + 1 })}>New capture</button>
        <button type="button" className="ghost-button" onClick={reset}>Reset</button>
      </div>
      <p className="tab-note">Noise and jitter are drawn fresh for every capture. Turn on live captures to watch them shake the arrows.</p>
    </Card>

    <div className="tab-stack">
      <Card title={`${type} · ${reading ? formatInputs(reading) : ''}`} aside="fitted from the captured samples">
        <div className="phasors-explorer">
          <div>
            <Canvas width={DIAGRAM_SIZE} height={DIAGRAM_SIZE} draw={drawMain} className="phasors-plane"
              label={reading ? `Phasor diagram of ${type} with ${formatInputs(reading)}: sum amplitude ${reading.sum.amplitude.toFixed(2)}, decoded ${bitText(reading.output)}` : 'Phasor diagram'}/>
            <ul className="phasors-legend">
              <li><i style={{ background: 'var(--cyan)' }}/>Left speaker</li>
              <li><i style={{ background: 'var(--amber)' }}/>Right speaker, placed tip to tail</li>
              <li><i style={{ background: 'var(--purple)' }}/>What the microphone hears</li>
              <li><i className="phasors-legend-threshold"/>Threshold: outside reads 1 (shaded), inside reads 0</li>
            </ul>
          </div>
          {reading && <div className="phasors-readout">
            <div className={`phasors-bit ${reading.correct ? 'good' : 'bad'}`}>
              <b>{bitText(reading.output)}</b>
              <span>decoded bit<br/>{reading.correct ? 'matches' : 'should be'} {reading.expected} · {reading.correct ? 'right' : 'WRONG'}</span>
            </div>
            <div className="stat-row">
              <Stat label={`Sum length · threshold ${reading.threshold}`} value={reading.sum.valid ? reading.sum.amplitude.toFixed(2) : '–'}
                tone={reading.correct ? 'good' : 'bad'}/>
              <Stat label="Right vs left angle" value={bothSpeaking ? degrees(phaseBetween(reading.right, reading.left)) : '–'}/>
            </div>
            <div className="stat-row">
              <Stat label="Left length" value={reading.left.amplitude.toFixed(2)}/>
              <Stat label="Right length" value={reading.right.amplitude.toFixed(2)}/>
            </div>
            <div className="phasors-flips">
              <span className="phasors-field-label">Sweeping the phase error, the bit flips at</span>
              <p className="mono">{describeFlips(flips, locus)}</p>
            </div>
            <p className="tab-note">The thin purple curve is where the sum's tip lands at every phase error from 0° to 360°: 361 separate captures. Rings mark the flips.</p>
          </div>}
        </div>
      </Card>

      <Card title="Whole truth table at these settings"
        aside={table.length ? `${correctCount} of ${table.length} right` : undefined}>
        <div className="phasors-strip">
          {table.map(row => <MiniDiagram key={row.inputs.join('')} reading={row} extent={extent}
            selected={row === reading} onSelect={() => setInputs([row.inputs[0], row.inputs[1] ?? inputs[1]])}/>)}
        </div>
      </Card>
    </div>
  </div>;
}

function BitToggle({ name, hint, value, onChange }: { name: string; hint: string; value: Bit; onChange: (bit: Bit) => void }) {
  return <button type="button" className={`phasors-bit-toggle ${value ? 'on' : ''}`} aria-pressed={value === 1}
    aria-label={`Input ${name} (${hint}): ${value}`} onClick={() => onChange(value ? 0 : 1)}>
    <b>{value}</b><span>{name} · {hint}</span>
  </button>;
}

function MiniDiagram({ reading, extent, selected, onSelect }: { reading: GateReading; extent: number; selected: boolean; onSelect: () => void }) {
  const draw = useCallback((context: CanvasRenderingContext2D) => {
    drawGateDiagram(context, MINI_SIZE, reading, { extent, detailed: false });
  }, [reading, extent]);
  const verdict = reading.correct ? 'right' : 'wrong';
  return <button type="button" className={`phasors-mini ${verdict} ${selected ? 'selected' : ''}`} onClick={onSelect}
    aria-pressed={selected} title="Show this input combination above">
    <Canvas width={MINI_SIZE} height={MINI_SIZE} draw={draw}
      label={`${reading.type} ${formatInputs(reading)} decodes ${bitText(reading.output)}, expected ${reading.expected}: ${verdict}`}/>
    <span className="phasors-mini-caption mono">{formatInputs(reading)} → {bitText(reading.output)}</span>
    <span className={`phasors-verdict ${verdict}`}>{reading.correct ? '✓ RIGHT' : `✗ WRONG · WANT ${reading.expected}`}</span>
  </button>;
}
