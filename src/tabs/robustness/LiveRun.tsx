// One multiplication under the operating point, gate by gate: what each carrier decided,
// how the vote went, where retries were spent and which gates the strategy rescued.
import { useEffect, useMemo, useState } from 'react';
import { buildMultiplier } from '../../engine/circuit';
import { ModeBadge, Stat } from '../../shared/ui';
import { HardwareRun } from './HardwareRun';
import { CARRIERS, SEGMENT_SECONDS, STRATEGIES, strategyById, type Disturbance, type StrategyId, type StrategyParams } from './model';
import { mixSeed } from './random';
import { scoreRun, type Score } from './score';
import { runMultiplication, type GateRecord, type RunResult } from './strategy';

interface LiveResult {
  a: number;
  b: number;
  strategy: StrategyId;
  run: RunResult;
  score: Score;
  baseline: RunResult;
  baselineScore: Score;
}

const LIVE_SEED = 0x11fe;
const clampOperand = (value: number) => Math.max(0, Math.min(15, Math.round(value) || 0));

export function LiveRun({ disturbance, params, active }: { disturbance: Disturbance; params: StrategyParams; active: boolean }) {
  const circuit = useMemo(() => buildMultiplier(), []);
  const [a, setA] = useState(13);
  const [b, setB] = useState(11);
  const [strategy, setStrategy] = useState<StrategyId>('all');
  const [draw, setDraw] = useState(1);
  const [live, setLive] = useState<LiveResult | null>(null);

  useEffect(() => {
    let stale = false;
    const seed = mixSeed(LIVE_SEED, draw);
    (async () => {
      // The baseline hears the same disturbance draws, so the two runs can be compared gate by gate.
      const baseline = await runMultiplication(circuit, a, b, strategyById('baseline'), params, disturbance, seed);
      const run = strategy === 'baseline' ? baseline : await runMultiplication(circuit, a, b, strategyById(strategy), params, disturbance, seed);
      if (stale) return;
      setLive({ a, b, strategy, run, score: scoreRun(circuit, a, b, run), baseline, baselineScore: scoreRun(circuit, a, b, baseline) });
    })();
    return () => { stale = true; };
  }, [circuit, a, b, strategy, draw, disturbance, params]);

  return <>
    <div className="tab-row robustness-live-controls">
      <label className="tab-select">A<input type="number" min={0} max={15} value={a} onChange={event => setA(clampOperand(+event.target.value))}/></label>
      <label className="tab-select">B<input type="number" min={0} max={15} value={b} onChange={event => setB(clampOperand(+event.target.value))}/></label>
      <label className="tab-select">Strategy
        <select value={strategy} onChange={event => setStrategy(event.target.value as StrategyId)}>
          {STRATEGIES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>
      <button className="ghost-button" onClick={() => setDraw(draw + 1)}>New disturbance draw</button>
      <span className="tab-note mono">draw #{draw}</span>
      <ModeBadge mode="simulated"/>
    </div>
    {live && <LiveSummary live={live}/>}
    {live && <div className="robustness-gates">
      {live.run.records.map((record, index) => <GateCell key={record.gate.id} record={record} index={index}
        wrong={live.score.wrong[index]} misread={live.score.misread[index]} baselineWrong={live.baselineScore.wrong[index]}/>)}
    </div>}
    <GateLegend/>
    <HardwareRun a={a} b={b} params={params} active={active}/>
  </>;
}

function LiveSummary({ live }: { live: LiveResult }) {
  const { run, score, baseline, baselineScore } = live;
  const rescued = baselineScore.wrong.filter((wrong, index) => wrong && !score.wrong[index]).length;
  const retries = run.records.reduce((total, record) => total + record.attempts - 1, 0);
  const outvoted = run.records.filter(record => record.carriers.some(carrier => carrier.decision !== record.output)).length;
  return <div className="stat-row robustness-live-summary">
    <Stat label={`${live.a} × ${live.b} · ${strategyById(live.strategy).label.toLowerCase()}`} value={run.product} tone={score.productCorrect ? 'good' : 'bad'}/>
    <Stat label="Digital reference" value={score.reference}/>
    <Stat label="Baseline, same draw" value={baseline.product} tone={baselineScore.productCorrect ? 'good' : 'bad'}/>
    <Stat label="Gates rescued" value={rescued} tone={rescued > 0 ? 'good' : undefined}/>
    <Stat label="Gates still wrong" value={score.wrongCount} tone={score.wrongCount > 0 ? 'bad' : undefined}/>
    <Stat label="Retries · split votes · pilot pairs" value={`${retries} · ${outvoted} · ${run.pilots.reduce((total, pilot) => total + pilot.captures / 2, 0)}`}/>
    <Stat label="Captures · hardware time" value={`${run.captures} · ${(run.captures * SEGMENT_SECONDS).toFixed(1)} s`}/>
  </div>;
}

interface GateCellProps {
  record: GateRecord;
  index: number;
  wrong: boolean;
  misread: boolean;
  baselineWrong: boolean;
}

function GateCell({ record, index, wrong, misread, baselineWrong }: GateCellProps) {
  const status = wrong ? 'wrong' : baselineWrong ? 'rescued' : 'ok';
  const verdict = wrong ? (misread ? 'misread' : 'inherited') : baselineWrong ? 'rescued' : 'ok';
  const byFrequency = new Map(record.carriers.map(carrier => [carrier.frequency, carrier]));
  return <div className={`robustness-gate ${status}`} title={describeGate(record, index, verdict)}>
    <div className="robustness-gate-head">
      <span>{record.gate.group}</span>
      {record.pilot && <em title="Pilots measured before this gate">P</em>}
      <b>{record.gate.type}</b>
    </div>
    <div className="robustness-gate-vote">
      {CARRIERS.map(frequency => {
        const carrier = byFrequency.get(frequency);
        if (!carrier) return <i key={frequency} className="unused">·</i>;
        return <i key={frequency} className={carrier.decision === record.output ? '' : 'outvoted'}>{carrier.decision}</i>;
      })}
      <span>→</span>
      <b>{record.output}</b>
    </div>
    <div className="robustness-gate-foot">
      <span>{record.attempts > 1 ? `+${record.attempts - 1} retry` : ''}</span>
      <span>{verdict}</span>
    </div>
  </div>;
}

function describeGate(record: GateRecord, index: number, verdict: string): string {
  const lines = [
    `Gate ${index + 1}: ${record.gate.id}  ${record.gate.type}(${record.inputs.join(', ')}) → ${record.output}  [${verdict}]`,
    `Threshold ${record.threshold}`,
    ...record.carriers.map(carrier =>
      `${carrier.frequency} Hz: ${carrier.amplitudes.map(amplitude => amplitude.toFixed(2)).join(', ')} → ${carrier.combined.toFixed(2)} → ${carrier.decision}${carrier.confident ? '' : ' (inside margin)'}`),
  ];
  if (record.pilot) lines.push(`Pilots before this gate set the right speaker to ${record.pilot.compensationDeg.map(angle => `${angle.toFixed(0)}°`).join(', ')}`);
  return lines.join('\n');
}

function GateLegend() {
  return <p className="tab-note robustness-gate-legend">
    Each cell is one gate, in the order the circuit runs. The three digits are the decisions at {CARRIERS.map(frequency => `${frequency / 1000} kHz`).join(', ')};
    {' '}a <i className="robustness-key outvoted">struck</i> digit was outvoted and a dot is a carrier the strategy does not use.
    {' '}<i className="robustness-key rescued">Rescued</i> gates are wrong in the baseline and right here.
    {' '}<i className="robustness-key wrong">Misread</i> gates decoded their own capture wrongly; <i className="robustness-key wrong">inherited</i> ones computed correctly from a wrong input.
    {' '}<b className="robustness-key-pilot">P</b> marks a pilot measurement before the gate. Hover a cell for the amplitudes.
  </p>;
}
