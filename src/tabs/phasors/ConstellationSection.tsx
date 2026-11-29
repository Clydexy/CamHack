import { useCallback, useEffect, useMemo, useState, type MouseEvent } from 'react';
import { SimulatedAcousticBackend } from '../../engine/acoustic';
import { Card, ModeBadge, Range, Stat } from '../../shared/ui';
import type { MultiplierRun } from '../../shared/runStore';
import { Canvas } from './Canvas';
import {
  buildConstellation, defaultLocalRun, runLocalMultiplier,
  type ConstellationPoint, type LocalRunSettings, type PhaseReference, type RunSource,
} from './constellation';
import { drawConstellation, pointsNear } from './constellationCanvas';
import type { PlaneView } from './planeCanvas';

const backend = new SimulatedAcousticBackend();
const SIZE = 440;
const LISTED = 6;

const angleNotes: Record<PhaseReference, string> = {
  carrier: 'Angle is measured against the carrier as it was generated: 0° is in step with the tone sent to the left speaker. '
    + 'The simulation adds no unknown delay on the way to the microphone, so nothing has to be removed.',
  'left-only': 'A real microphone hears every tone late, by the speaker-to-microphone delay plus the audio round trip, so its '
    + 'raw phase is arbitrary. Each point is turned so that 0° is the left speaker heard on its own: the average of this run\'s '
    + 'left-only gates, per carrier. A right-only gate at 0° means the speakers were in sync. XOR drives the right speaker half '
    + 'a cycle late, so its right-only gates belong at 180°.',
  'both-on': 'A real microphone\'s raw phase includes an arbitrary delay. No gate in this run played the left speaker alone, so '
    + '0° is taken from the gates where both speakers added, which point the same way when the speakers are in sync.',
  'right-only': 'A real microphone\'s raw phase includes an arbitrary delay. This run has only right-speaker gates to take a '
    + 'reference from, so 0° is the right speaker heard alone (turned back half a cycle for XOR).',
  none: 'No capture in this run was loud enough to take a phase reference from, so the angles shown are raw microphone phase '
    + 'and mean nothing on their own. Distance from the centre is still the measured amplitude.',
};

function describeVerdict(point: ConstellationPoint): string {
  if (!point.wrong) return 'matches the reference';
  const origin = point.misread ? 'misread here' : 'inherited from a wrong input';
  return `reference says ${point.expected ?? '–'} · ${origin}`;
}

const sameList = (a: number[], b: number[]) => a.length === b.length && a.every((value, n) => value === b[n]);

export function ConstellationSection({ run }: { run: MultiplierRun | null }) {
  const storeRun = run && run.traces.length > 0 ? run : null;

  const [localSettings, setLocalSettings] = useState<LocalRunSettings>(defaultLocalRun);
  const [localRun, setLocalRun] = useState<RunSource | null>(null);
  const [localRequested, setLocalRequested] = useState(false);
  useEffect(() => {
    if (!localRequested) return;
    let stale = false;
    void runLocalMultiplier(localSettings, backend).then(run => { if (!stale) setLocalRun(run); });
    return () => { stale = true; };
  }, [localRequested, localSettings]);

  const source: RunSource | null = storeRun ?? localRun;
  const constellation = useMemo(() => source ? buildConstellation(source) : null, [source]);
  const view = useMemo<PlaneView>(() => ({ size: SIZE, extent: Math.max(2.3, (constellation?.maxAmplitude ?? 0) * 1.1) }), [constellation]);

  const [hovered, setHovered] = useState<number[]>([]);
  const [pinned, setPinned] = useState<number[]>([]);
  useEffect(() => { setHovered([]); setPinned([]); }, [source?.circuit, source?.physical]);
  const shownIndices = hovered.length ? hovered : pinned;
  const shown = useMemo(() => {
    const wanted = new Set(shownIndices);
    return constellation ? constellation.points.filter(point => wanted.has(point.index)) : [];
  }, [constellation, shownIndices]);

  const draw = useCallback((context: CanvasRenderingContext2D) => {
    if (constellation) drawConstellation(context, view, constellation, new Set(shown.map(point => point.index)));
  }, [constellation, view, shown]);

  const hits = (event: MouseEvent<HTMLCanvasElement>) => {
    if (!constellation) return [];
    const box = event.currentTarget.getBoundingClientRect();
    const scale = SIZE / box.width;
    return pointsNear(constellation, view, (event.clientX - box.left) * scale, (event.clientY - box.top) * scale).map(point => point.index);
  };

  const localControls = !storeRun && <div className="phasors-local">
    <p className="tab-note">
      {localRun ? 'The Multiplier tab has no run yet, so this is a simulated 13 × 11 run made here. It is replaced as soon as the Multiplier tab runs.'
        : 'The Multiplier tab has not run yet. Run it there, or make a simulated run here.'}
    </p>
    <Range label="Phase error, every gate" value={localSettings.phase} max={180} unit="°" onChange={phase => setLocalSettings({ ...localSettings, phase })}/>
    <Range label="Extra phase error per gate" value={localSettings.spread} max={90} unit="°" onChange={spread => setLocalSettings({ ...localSettings, spread })}/>
    <Range label="Noise" value={localSettings.noise} max={1} step={0.05} onChange={noise => setLocalSettings({ ...localSettings, noise })}/>
    <div className="tab-row phasors-actions">
      <button type="button" className="primary-button"
        onClick={() => { setLocalRequested(true); setLocalSettings({ ...localSettings, seed: localSettings.seed + (localRun ? 1 : 0) }); }}>
        {localRun ? 'Run again' : 'Run a simulated 13 × 11 here'}
      </button>
    </div>
  </div>;

  if (!source || !constellation) {
    return <Card title="Latest-run constellation" aside="one point per gate">{localControls}</Card>;
  }

  const total = source.circuit.gates.length;
  const wrongPoints = constellation.points.filter(point => point.wrong);
  return <Card title="Latest-run constellation" aside={<ModeBadge mode={source.physical ? 'physical' : 'simulated'}/>}>
    <div className="phasors-explorer">
      <div>
        <Canvas width={SIZE} height={SIZE} draw={draw} className="phasors-plane phasors-constellation"
          label={`Constellation of ${constellation.points.length} gates: ${constellation.wrong} differ from the digital reference`}
          onMouseMove={event => { const next = hits(event); setHovered(current => sameList(current, next) ? current : next); }}
          onMouseLeave={() => setHovered([])}
          onClick={event => setPinned(hits(event))}/>
        <ul className="phasors-legend inline">
          <li><i className="phasors-legend-dot" style={{ background: 'var(--cyan)' }}/>AND</li>
          <li><i className="phasors-legend-diamond" style={{ background: 'var(--purple)' }}/>XOR</li>
          <li><i className="phasors-legend-square" style={{ background: 'var(--amber)' }}/>OR</li>
          <li><i className="phasors-legend-dot" style={{ background: 'var(--red)' }}/>differs from the digital reference</li>
          <li><i className="phasors-legend-threshold"/>thresholds</li>
        </ul>
      </div>
      <div className="phasors-readout">
        <p className="phasors-source mono">
          {storeRun ? 'MULTIPLIER TAB' : 'RUN MADE HERE'} · {source.a} × {source.b}
          {storeRun ? ` · ${storeRun.width}-bit${storeRun.carriers > 1 ? ` · ${storeRun.carriers} carriers` : ''}` : ''}
          {storeRun?.running ? ' · running' : ''}
        </p>
        <div className="stat-row">
          <Stat label={`Gates plotted of ${total}`} value={constellation.points.length}/>
          <Stat label="Differ from reference" value={constellation.wrong} tone={constellation.wrong ? 'bad' : 'good'}/>
          <Stat label="Misread at the gate" value={constellation.misread} tone={constellation.misread ? 'bad' : 'good'}/>
        </div>
        {constellation.unplotted > 0 && <p className="tab-note">{constellation.unplotted} gate{constellation.unplotted === 1 ? ' has' : 's have'} no usable capture and cannot be plotted.</p>}
        <p className="tab-note">Distance from the centre is the fitted carrier amplitude{source.physical ? ', divided by the calibration scale' : ''}.
          A gate reads 1 when its point lies outside its threshold ring. {angleNotes[constellation.reference]}</p>

        <div className="phasors-detail" aria-live="polite">
          <span className="phasors-field-label">{shown.length ? (hovered.length ? 'Under the pointer' : 'Selected') : 'Hover or click a point'}</span>
          {shown.slice(0, LISTED).map(point => <div key={point.index} className={`phasors-gate-row mono ${point.wrong ? 'wrong' : ''}`}>
            <span><b>{point.id}</b> · {point.type}({point.inputs.join(',')}) decoded {point.output ?? '–'}</span>
            <span>amplitude {point.amplitude.toFixed(2)} at {point.phaseDeg.toFixed(0)}° · {describeVerdict(point)}</span>
          </div>)}
          {shown.length > LISTED && <p className="tab-note">and {shown.length - LISTED} more at the same spot</p>}
        </div>

        {wrongPoints.length > 0 && <div className="phasors-field">
          <span className="phasors-field-label">Wrong gates</span>
          <div className="phasors-presets">
            {wrongPoints.slice(0, 24).map(point => <button key={point.index} type="button"
              className={`ghost-button ${pinned.includes(point.index) ? 'active' : ''}`} onClick={() => setPinned([point.index])}>{point.id}</button>)}
            {wrongPoints.length > 24 && <span className="tab-note">+{wrongPoints.length - 24} more</span>}
          </div>
        </div>}
        {localControls}
      </div>
    </div>
  </Card>;
}
