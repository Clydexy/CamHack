import { useMemo, useState } from 'react';
import { Card, ModeBadge, Stat } from '../../shared/ui';
import type { MultiplierRun } from '../../shared/runStore';
import { driftRecord, SEGMENT_SECONDS, type DriftRecord } from './calibrations';
import { linePath, niceTicks, Plot, type Domain, type Scales } from './chart';

const padded = (values: number[], minimumSpan: number): Domain => {
  const low = Math.min(...values); const high = Math.max(...values);
  const span = Math.max(high - low, minimumSpan);
  const middle = (low + high) / 2;
  return [middle - span * 0.6, middle + span * 0.6];
};

/** A calibration holds until the next one, so the series is drawn as steps. */
function stepPath(record: DriftRecord, values: number[], end: number, scales: Scales): string {
  return linePath(record.calibrations.flatMap((calibration, n) => {
    const until = record.calibrations[n + 1]?.position ?? end;
    return [{ x: scales.x(calibration.position), y: scales.y(values[n]) }, { x: scales.x(until), y: scales.y(values[n]) }];
  }));
}

/** Constructive phase and amplitude scale over a hardware run, as its calibrations and pilots measured them. */
export function DriftChart({ run }: { run: MultiplierRun | null }) {
  const record = useMemo(() => run ? driftRecord(run) : null, [run]);
  const [hoverPosition, setHoverPosition] = useState<number | null>(null);

  if (!run?.physical || !record) {
    const reason = !run?.physical ? ' Until then, the drift lab below shows the same effect in simulation.'
      : run.carriers > 1 ? ' The latest run used several carriers at once: those calibrate once at the start and play no pilots, so there is nothing to chart.'
        : ' The latest run has not reported any calibration yet.';
    return <Card title="Drift during the latest hardware run" aside={run?.physical ? <ModeBadge mode="physical"/> : 'needs a physical run'}>
      <p className="tab-note">After a run on real speakers from the Multiplier tab, this charts the phase at which the two speakers
        add and the amplitude scale, as measured by the opening calibration and by each left/right pilot pair during the run.{reason}</p>
    </Card>;
  }

  const { calibrations, unwrappedPhaseDeg } = record;
  const reported = record.source === 'reported';
  const scales = calibrations.map(calibration => calibration.scale);
  const last = calibrations[calibrations.length - 1].position;
  // Leave room after the last calibration for the gates it covered and for any pilot skipped later.
  const end = reported ? Math.max(last + (record.recalibrateEvery ?? 0), ...record.skippedPilots) + 2 : Math.max(last, run.traces.length);
  const xDomain: Domain = [Math.min(calibrations[0].position, 0), Math.max(end, calibrations[0].position + 1)];
  const phaseDomain = padded(unwrappedPhaseDeg, 60);
  const scaleDomain = padded(scales, Math.max(...scales) * 0.2);
  const phaseSwing = Math.max(...unwrappedPhaseDeg) - Math.min(...unwrappedPhaseDeg);
  const scaleSwing = (Math.max(...scales) - Math.min(...scales)) / scales[0] * 100;
  const hovered = hoverPosition === null ? null
    : calibrations.reduce((best, calibration, n) => calibration.position <= hoverPosition ? n : best, 0);
  const unit = reported ? 'segment' : 'gate';
  const xTitle = reported ? `CAPTURE SEGMENT (${SEGMENT_SECONDS} S EACH)` : 'GATE NUMBER';

  const marks = (values: number[], colour: string) => (plot: Scales) => <>
    <path className="phasors-plot-line" stroke={colour} strokeWidth={2} d={stepPath(record, values, xDomain[1], plot)}/>
    {calibrations.map((calibration, n) => <circle key={calibration.position} cx={plot.x(calibration.position)} cy={plot.y(values[n])}
      r={hovered === n ? 6 : 4} fill={colour} stroke="#0d1420" strokeWidth={2}/>)}
    {record.skippedPilots.map(segment => <line key={segment} className="phasors-plot-misread" x1={plot.x(segment)} x2={plot.x(segment)} y1={plot.top} y2={plot.top + 7}/>)}
  </>;

  return <Card title="Drift during the latest hardware run" aside={<ModeBadge mode="physical"/>}>
    <div className="stat-row phasors-lab-stats">
      <Stat label={reported ? 'Calibrations and pilots' : 'Calibrations seen so far'} value={calibrations.length}/>
      <Stat label="Constructive phase moved" value={`${phaseSwing.toFixed(0)}°`} tone={phaseSwing >= 30 ? 'warn' : undefined}/>
      <Stat label="Amplitude scale moved" value={`${scaleSwing.toFixed(0)}%`} tone={scaleSwing >= 25 ? 'warn' : undefined}/>
      {record.skippedPilots.length > 0 && <Stat label="Pilots skipped (too quiet)" value={record.skippedPilots.length} tone="warn"/>}
    </div>
    <Plot height={170} xDomain={xDomain} yDomain={phaseDomain} xTicks={niceTicks(xDomain[0], xDomain[1], 8)} yTicks={niceTicks(phaseDomain[0], phaseDomain[1], 4)}
      yTitle="RIGHT-SPEAKER PHASE AT WHICH THE SPEAKERS ADD" formatY={value => `${value}°`} onHover={setHoverPosition}
      label={`Constructive phase over the run: moved ${phaseSwing.toFixed(0)} degrees across ${calibrations.length} calibrations`}>
      {marks(unwrappedPhaseDeg, 'var(--amber)')}
    </Plot>
    <Plot height={170} xDomain={xDomain} yDomain={scaleDomain} xTicks={niceTicks(xDomain[0], xDomain[1], 8)} yTicks={niceTicks(scaleDomain[0], scaleDomain[1], 4)}
      xTitle={xTitle} yTitle="AMPLITUDE OF ONE SPEAKER AT THE MICROPHONE (CALIBRATION SCALE)" formatY={value => value.toPrecision(3)} onHover={setHoverPosition}
      label={`Calibration scale over the run: moved ${scaleSwing.toFixed(0)} percent`}>
      {marks(scales, 'var(--purple)')}
    </Plot>
    <p className="phasors-hover mono" aria-live="polite">
      {hovered === null ? 'Hover a chart to read one calibration.'
        : `${unit} ${calibrations[hovered].position} · speakers add at ${calibrations[hovered].constructivePhaseDeg.toFixed(0)}°, cancel at `
          + `${((calibrations[hovered].constructivePhaseDeg + 180) % 360).toFixed(0)}° · scale ${calibrations[hovered].scale.toPrecision(3)}`}
    </p>
    <p className="tab-note">
      {reported
        ? <>Each dot is one measurement the runner made from left-only and right-only tones: the opening calibration, then
          {record.recalibrateEvery ? ` a pilot pair every ${record.recalibrateEvery} gates` : ' no pilots in this run'}.
          {record.autoPhase === false ? ' The phase was fixed for this run, not measured.' : ''} The phase is shown unwrapped, so a drift past 360° keeps climbing.</>
        : <>The run has not finished, so this is read off the gates received so far: each carries the scale and speaker phase
          in force when it was captured. The runner's own calibration list replaces it when the run completes.</>}
      {record.skippedPilots.length > 0 && ' Red ticks mark pilots the runner skipped because a speaker faded into the noise.'}
    </p>
  </Card>;
}
