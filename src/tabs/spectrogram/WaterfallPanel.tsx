// A scrolling spectrogram with a running readout of its loudest tone. Used for the live
// microphone and for the silent replay of the synthetic performance.
import { useCallback, useRef, useState } from 'react';
import { Stat } from '../../shared/ui';
import { describePitch, type FrequencyAxis } from './axis';
import { LIVE_COLUMNS_PER_SECOND } from './live';
import type { Lane } from './overlay';
import { findPeak, toDecibels, type Peak } from './peak';
import { SpectrogramCanvas } from './SpectrogramCanvas';
import type { ColumnProducer } from './waterfall';

interface WaterfallPanelProps {
  active: boolean;
  producer: ColumnProducer | null;
  streamKey: string | number;
  binHz: number;
  axis: FrequencyAxis;
  floorDb: number;
  ceilDb: number;
  lanes: Lane[];
  levelReference: string;
  notice: string;
  ariaLabel: string;
}

const READOUT_INTERVAL_MS = 120;
// A peak counts as "on" a carrier lane within this many cents.
const LANE_TOLERANCE_CENTS = 35;

function nearestLane(frequency: number, lanes: Lane[]): Lane | null {
  let best: Lane | null = null;
  let bestCents = LANE_TOLERANCE_CENTS;
  for (const lane of lanes) {
    const cents = Math.abs(1200 * Math.log2(frequency / lane.frequency));
    if (cents <= bestCents) { best = lane; bestCents = cents; }
  }
  return best;
}

export function WaterfallPanel(props: WaterfallPanelProps) {
  const { axis, floorDb, lanes, binHz } = props;
  const [peak, setPeak] = useState<Peak | null>(null);
  const lastUpdate = useRef(0);

  // Called for every column; the readout is refreshed a few times a second, not sixty.
  const onColumn = useCallback((column: Float32Array) => {
    const now = performance.now();
    if (now - lastUpdate.current < READOUT_INTERVAL_MS) return;
    lastUpdate.current = now;
    setPeak(findPeak(column, binHz, Math.max(axis.min, 100), axis.max));
  }, [binHz, axis.min, axis.max]);

  // Anything within 12 dB of the floor is treated as background, not a tone.
  const audible = peak && props.producer && toDecibels(peak.magnitude) > floorDb + 12 ? peak : null;
  const pitch = audible ? describePitch(audible.frequency) : null;
  const lane = audible ? nearestLane(audible.frequency, lanes) : null;

  return <>
    <div className="stat-row spectrogram-peak">
      <Stat label="Peak frequency" value={audible ? `${audible.frequency.toFixed(0)} Hz` : '—'}/>
      <Stat label="Nearest note" value={pitch ? `${pitch.note} ${pitch.cents >= 0 ? '+' : '−'}${Math.abs(pitch.cents)}¢` : '—'}/>
      <Stat label={`Peak level ${props.levelReference}`} value={audible ? `${toDecibels(audible.magnitude).toFixed(1)} dB` : '—'}/>
      <Stat label="Carrier lane" value={lane ? `${lane.frequency} Hz` : '—'} tone={lane ? 'good' : undefined}/>
    </div>
    <SpectrogramCanvas active={props.active} binHz={binHz} axis={axis} floorDb={floorDb} ceilDb={props.ceilDb}
      lanes={lanes} levelReference={props.levelReference} notice={props.notice} ariaLabel={props.ariaLabel}
      timeline={{ kind: 'scroll', producer: props.producer, columnsPerSecond: LIVE_COLUMNS_PER_SECOND, streamKey: props.streamKey, onColumn }}/>
  </>;
}
