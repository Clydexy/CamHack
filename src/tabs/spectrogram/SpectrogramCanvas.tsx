// The spectrogram itself: time on x, frequency on y, brightness for energy. It shows either a
// finished or growing recording laid out in blocks, or a live stream that scrolls right to left.
import { useCallback, useEffect, useRef } from 'react';
import { describePitch, formatHz, frequencyAt, type FrequencyAxis } from './axis';
import { RingHeat, StaticHeat } from './heat';
import {
  bottomGutter, drawBlockAxis, drawCrosshair, drawFrame, drawFrequencyAxis, drawLanes, drawNotice, drawScrollAxis,
  layoutFor, type BlockFlag, type Lane, type PlotLayout,
} from './overlay';
import { toDecibels } from './peak';
import { magnitudeAt, type RasterSpec } from './raster';
import { theme } from './theme';
import { useElementSize } from './useElementSize';
import { ColumnHistory, type ColumnProducer } from './waterfall';

// A recording cut into equal blocks (one per gate capture), drawn whole.
export interface BlockTimeline {
  kind: 'blocks';
  columns: Float32Array[];
  columnsPerBlock: number;
  // Width is reserved for this many blocks, so a run in progress fills in from the left.
  totalBlocks: number;
  labels: string[];
  flags: BlockFlag[];
  secondsPerBlock?: number;
  selected: number | null;
  onSelect(index: number): void;
  // Text for the hover readout, given a block and how far into it the pointer is (0..1).
  describeTime(index: number, fraction: number): string;
}

// A live stream, newest column at the right edge.
export interface ScrollTimeline {
  kind: 'scroll';
  producer: ColumnProducer | null;
  columnsPerSecond: number;
  // A new key means a new stream: the picture starts empty.
  streamKey: string | number;
  onColumn?(column: Float32Array): void;
}

export interface SpectrogramCanvasProps {
  active: boolean;
  timeline: BlockTimeline | ScrollTimeline;
  binHz: number;
  axis: FrequencyAxis;
  floorDb: number;
  ceilDb: number;
  lanes: Lane[];
  // What 0 dB means for this source, shown after hover levels.
  levelReference: string;
  // Shown in the middle of the plot while there is nothing to draw.
  notice?: string;
  ariaLabel: string;
}

// CSS pixels per column of the scrolling view, and how many columns are remembered.
const SCROLL_COLUMN_WIDTH = 2;
const HISTORY_COLUMNS = 2048;

type ReadoutField = 'time' | 'frequency' | 'note' | 'level';
const READOUT_FIELDS: [ReadoutField, string][] = [['time', 'TIME'], ['frequency', 'FREQUENCY'], ['note', 'NEAREST NOTE'], ['level', 'LEVEL']];

const formatLevel = (magnitude: number) => {
  const decibels = toDecibels(magnitude);
  return Number.isFinite(decibels) ? `${decibels >= 0 ? '+' : '−'}${Math.abs(decibels).toFixed(1)} dB` : '−∞ dB';
};

export function SpectrogramCanvas(props: SpectrogramCanvasProps) {
  const { active, timeline, binHz, axis, floorDb, ceilDb } = props;
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const readoutRef = useRef<Partial<Record<ReadoutField, HTMLElement | null>>>({});
  const size = useElementSize(wrapRef);

  // Drawing happens outside React's render cycle, so it reads the latest values through refs.
  const propsRef = useRef(props);
  propsRef.current = props;
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const staticHeat = useRef<StaticHeat | null>(null);
  const ringHeat = useRef<RingHeat | null>(null);
  const history = useRef(new ColumnHistory(HISTORY_COLUMNS));
  const streamKey = useRef<string | number | null>(null);

  const currentLayout = useCallback((): PlotLayout | null => {
    const { width, height, ratio } = sizeRef.current;
    if (!width || !height) return null;
    const { timeline: line } = propsRef.current;
    return layoutFor(width, height, bottomGutter(line.kind === 'blocks', line.kind === 'blocks' && !!line.secondsPerBlock), ratio);
  }, []);

  // What is under the pointer: a column of the data and a frequency.
  const probe = useCallback((layout: PlotLayout) => {
    const at = pointer.current;
    const { plot } = layout;
    if (!at || at.x < plot.x || at.x >= plot.x + plot.width || at.y < plot.y || at.y > plot.y + plot.height) return null;
    const { timeline: line, axis: frequencyAxis } = propsRef.current;
    const frequency = frequencyAt(frequencyAxis, 1 - (at.y - plot.y) / plot.height);
    if (line.kind === 'blocks') {
      const position = (at.x - plot.x) / plot.width * line.totalBlocks;
      const block = Math.floor(position);
      if (block >= line.labels.length) return { frequency, block: null, column: undefined, time: 'not captured yet' };
      const column = line.columns[Math.min(line.columns.length - 1, Math.floor(position * line.columnsPerBlock))];
      return { frequency, block, column, time: line.describeTime(block, position - block) };
    }
    const capacity = ringHeat.current?.capacity ?? 1;
    const age = Math.floor((plot.x + plot.width - at.x) / (plot.width / capacity));
    return { frequency, block: null, column: history.current.recent(age), time: `−${(age / line.columnsPerSecond).toFixed(2)} s` };
  }, []);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const layout = currentLayout();
    if (!canvas || !layout) return;
    const { ratio } = sizeRef.current;
    const current = propsRef.current;
    const pixelWidth = Math.round(layout.width * ratio);
    const pixelHeight = Math.round(layout.height * ratio);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    const context = canvas.getContext('2d');
    if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, layout.width, layout.height);
    const { plot } = layout;
    context.fillStyle = theme.plot;
    context.fillRect(plot.x, plot.y, plot.width, plot.height);

    const line = current.timeline;
    const hit = probe(layout);
    let empty: boolean;
    if (line.kind === 'blocks') {
      const filled = line.columns.length / Math.max(1, line.totalBlocks * line.columnsPerBlock);
      staticHeat.current?.draw(context, plot.x, plot.y, plot.width * Math.min(1, filled), plot.height);
      empty = line.columns.length === 0;
    } else {
      ringHeat.current?.draw(context, plot.x, plot.y, plot.width, plot.height);
      empty = history.current.length === 0;
    }

    drawFrequencyAxis(context, layout, current.axis);
    drawLanes(context, layout, current.axis, current.lanes);
    if (line.kind === 'blocks') {
      drawBlockAxis(context, layout, {
        totalBlocks: line.totalBlocks, labels: line.labels, flags: line.flags,
        selected: line.selected, hovered: hit?.block ?? null, secondsPerBlock: line.secondsPerBlock,
      });
    } else {
      const capacity = ringHeat.current?.capacity ?? 1;
      drawScrollAxis(context, layout, line.columnsPerSecond * plot.width / capacity);
    }
    drawFrame(context, layout);
    if (empty && current.notice) drawNotice(context, layout, current.notice);
    if (hit && pointer.current) drawCrosshair(context, layout, pointer.current.x, pointer.current.y);

    const fields = readoutRef.current;
    const pitch = hit ? describePitch(hit.frequency) : null;
    const write = (field: ReadoutField, text: string) => { const element = fields[field]; if (element) element.textContent = text; };
    write('time', hit ? hit.time : '—');
    write('frequency', hit ? formatHz(hit.frequency) : '—');
    write('note', pitch ? `${pitch.note} ${pitch.cents >= 0 ? '+' : '−'}${Math.abs(pitch.cents)}¢` : '—');
    write('level', hit?.column ? `${formatLevel(magnitudeAt(hit.column, hit.frequency / current.binHz))} ${current.levelReference}` : '—');
  }, [currentLayout, probe]);

  // Still pictures are drawn straight away, not on an animation frame: they must appear even
  // where frames are throttled. Nothing is drawn while the tab is hidden.
  const redraw = useCallback(() => { if (propsRef.current.active) draw(); }, [draw]);

  // Rasterise whenever the data, the geometry or the colour scaling changes.
  const columns = timeline.kind === 'blocks' ? timeline.columns : null;
  const stream = timeline.kind === 'scroll' ? timeline.streamKey : null;
  useEffect(() => {
    const layout = currentLayout();
    if (!active || !layout) return;
    const spec: RasterSpec = { rows: Math.round(layout.plot.height * size.ratio), axis, binHz, floorDb, ceilDb };
    if (columns) {
      (staticHeat.current ??= new StaticHeat()).update(spec, columns);
    } else {
      const ring = (ringHeat.current ??= new RingHeat());
      const capacity = Math.max(1, Math.ceil(layout.plot.width / SCROLL_COLUMN_WIDTH));
      const restarted = streamKey.current !== stream;
      if (restarted) history.current.clear();
      streamKey.current = stream;
      if (restarted || !ring.matches(spec, capacity)) ring.reset(spec, capacity, history.current.latest(capacity));
    }
    // The axis is listed field by field because callers may rebuild the object on every render.
  }, [active, size, columns, stream, axis.scale, axis.min, axis.max, binHz, floorDb, ceilDb, currentLayout]);

  // Runs after every render, so it also covers overlay-only changes: selection, labels, lanes.
  useEffect(redraw);

  // The scrolling view pulls new columns once per frame, only while this tab is showing.
  const producer = timeline.kind === 'scroll' ? timeline.producer : null;
  useEffect(() => {
    if (!active || !producer) return;
    let frame = requestAnimationFrame(function tick(now) {
      const fresh = producer.next(now);
      for (const column of fresh) {
        history.current.push(column);
        ringHeat.current?.push(column);
      }
      if (fresh.length) {
        const line = propsRef.current.timeline;
        if (line.kind === 'scroll') line.onColumn?.(fresh[fresh.length - 1]);
        draw();
      }
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [active, producer, draw]);

  const movePointer = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    pointer.current = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    redraw();
  };
  const leave = () => { pointer.current = null; redraw(); };
  const select = () => {
    const layout = currentLayout();
    const hit = layout && probe(layout);
    if (timeline.kind === 'blocks' && hit && hit.block !== null) timeline.onSelect(hit.block);
  };
  const stepSelection = (event: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (timeline.kind !== 'blocks' || !timeline.labels.length) return;
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const from = timeline.selected ?? (step > 0 ? -1 : timeline.labels.length);
    timeline.onSelect(Math.max(0, Math.min(timeline.labels.length - 1, from + step)));
  };

  const selectable = timeline.kind === 'blocks';
  return <div className="spectrogram-view">
    <div className={`spectrogram-canvas-wrap ${selectable ? 'selectable' : ''}`} ref={wrapRef}>
      <canvas ref={canvasRef} role="img" aria-label={props.ariaLabel} tabIndex={selectable ? 0 : undefined}
        onPointerMove={movePointer} onPointerLeave={leave} onClick={select} onKeyDown={stepSelection}/>
    </div>
    <div className="spectrogram-readout" aria-hidden="true">
      {READOUT_FIELDS.map(([field, label]) =>
        <span key={field}><small>{label}</small><b ref={element => { readoutRef.current[field] = element; }}>—</b></span>)}
    </div>
  </div>;
}
