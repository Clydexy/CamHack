// Piano roll: time runs left to right, pitch bottom to top, one block per gate.
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { GateResult } from './engine';
import type { AudioEvent } from './playback';
import type { Schedule } from './schedule';

// Height of one semitone: taller when the tune spans few pitches.
const rowHeight = (rows: number) => rows <= 10 ? 18 : rows <= 16 ? 15 : 13;
const RULER = 20;      // bar numbers and error ticks
const BASS_LANE = 18;
const KEYS = 78;       // width of the pitch labels
const MIN_BEAT = 10; const MAX_BEAT = 44;

const midiOf = (frequency: number) => Math.round(69 + 12 * Math.log2(frequency / 440));

interface Geometry { top: number; rows: number; row: number; beat: number; width: number; height: number }
const rowY = (geometry: Geometry, midi: number) => RULER + (geometry.top - midi) * geometry.row;

export interface PianoRollProps {
  schedule: Schedule;
  results: readonly (GateResult | undefined)[];
  wrong: readonly boolean[];
  reached: number;              // slots the playhead has reached
  position: number | null;      // playhead in beats; null hides it
  follow: boolean;              // scroll to keep the playhead in view
  current: number | null;       // slot sounding right now
  selected: number | null;
  onSelect: (order: number) => void;
  bass: readonly AudioEvent[] | null;
  bassNames: readonly string[] | null;
}

type NoteLayerProps = Pick<PianoRollProps, 'schedule' | 'results' | 'wrong' | 'reached' | 'current' | 'selected' | 'onSelect'> & { geometry: Geometry };

function noteClass(revealed: boolean, result: GateResult | undefined, wrong: boolean, selected: boolean, current: boolean) {
  const classes = ['melody-note'];
  if (!revealed || !result) classes.push('scheduled');
  else if (result.left && result.right) classes.push('sounding', 'both');
  else if (result.left) classes.push('sounding', 'left');
  else if (result.right) classes.push('sounding', 'right');
  else classes.push('silent');
  if (revealed && wrong) classes.push('wrong');
  if (selected) classes.push('selected');
  if (current) classes.push('current');
  return classes.join(' ');
}

// Re-rendered only when a gate changes state, not on every playhead frame.
const NoteLayer = memo(function NoteLayer({ schedule, results, wrong, reached, current, selected, onSelect, geometry }: NoteLayerProps) {
  return <g>{schedule.gates.map((entry, order) => {
    const revealed = entry.slot < reached;
    const x = entry.start * geometry.beat; const width = Math.max(3, entry.beats * geometry.beat - 2);
    const y = rowY(geometry, midiOf(entry.frequency));
    const isWrong = revealed && wrong[order];
    return <g key={order} className={noteClass(revealed, results[order], wrong[order], selected === order, revealed && current === entry.slot)}
      onClick={() => onSelect(order)}>
      <rect x={x + 1} y={y + 2} width={width} height={geometry.row - 4} rx={2}/>
      {isWrong && <path className="melody-wrong-tick" d={`M${x + 1 + width / 2 - 4} 4h8l-4 7z`}/>}
      <title>{`${entry.gate.id} · ${entry.gate.type} · ${entry.note} ${entry.frequency} Hz`}</title>
    </g>;
  })}</g>;
});

function useElementWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    setWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

export function PianoRoll(props: PianoRollProps) {
  const { schedule, position, follow, bass, bassNames } = props;
  const [scroller, available] = useElementWidth<HTMLDivElement>();

  const pitches = useMemo(() => {
    const labels = new Map<number, { note: string; frequency: number }>();
    for (const entry of schedule.gates) labels.set(midiOf(entry.frequency), { note: entry.note, frequency: entry.frequency });
    const used = [...labels.keys()];
    return { labels, top: Math.max(...used) + 1, bottom: Math.min(...used) - 1 };
  }, [schedule]);

  const rows = pitches.top - pitches.bottom + 1;
  const beat = Math.min(MAX_BEAT, Math.max(MIN_BEAT, (available - 4) / Math.max(1, schedule.totalBeats)));
  const row = rowHeight(rows);
  const hasBass = bass !== null;
  const geometry: Geometry = useMemo(() => ({
    top: pitches.top, rows, row, beat, width: Math.floor(schedule.totalBeats * beat) + 3,
    height: RULER + rows * row + (hasBass ? BASS_LANE : 0),
  }), [pitches.top, rows, row, beat, schedule.totalBeats, hasBass]);

  useEffect(() => {
    const view = scroller.current;
    if (!view || position === null || !follow) return;
    const x = position * beat;
    if (x < view.scrollLeft || x > view.scrollLeft + view.clientWidth * 0.85) view.scrollLeft = Math.max(0, x - view.clientWidth * 0.15);
  }, [scroller, position, beat, follow]);

  const midis = Array.from({ length: rows }, (_, row) => pitches.top - row);
  // Song mode: a line per 4/4 bar. Chord mode: a line per capture.
  const stride = schedule.mode === 'song' ? 4 : 1;
  const divisions = Array.from({ length: Math.floor(schedule.totalBeats / stride) + 1 }, (_, i) => i * stride);
  const labelEvery = schedule.mode === 'song' ? 1 : Math.ceil(28 / (beat * stride));
  const bassY = RULER + rows * row;

  return <div className="melody-roll">
    <svg className="melody-keys" width={KEYS} height={geometry.height} aria-hidden="true">
      <text className="melody-axis-title" x={KEYS - 8} y={13} textAnchor="end">{schedule.mode === 'song' ? 'BAR' : 'CAPTURE'}</text>
      {midis.map(midi => {
        const label = pitches.labels.get(midi);
        return label && <g key={midi}>
          <text className="melody-key-note" x={8} y={rowY(geometry, midi) + row / 2 + 3.5}>{label.note}</text>
          <text className="melody-key-hz" x={KEYS - 8} y={rowY(geometry, midi) + row / 2 + 3.5} textAnchor="end">{label.frequency} Hz</text>
        </g>;
      })}
      {bass && <text className="melody-key-hz" x={8} y={bassY + 13}>bass</text>}
    </svg>
    <div className="melody-roll-scroll" ref={scroller}>
      <svg width={geometry.width} height={geometry.height} role="img" aria-label="Piano roll of the circuit's gates">
        {midis.map(midi => <rect key={midi} className={pitches.labels.has(midi) ? 'melody-lane used' : 'melody-lane'}
          x={0} y={rowY(geometry, midi)} width={geometry.width} height={row - 1}/>)}
        {divisions.map((start, i) => <g key={start}>
          <line className="melody-bar-line" x1={start * beat + 0.5} x2={start * beat + 0.5} y1={RULER - 6} y2={geometry.height}/>
          {i % labelEvery === 0 && start < schedule.totalBeats && <text className="melody-bar-number" x={start * beat + 4} y={13}>{i + 1}</text>}
        </g>)}
        {bass && bass.map((event, i) => <g key={i} className="melody-bass">
          <rect x={event.start * beat + 1} y={bassY + 3} width={Math.max(3, event.beats * beat - 2)} height={BASS_LANE - 6} rx={2}/>
          {event.beats * beat > 20 && bassNames && <text x={event.start * beat + 5} y={bassY + 13}>{bassNames[i % bassNames.length]}</text>}
        </g>)}
        <NoteLayer schedule={schedule} results={props.results} wrong={props.wrong} reached={props.reached} current={props.current}
          selected={props.selected} onSelect={props.onSelect} geometry={geometry}/>
        {position !== null && <line className="melody-playhead" x1={position * beat + 1} x2={position * beat + 1} y1={RULER - 8} y2={geometry.height}/>}
      </svg>
    </div>
  </div>;
}
