// Everything drawn over the heat map: axes, carrier lanes, block labels, markers, crosshair.
// All coordinates are CSS pixels; the caller has already scaled the context for the screen.
import { frequencyTicks, pianoKeys, positionOf, type FrequencyAxis } from './axis';
import { monoFont, theme } from './theme';

export interface Rect { x: number; y: number; width: number; height: number }
export interface PlotLayout { width: number; height: number; plot: Rect }
export interface Lane { frequency: number; label: string }
export type BlockFlag = 'ok' | 'diverged' | 'invalid';

const GUTTER = { left: 56, right: 62, top: 18 };
export const BLOCK_AXIS_HEIGHT = 62;
export const SCROLL_AXIS_HEIGHT = 26;
const SECONDS_ROW_HEIGHT = 14;

// The plot rectangle is snapped to device pixels so heat-map rows land on whole pixels.
export function layoutFor(width: number, height: number, bottom: number, ratio: number): PlotLayout {
  const snap = (value: number) => Math.round(value * ratio) / ratio;
  const x = snap(GUTTER.left);
  const y = snap(GUTTER.top);
  return {
    width, height,
    plot: { x, y, width: Math.max(1, snap(width - x - GUTTER.right)), height: Math.max(1, snap(height - y - bottom)) },
  };
}

export const bottomGutter = (blocks: boolean, seconds: boolean) =>
  blocks ? BLOCK_AXIS_HEIGHT + (seconds ? SECONDS_ROW_HEIGHT : 0) : SCROLL_AXIS_HEIGHT;

export const frequencyY = ({ plot }: PlotLayout, axis: FrequencyAxis, frequency: number) =>
  plot.y + (1 - positionOf(axis, frequency)) * plot.height;

function horizontal(context: CanvasRenderingContext2D, x1: number, x2: number, y: number) {
  context.beginPath();
  context.moveTo(x1, Math.round(y) + 0.5);
  context.lineTo(x2, Math.round(y) + 0.5);
  context.stroke();
}

function vertical(context: CanvasRenderingContext2D, x: number, y1: number, y2: number) {
  context.beginPath();
  context.moveTo(Math.round(x) + 0.5, y1);
  context.lineTo(Math.round(x) + 0.5, y2);
  context.stroke();
}

const KEYBOARD_WIDTH = 9;

export function drawFrequencyAxis(context: CanvasRenderingContext2D, layout: PlotLayout, axis: FrequencyAxis) {
  const { plot } = layout;
  const piano = axis.scale === 'log';
  if (piano) {
    // A keyboard on its side: one band per semitone, dark for the black keys.
    for (const key of pianoKeys(axis)) {
      const top = frequencyY(layout, axis, key.high);
      const bottom = frequencyY(layout, axis, key.low);
      context.fillStyle = key.black ? '#141d2b' : '#93a5ba';
      context.fillRect(plot.x - KEYBOARD_WIDTH - 1, top, KEYBOARD_WIDTH, Math.max(0.5, bottom - top - 0.5));
    }
  }
  context.font = monoFont(10);
  context.textAlign = 'right';
  context.textBaseline = 'middle';
  context.lineWidth = 1;
  const labelX = plot.x - (piano ? KEYBOARD_WIDTH + 6 : 7);
  for (const tick of frequencyTicks(axis, Math.floor(plot.height / 22))) {
    const y = frequencyY(layout, axis, tick.frequency);
    if (y < plot.y - 0.5 || y > plot.y + plot.height + 0.5) continue;
    context.strokeStyle = 'rgba(203, 215, 230, 0.07)';
    horizontal(context, plot.x, plot.x + plot.width, y);
    context.fillStyle = theme.muted;
    context.fillText(tick.label, labelX, y);
  }
  context.fillStyle = theme.muted;
  context.font = monoFont(9);
  context.textAlign = 'left';
  context.fillText(piano ? 'NOTE' : 'HZ', 2, plot.y - 9);
}

// Carrier lanes are marked at the plot edges and only dotted across it, so the guide
// never hides the energy it points at.
export function drawLanes(context: CanvasRenderingContext2D, layout: PlotLayout, axis: FrequencyAxis, lanes: Lane[]) {
  const { plot } = layout;
  const right = plot.x + plot.width;
  const visible = lanes
    .map(lane => ({ lane, y: frequencyY(layout, axis, lane.frequency) }))
    .filter(({ y }) => y >= plot.y && y <= plot.y + plot.height)
    .sort((a, b) => a.y - b.y);
  context.lineWidth = 1;
  context.font = monoFont(9);
  context.textAlign = 'left';
  context.textBaseline = 'middle';
  let lastLabelY = -Infinity;
  for (const { lane, y } of visible) {
    context.strokeStyle = 'rgba(99, 213, 238, 0.28)';
    context.setLineDash([1, 5]);
    horizontal(context, plot.x, right, y);
    context.setLineDash([]);
    context.strokeStyle = theme.cyan;
    horizontal(context, plot.x, plot.x + 5, y);
    horizontal(context, right - 5, right + 4, y);
    if (y - lastLabelY >= 10) {
      context.fillStyle = theme.cyan;
      context.fillText(lane.label, right + 7, y);
      lastLabelY = y;
    }
  }
}

export interface BlockAxis {
  totalBlocks: number;
  labels: string[];
  flags: BlockFlag[];
  selected: number | null;
  hovered: number | null;
  secondsPerBlock?: number;
}

const flagColour = (flag: BlockFlag) => flag === 'diverged' ? theme.red : flag === 'invalid' ? theme.amber : theme.muted;

function drawBlockLabel(context: CanvasRenderingContext2D, text: string, x: number, y: number, colour: string, emphasised: boolean) {
  context.save();
  context.translate(x, y);
  context.rotate(-Math.PI / 2);
  context.font = monoFont(9, emphasised ? 600 : 400);
  context.textAlign = 'right';
  context.textBaseline = 'middle';
  if (emphasised) {
    // A backing plate keeps the emphasised label readable over its neighbours.
    const width = context.measureText(text).width;
    context.fillStyle = '#0d1420';
    context.fillRect(-width - 3, -6, width + 6, 12);
  }
  context.fillStyle = colour;
  context.fillText(text, 0, 0);
  context.restore();
}

// One block per gate capture: bar lines between blocks, ids below, markers above the ones
// whose decoded bit disagrees with the digital reference.
export function drawBlockAxis(context: CanvasRenderingContext2D, layout: PlotLayout, axis: BlockAxis) {
  const { plot } = layout;
  const blockWidth = plot.width / Math.max(1, axis.totalBlocks);
  const bottom = plot.y + plot.height;
  const left = (index: number) => plot.x + index * blockWidth;
  context.lineWidth = 1;

  if (blockWidth >= 5) {
    context.strokeStyle = 'rgba(6, 10, 17, 0.75)';
    for (let index = 1; index < axis.labels.length; index++) vertical(context, left(index), plot.y, bottom);
  }

  for (let index = 0; index < axis.labels.length; index++) {
    const flag = axis.flags[index];
    if (flag === 'ok') continue;
    const centre = left(index) + blockWidth / 2;
    const half = Math.max(2.5, Math.min(5, blockWidth / 2 - 0.5));
    context.fillStyle = flagColour(flag);
    context.beginPath();
    context.moveTo(centre - half, plot.y - 10);
    context.lineTo(centre + half, plot.y - 10);
    context.lineTo(centre, plot.y - 3);
    context.closePath();
    context.fill();
    context.fillRect(left(index), plot.y, Math.max(1, blockWidth), 2);
    context.fillRect(left(index), bottom - 2, Math.max(1, blockWidth), 2);
  }

  // Thin the labels until they no longer collide; the selected and hovered ones are always shown.
  const every = Math.max(1, Math.ceil(11 / blockWidth));
  const labelY = bottom + 6;
  for (let index = 0; index < axis.labels.length; index += every) {
    if (index === axis.selected || index === axis.hovered) continue;
    drawBlockLabel(context, axis.labels[index], left(index) + blockWidth / 2, labelY, flagColour(axis.flags[index]), false);
  }
  for (const index of [axis.selected, axis.hovered]) {
    if (index === null || index >= axis.labels.length) continue;
    const colour = axis.flags[index] === 'ok' ? theme.bright : flagColour(axis.flags[index]);
    drawBlockLabel(context, axis.labels[index], left(index) + blockWidth / 2, labelY, colour, true);
  }

  if (axis.selected !== null && axis.selected < axis.labels.length) {
    context.strokeStyle = theme.cyan;
    context.lineWidth = 1.5;
    context.strokeRect(left(axis.selected) + 0.5, plot.y + 0.75, Math.max(2, blockWidth - 1), plot.height - 1.5);
    context.lineWidth = 1;
  }

  if (axis.secondsPerBlock) drawSecondsRow(context, layout, axis.totalBlocks * axis.secondsPerBlock);
}

function secondsStep(total: number, maxLabels: number): number {
  return [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 30, 60].find(step => total / step <= maxLabels) ?? 120;
}

function drawSecondsRow(context: CanvasRenderingContext2D, layout: PlotLayout, totalSeconds: number) {
  const { plot } = layout;
  const y = layout.height - SECONDS_ROW_HEIGHT / 2;
  const step = secondsStep(totalSeconds, Math.max(2, Math.floor(plot.width / 70)));
  context.font = monoFont(9);
  context.textBaseline = 'middle';
  context.textAlign = 'center';
  context.fillStyle = theme.muted;
  context.strokeStyle = theme.line;
  for (let seconds = 0; seconds <= totalSeconds + 1e-9; seconds += step) {
    const x = plot.x + seconds / totalSeconds * plot.width;
    vertical(context, x, y - 8, y - 5);
    context.fillText(`${+seconds.toFixed(1)} s`, x, y + 1);
  }
}

// Time axis of the waterfall: "now" at the right edge, the past scrolling off to the left.
export function drawScrollAxis(context: CanvasRenderingContext2D, layout: PlotLayout, pixelsPerSecond: number) {
  const { plot } = layout;
  const right = plot.x + plot.width;
  const bottom = plot.y + plot.height;
  const step = secondsStep(plot.width / pixelsPerSecond, Math.max(2, Math.floor(plot.width / 80)));
  context.font = monoFont(9);
  context.textBaseline = 'top';
  context.textAlign = 'center';
  context.lineWidth = 1;
  for (let seconds = 0; seconds * pixelsPerSecond <= plot.width; seconds += step) {
    const x = right - seconds * pixelsPerSecond;
    context.strokeStyle = 'rgba(203, 215, 230, 0.07)';
    if (seconds > 0) vertical(context, x, plot.y, bottom);
    context.strokeStyle = theme.line;
    vertical(context, x, bottom, bottom + 4);
    context.fillStyle = seconds === 0 ? theme.cyan : theme.muted;
    context.textAlign = seconds === 0 ? 'right' : 'center';
    context.fillText(seconds === 0 ? 'NOW' : `−${+seconds.toFixed(1)} s`, seconds === 0 ? right : x, bottom + 8);
  }
}

export function drawFrame(context: CanvasRenderingContext2D, { plot }: PlotLayout) {
  context.strokeStyle = theme.line;
  context.lineWidth = 1;
  context.strokeRect(plot.x - 0.5, plot.y - 0.5, plot.width + 1, plot.height + 1);
}

export function drawCrosshair(context: CanvasRenderingContext2D, { plot }: PlotLayout, x: number, y: number) {
  context.strokeStyle = 'rgba(226, 238, 248, 0.45)';
  context.lineWidth = 1;
  context.setLineDash([3, 3]);
  horizontal(context, plot.x, plot.x + plot.width, y);
  vertical(context, x, plot.y, plot.y + plot.height);
  context.setLineDash([]);
}

// Centred message over an empty plot.
export function drawNotice(context: CanvasRenderingContext2D, { plot }: PlotLayout, text: string) {
  context.font = monoFont(11);
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillStyle = theme.muted;
  context.fillText(text, plot.x + plot.width / 2, plot.y + plot.height / 2);
}
