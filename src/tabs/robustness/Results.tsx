// What the experiment found at the operating point: the headline numbers and the cost table.
import { Stat } from '../../shared/ui';
import { bestStrategy, gateRate, meanCaptures, productRate, sweepById } from './experiment';
import { percent, Swatch } from './looks';
import { SEGMENT_SECONDS, strategyById, type Disturbance } from './model';
import type { ExperimentResult } from './useExperiment';

/** The row of totals measured at the operating point. */
function operatingRow(result: ExperimentResult) {
  const { request } = result;
  const index = request.xValues.indexOf(request.disturbance[sweepById(request.sweep).field]);
  return result.rows[index] ?? {};
}

export function describeDisturbance(disturbance: Disturbance): string {
  const parts = [
    disturbance.jitterDeg > 0 && `jitter ±${disturbance.jitterDeg}° (${disturbance.jitterModel === 'independent' ? 'independent per carrier' : 'common time shift'})`,
    disturbance.mismatchUs > 0 && `mismatch ${disturbance.mismatchUs} µs`,
    disturbance.driftDegPerMin > 0 && `drift ${disturbance.driftDegPerMin}°/min`,
    disturbance.noise > 0 && `noise ${disturbance.noise}×`,
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : 'no disturbance';
}

const seconds = (captures: number) => `${(captures * SEGMENT_SECONDS).toFixed(1)} s`;

export function Headline({ result }: { result: ExperimentResult }) {
  const row = operatingRow(result);
  const baseline = row.baseline;
  const bestId = bestStrategy(row);
  if (!baseline || baseline.trials === 0 || !bestId) return <p className="tab-note">Waiting for the first batch of multiplications…</p>;

  const best = row[bestId]!;
  const improved = bestId !== 'baseline';
  const baselineProducts = productRate(baseline), bestProducts = productRate(best);
  return <>
    <div className="stat-row">
      <Stat label="Wrong products · baseline" value={percent(baselineProducts.rate)} tone={baselineProducts.rate > 0 ? 'bad' : 'good'}/>
      <Stat label={`Wrong products · ${improved ? strategyById(bestId).label.toLowerCase() : 'no strategy does better'}`}
        value={percent(bestProducts.rate)} tone={bestProducts.rate === 0 ? 'good' : bestProducts.rate < baselineProducts.rate ? 'warn' : 'bad'}/>
      <Stat label="Wrong gates" value={<>{percent(gateRate(baseline).rate)} <span className="robustness-arrow">→</span> {percent(gateRate(best).rate)}</>}/>
      <Stat label="Captures per multiplication" value={<>{meanCaptures(baseline).toFixed(0)} <span className="robustness-arrow">→</span> {meanCaptures(best).toFixed(0)}</>}/>
      <Stat label="Time on hardware" value={<>{seconds(meanCaptures(baseline))} <span className="robustness-arrow">→</span> {seconds(meanCaptures(best))}</>}/>
    </div>
    <p className="tab-note robustness-claim">
      {improved
        ? <>Wrong products fall from <b>{percent(baselineProducts.rate)}</b> ({baseline.wrongProducts} of {baseline.trials}) to <b>{percent(bestProducts.rate)}</b> ({best.wrongProducts} of {best.trials}) with {strategyById(bestId).label.toLowerCase()}, at {describeDisturbance(result.request.disturbance)}. </>
        : <>The baseline gets {baseline.wrongProducts} of {baseline.trials} products wrong at {describeDisturbance(result.request.disturbance)}, and no tested strategy does better. </>}
      These are simulated multiplications under the disturbance model on the left, not measurements from the laptop.
    </p>
  </>;
}

export function CostTable({ result }: { result: ExperimentResult }) {
  const row = operatingRow(result);
  const baseline = row.baseline;
  return <div className="robustness-table-scroll"><table className="robustness-table">
    <thead><tr>
      <th>Strategy</th><th>Wrong products</th><th>95% interval</th><th>Wrong gates</th><th>Captures</th><th>Time on hardware</th>
    </tr></thead>
    <tbody>{result.request.strategies.map(id => {
      const cell = row[id];
      if (!cell || cell.trials === 0) return <tr key={id}><td><Swatch id={id}/>{strategyById(id).label}</td><td colSpan={5}>…</td></tr>;
      const products = productRate(cell);
      const extra = baseline && baseline.trials ? meanCaptures(cell) - meanCaptures(baseline) : 0;
      return <tr key={id}>
        <td><Swatch id={id}/>{strategyById(id).label}</td>
        <td><b>{percent(products.rate)}</b> <small>{cell.wrongProducts} of {cell.trials}</small></td>
        <td>{percent(products.low)} to {percent(products.high)}</td>
        <td>{percent(gateRate(cell).rate)}</td>
        <td>{meanCaptures(cell).toFixed(1)}</td>
        <td>{seconds(meanCaptures(cell))} {extra > 0.05 && <small>+{seconds(extra)}</small>}</td>
      </tr>;
    })}</tbody>
  </table></div>;
}
