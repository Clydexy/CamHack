import { noteName } from '../../shared/music';
import { CARRIERS } from './carriers';
import type { Drives } from './drives';
import { CLASS_COUNT } from './model';
import { useWidth } from './useWidth';

interface ScoreChartProps {
  acoustic: number[];
  reference: number[];
  drives: Drives;
  prediction: number;
  referencePrediction: number;
}

// Vertical layout in pixels: the score bars, the digit labels, then what each speaker plays.
const LEFT = 44;
const RIGHT = 8;
const GAP = 2;
const SCORES = { top: 14, height: 170 };
const LABELS = { digit: SCORES.top + SCORES.height + 22, note: SCORES.top + SCORES.height + 36 };
const DRIVES = { top: LABELS.note + 16, height: 84 };
const HEIGHT = DRIVES.top + DRIVES.height + 6;
const STEP = 4;

const niceLimit = (value: number) => Math.max(STEP, Math.ceil(value / STEP) * STEP);
const ticks = (low: number, high: number) => Array.from({ length: (high - low) / STEP + 1 }, (_, i) => low + i * STEP);

// A bar from the baseline to the tip, rounded at the data end and square at the baseline.
function barPath(x: number, baseline: number, tip: number, width: number) {
  const radius = Math.min(4, Math.abs(tip - baseline), width / 2);
  const toward = tip < baseline ? -1 : 1;
  const shoulder = tip - toward * radius;
  return `M${x},${baseline}V${shoulder}Q${x},${tip} ${x + radius},${tip}H${x + width - radius}Q${x + width},${tip} ${x + width},${shoulder}V${baseline}Z`;
}

export function ScoreChart({ acoustic, reference, drives, prediction, referencePrediction }: ScoreChartProps) {
  const [frame, width] = useWidth<HTMLDivElement>();
  const slot = (width - LEFT - RIGHT) / CLASS_COUNT;
  const bar = Math.max(5, Math.min(18, slot * 0.3));
  const high = niceLimit(Math.max(0, ...acoustic, ...reference));
  const low = -niceLimit(Math.max(0, -Math.min(...acoustic, ...reference)));
  const scoreY = (value: number) => SCORES.top + (high - value) / (high - low) * SCORES.height;
  const driveLimit = niceLimit(Math.max(...drives.excitation, ...drives.inhibition));
  const driveMiddle = DRIVES.top + DRIVES.height / 2;
  const driveY = (value: number) => driveMiddle - value / driveLimit * (DRIVES.height / 2);
  const agrees = prediction === referencePrediction;
  const band = (k: number) => ({ x: LEFT + k * slot + 2, y: SCORES.top - 8, width: slot - 4, height: HEIGHT - SCORES.top + 6, rx: 5 });
  const carrierLabel = (k: number) => slot >= 62 ? `${noteName(CARRIERS[k])} · ${CARRIERS[k]}` : slot >= 30 ? noteName(CARRIERS[k]) : '';

  return <div ref={frame} className="neuron-chart">
    <svg width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} role="img"
      aria-label={`Class scores. Acoustic prediction ${prediction}, digital reference ${referencePrediction}.`}>
      <rect className={`neuron-winner ${agrees ? 'good' : 'bad'}`} {...band(prediction)}/>
      {!agrees && <rect className="neuron-expected" {...band(referencePrediction)}/>}

      {ticks(low, high).map(value => <g key={value}>
        <line className={value === 0 ? 'neuron-zero' : 'neuron-grid'} x1={LEFT} x2={width - RIGHT} y1={scoreY(value)} y2={scoreY(value)}/>
        <text className="neuron-tick" x={LEFT - 8} y={scoreY(value) + 3} textAnchor="end">{value}</text>
      </g>)}
      <line className="neuron-zero" x1={LEFT} x2={width - RIGHT} y1={driveMiddle} y2={driveMiddle}/>
      <text className="neuron-tick" x={LEFT - 8} y={driveY(driveLimit) + 8} textAnchor="end">L {driveLimit}</text>
      <text className="neuron-tick" x={LEFT - 8} y={driveY(-driveLimit) - 2} textAnchor="end">R {driveLimit}</text>

      {acoustic.map((score, k) => {
        const centre = LEFT + (k + 0.5) * slot;
        const left = centre - bar - GAP / 2;
        return <g key={k}>
          <title>{`Digit ${k} on ${CARRIERS[k]} Hz (${noteName(CARRIERS[k])}): acoustic ${score.toFixed(2)}, digital ${reference[k].toFixed(2)}; `
            + `left speaker ${drives.excitation[k].toFixed(2)}, right speaker ${drives.inhibition[k].toFixed(2)}`}</title>
          <rect fill="transparent" x={LEFT + k * slot} y={0} width={slot} height={HEIGHT}/>
          <path className="neuron-bar acoustic" d={barPath(left, scoreY(0), scoreY(score), bar)}/>
          <path className="neuron-bar reference" d={barPath(centre + GAP / 2, scoreY(0), scoreY(reference[k]), bar)}/>
          {k === prediction && <text className="neuron-value" x={left + bar / 2} textAnchor="middle"
            y={score >= 0 ? scoreY(score) - 5 : scoreY(score) + 12}>{score.toFixed(1)}</text>}
          <text className="neuron-digit-label" x={centre} y={LABELS.digit} textAnchor="middle">{k}</text>
          <text className="neuron-tick" x={centre} y={LABELS.note} textAnchor="middle">{carrierLabel(k)}</text>
          <path className="neuron-bar excitation" d={barPath(centre - bar / 2, driveMiddle, driveY(drives.excitation[k]), bar)}/>
          <path className="neuron-bar inhibition" d={barPath(centre - bar / 2, driveMiddle, driveY(-drives.inhibition[k]), bar)}/>
        </g>;
      })}
    </svg>
  </div>;
}

export function ScoreLegend() {
  return <div className="neuron-legend">
    <span><i className="acoustic"/>acoustic score, read from the microphone</span>
    <span><i className="reference"/>digital reference (plain dot product)</span>
    <span><i className="excitation"/>left speaker: excitation</span>
    <span><i className="inhibition"/>right speaker: inhibition, in antiphase</span>
  </div>;
}
