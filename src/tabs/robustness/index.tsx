import { useEffect, useMemo, useState } from 'react';
import type { TabProps } from '../registry';
import { Card, ModeBadge, TabHeader } from '../../shared/ui';
import { DisturbanceControls, ExperimentControls, StrategyControls } from './Controls';
import {
  gateRate, operatingPoint, productRate, sweepById, sweepValues, type Cell, type ExperimentRequest, type Rate, type SweepId,
} from './experiment';
import { LiveRun } from './LiveRun';
import { Swatch } from './looks';
import { CARRIERS, DEFAULT_PARAMS, SAMPLE_RATE, strategyById, WINDOW, type Disturbance, type StrategyId, type StrategyParams } from './model';
import { CostTable, describeDisturbance, Headline } from './Results';
import { SweepChart, type ChartSeries } from './SweepChart';
import { progressOf, useExperiment, type ExperimentResult } from './useExperiment';
import './robustness.css';

// Roughly the regime the README describes for the ThinkPad: tens of degrees of drift per
// minute, plus a per-capture wobble standing in for movement near the speakers.
const DEFAULT_DISTURBANCE: Disturbance = { jitterDeg: 35, jitterModel: 'independent', mismatchUs: 0, driftDegPerMin: 90, noise: 0.5 };
const DEFAULT_STRATEGIES: StrategyId[] = ['baseline', 'retry', 'diversity', 'pilot', 'all'];
const EXPERIMENT_SEED = 2026;

export default function RobustnessTab({ active }: TabProps) {
  const [disturbance, setDisturbance] = useState(DEFAULT_DISTURBANCE);
  const [params, setParams] = useState<StrategyParams>(DEFAULT_PARAMS);
  const [sweepId, setSweepId] = useState<SweepId>('jitter');
  const [isolate, setIsolate] = useState(false);
  const [enabled, setEnabled] = useState(DEFAULT_STRATEGIES);
  const [trials, setTrials] = useState(200);
  const { result, start, cancel } = useExperiment();

  const sweep = sweepById(sweepId);
  const point = useMemo(() => operatingPoint(disturbance, sweep, isolate), [disturbance, sweep, isolate]);
  const request: ExperimentRequest = useMemo(() => ({
    sweep: sweepId, xValues: sweepValues(sweep, point[sweep.field]), disturbance: point, params, strategies: enabled, trials, seed: EXPERIMENT_SEED,
  }), [sweepId, sweep, point, params, enabled, trials]);

  // Run once when the tab is first shown, so there is a curve to look at.
  useEffect(() => { if (active && !result) start(request); }, [active]); // eslint-disable-line react-hooks/exhaustive-deps

  const stale = !!result && JSON.stringify(result.request) !== JSON.stringify(request);
  const shownSweep = result ? sweepById(result.request.sweep) : sweep;

  return <div className="tab-page">
    <TabHeader eyebrow="RELIABILITY ENGINEERING" title="Robustness"
      subtitle={<>A gate misreads when the two speakers fall out of step. Three techniques are tested here against a stated disturbance model:
        retrying doubtful gates, voting across three carriers, and re-measuring the phase with pilot tones.</>}>
      <ModeBadge mode="simulated"/>
    </TabHeader>

    <div className="tab-grid wide-side">
      <div className="tab-stack">
        <DisturbanceControls value={disturbance} onChange={setDisturbance}/>
        <ExperimentControls sweepId={sweepId} isolate={isolate} enabled={enabled} trials={trials}
          running={!!result?.running} progress={result ? progressOf(result) : 0} stale={stale} status={statusOf(result)}
          onSweep={setSweepId} onIsolate={setIsolate} onEnabled={setEnabled} onTrials={setTrials}
          onRun={() => start(request)} onCancel={cancel}/>
        <StrategyControls value={params} onChange={setParams}/>
      </div>

      <div className="tab-stack">
        <Card title="At the operating point" aside={stale ? <span className="pill warn">SETTINGS CHANGED · RUN AGAIN</span> : <ModeBadge mode="simulated"/>}>
          {result ? <Headline result={result}/> : <p className="tab-note">Starting the experiment…</p>}
          {result?.error && <p className="tab-note robustness-error" role="alert">The experiment stopped: {result.error}</p>}
        </Card>

        {result && <Card title={`${shownSweep.label} sweep`} aside={`${trialsShown(result)} multiplications per point · bands are 95% intervals`}>
          <div className="robustness-legend">
            {result.request.strategies.map(id => <span key={id}><Swatch id={id}/>{strategyById(id).label}</span>)}
          </div>
          <div className="robustness-charts">
            <SweepChart title="Wrong products" series={seriesOf(result, productRate, cell => `${cell.wrongProducts} of ${cell.trials}`)}
              xValues={result.request.xValues} ticks={shownSweep.values} xLabel={shownSweep.axis} unit={shownSweep.unit}
              operatingX={result.request.disturbance[shownSweep.field]}/>
            <SweepChart title="Wrong gates, of 64 per multiplication" series={seriesOf(result, gateRate, cell => `${(cell.wrongGates / cell.trials * 64).toFixed(2)} gates`)}
              xValues={result.request.xValues} ticks={shownSweep.values} xLabel={shownSweep.axis} unit={shownSweep.unit}
              operatingX={result.request.disturbance[shownSweep.field]}/>
          </div>
          <p className="tab-note">
            Every point runs random 4-bit operand pairs through the 64-gate multiplier; all strategies get the same pairs and the same disturbance draws.
            {' '}The other disturbances stay at {describeDisturbance({ ...result.request.disturbance, [shownSweep.field]: 0 })}.
            {' '}A wrong gate is one whose bit differs from the digital reference, which is used for scoring only.
          </p>
        </Card>}

        {result && <Card title="Cost at the operating point" aside="512 ms per capture on hardware">
          <CostTable result={result}/>
          <p className="tab-note">
            On hardware the three carriers share every capture, so diversity adds no time; it does split the speakers’ level three ways, which this model charges as three times the noise.
            {' '}Retries are counted as used. The hardware playback schedule cannot grow during a run, so spare segments have to be reserved up front and a run pays for its retry budget.
            {' '}Pilot strategies include three left/right pairs before the first gate and one pair every {result.request.params.pilotEvery} gates.
          </p>
        </Card>}

        <Card title="One multiplication, gate by gate" aside={describeDisturbance(point)}>
          <LiveRun disturbance={point} params={params} active={active}/>
        </Card>

        <Card title="What each technique answers">
          <ul className="robustness-answers">
            <li><b>Retry</b> answers errors that change from capture to capture, such as jitter. It cannot help against an offset that every capture shares.</li>
            <li><b>Diversity</b> answers errors that differ between carriers. A common time shift fails the carriers in order of frequency, so the vote equals the middle carrier, and three shared tones leave each a third of the level.</li>
            <li><b>Pilots</b> answer slow offsets: a fixed mismatch or drift. A single jittered pilot would pass its error on to the next N gates, which is why new pilots are blended into a running estimate.</li>
          </ul>
        </Card>

        <Card title="What is simulated">
          <p className="tab-note">
            Each capture is {WINDOW} samples at {SAMPLE_RATE / 1000} kHz ({WINDOW / SAMPLE_RATE * 1000} ms) through the same sample-level backend as the Multiplier tab,
            with carriers at {CARRIERS.join(', ')} Hz. The hardware integrates 200 ms; the shorter window keeps a sweep to seconds and changes nothing about phase errors,
            but it averages {Math.sqrt(SAMPLE_RATE / 5 / WINDOW).toFixed(1)}× less noise, so the noise axis is pessimistic by that factor.
            {' '}Jitter is uniform and redrawn for every capture; real movement near a laptop is slower and burstier than that.
            {' '}“Independent” jitter assumes carriers 700 Hz apart are disturbed separately, as reflections do; “common” assumes one shared time shift, where voting across carriers cannot help.
            {' '}Nothing on this page was measured with the speakers.
          </p>
        </Card>
      </div>
    </div>
  </div>;
}

function statusOf(result: ExperimentResult | null): string {
  if (!result) return '';
  const time = `${(result.elapsedMs / 1000).toFixed(1)} s`;
  if (result.error) return 'failed';
  if (result.running) return `${Math.round(progressOf(result) * 100)}% · ${time}`;
  return result.cancelled ? `cancelled at ${Math.round(progressOf(result) * 100)}%` : `done in ${time}`;
}

/** Trials completed at every x so far (the slowest point sets it). */
function trialsShown(result: ExperimentResult): number {
  const counts = result.rows.flatMap(row => result.request.strategies.map(id => row[id]?.trials ?? 0));
  return counts.length ? Math.min(...counts) : 0;
}

function seriesOf(result: ExperimentResult, rate: (cell: Cell) => Rate, detail: (cell: Cell) => string): ChartSeries[] {
  return result.request.strategies.map(id => ({
    id, label: strategyById(id).label,
    points: result.request.xValues.flatMap((x, index) => {
      const cell = result.rows[index][id];
      return cell && cell.trials > 0 ? [{ x, ...rate(cell), detail: detail(cell) }] : [];
    }),
  }));
}
