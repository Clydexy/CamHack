// Canvas drawing for the IQ plane: axes, rings, arrows and the gate diagram built from them.
import type { GateType } from '../../engine/acoustic';
import type { BitFlip, GateReading, SweepPoint } from './gateLab';
import { addPhasors, toRadians, type Phasor } from './phasor';

// The workstation's CSS variables, repeated here because a canvas cannot read them cheaply.
export const palette = {
  cyan: '#63d5ee', amber: '#e8b56a', purple: '#ac8ef4', green: '#6bdab0', red: '#ff7489',
  muted: '#7e90a6', text: '#cbd7e6', surface: '#0d1420', grid: '#223044', threshold: '#c8d6e6',
};

export const gateColours: Record<GateType, string> = {
  AND: palette.cyan, XOR: palette.purple, OR: palette.amber, NOT: '#8fa3bd',
};

const MONO = "'IBM Plex Mono', monospace";

/** Sizes the backing store for the display's pixel ratio and returns a context in CSS pixels. */
export function prepareCanvas(canvas: HTMLCanvasElement, width: number, height: number): CanvasRenderingContext2D | null {
  const ratio = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(width * ratio)) canvas.width = Math.round(width * ratio);
  if (canvas.height !== Math.round(height * ratio)) canvas.height = Math.round(height * ratio);
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  return context;
}

/** A square view of the plane: amplitude `extent` reaches the edge. In-phase is right, quadrature is up. */
export interface PlaneView { size: number; extent: number }

export interface Point { x: number; y: number }

export const unitsToPixels = (view: PlaneView) => view.size / 2 / view.extent;

export function toPoint(view: PlaneView, phasor: Phasor): Point {
  const scale = unitsToPixels(view);
  return { x: view.size / 2 + phasor.i * scale, y: view.size / 2 - phasor.q * scale };
}

function ring(context: CanvasRenderingContext2D, view: PlaneView, radius: number) {
  context.beginPath();
  context.arc(view.size / 2, view.size / 2, radius * unitsToPixels(view), 0, 2 * Math.PI);
}

export function drawAxes(context: CanvasRenderingContext2D, view: PlaneView, labelled: boolean) {
  const { size } = view; const centre = size / 2;
  context.save();
  context.strokeStyle = palette.grid; context.lineWidth = 1;
  context.beginPath();
  context.moveTo(0, centre + 0.5); context.lineTo(size, centre + 0.5);
  context.moveTo(centre + 0.5, 0); context.lineTo(centre + 0.5, size);
  context.stroke();
  if (labelled) {
    // In a corner, clear of the arrows, which mostly live along the in-phase axis.
    context.fillStyle = palette.muted; context.font = `9px ${MONO}`;
    context.textAlign = 'left'; context.textBaseline = 'bottom';
    context.fillText('→ IN PHASE   ↑ QUADRATURE', 8, size - 7);
  }
  context.restore();
}

/** Faint circles of constant amplitude, labelled where they cross the in-phase axis. */
export function drawAmplitudeRings(context: CanvasRenderingContext2D, view: PlaneView, radii: number[], labelled: boolean) {
  context.save();
  context.strokeStyle = palette.grid; context.lineWidth = 1;
  context.fillStyle = palette.muted; context.font = `9px ${MONO}`;
  context.textAlign = 'left'; context.textBaseline = 'top';
  for (const radius of radii) {
    if (radius >= view.extent) continue;
    ring(context, view, radius); context.stroke();
    if (labelled) context.fillText(String(radius), view.size / 2 + radius * unitsToPixels(view) + 4, view.size / 2 + 4);
  }
  context.restore();
}

/** Tints everything outside the threshold circle, where the detector answers 1, and dashes the circle. */
export function drawThreshold(context: CanvasRenderingContext2D, view: PlaneView, threshold: number, label?: string) {
  context.save();
  context.beginPath();
  context.rect(0, 0, view.size, view.size);
  context.arc(view.size / 2, view.size / 2, threshold * unitsToPixels(view), 0, 2 * Math.PI);
  context.fillStyle = 'rgba(107, 218, 176, 0.1)';
  context.fill('evenodd');
  ring(context, view, threshold);
  context.setLineDash([5, 4]); context.strokeStyle = palette.threshold; context.lineWidth = 1.25;
  context.stroke();
  if (label) {
    // Upper left: the sum crosses the circle on the side the left arrow points to.
    const edge = toPoint(view, { i: threshold * Math.cos(toRadians(135)), q: threshold * Math.sin(toRadians(135)) });
    context.setLineDash([]);
    context.fillStyle = palette.text; context.font = `10px ${MONO}`;
    context.textAlign = 'right'; context.textBaseline = 'bottom';
    context.fillText(label, edge.x - 4, edge.y - 3);
  }
  context.restore();
}

interface ArrowStyle { colour: string; width: number; head: number; alpha?: number; offset?: number }

/**
 * An arrow from `from` to `to`. `offset` slides it sideways (to its own left) by a
 * couple of pixels so arrows that lie on top of each other all stay visible.
 */
export function drawArrow(context: CanvasRenderingContext2D, from: Point, to: Point, style: ArrowStyle) {
  const dx = to.x - from.x; const dy = to.y - from.y; const length = Math.hypot(dx, dy);
  context.save();
  context.globalAlpha = style.alpha ?? 1;
  context.strokeStyle = style.colour; context.fillStyle = style.colour;
  if (length < 1.5) {
    // A silent speaker: mark where its arrow would start.
    context.lineWidth = 1.5;
    context.beginPath(); context.arc(from.x, from.y, style.width + 1.5, 0, 2 * Math.PI); context.stroke();
    context.restore();
    return;
  }
  const ux = dx / length; const uy = dy / length;
  const shift = style.offset ?? 0;
  const sx = uy * shift; const sy = -ux * shift;
  const head = Math.min(style.head, length);
  const baseX = to.x - ux * head; const baseY = to.y - uy * head;
  context.lineWidth = style.width; context.lineCap = 'round';
  context.beginPath();
  context.moveTo(from.x + sx, from.y + sy);
  context.lineTo(baseX + sx, baseY + sy);
  context.stroke();
  const halfWidth = head * 0.42;
  context.beginPath();
  context.moveTo(to.x + sx, to.y + sy);
  context.lineTo(baseX + sx - uy * halfWidth, baseY + sy + ux * halfWidth);
  context.lineTo(baseX + sx + uy * halfWidth, baseY + sy - ux * halfWidth);
  context.closePath();
  context.fill();
  context.restore();
}

export function drawDot(context: CanvasRenderingContext2D, at: Point, radius: number, colour: string, ringColour = palette.surface) {
  context.save();
  context.beginPath(); context.arc(at.x, at.y, radius + 2, 0, 2 * Math.PI);
  context.fillStyle = ringColour; context.fill();
  context.beginPath(); context.arc(at.x, at.y, radius, 0, 2 * Math.PI);
  context.fillStyle = colour; context.fill();
  context.restore();
}

export interface GateDiagramOptions {
  extent: number;
  /** Axis names, ring values and the threshold label; off for the small diagrams. */
  detailed: boolean;
  /** Where the sum's tip goes as the phase error runs from 0° to 360°. */
  locus?: SweepPoint[];
  /** During a sweep, the phase error reached so far: that part of the locus is drawn bright. */
  tracedTo?: number | null;
  flips?: BitFlip[];
}

function drawLocus(context: CanvasRenderingContext2D, view: PlaneView, locus: SweepPoint[], upTo: number, alpha: number, width: number) {
  const points = locus.filter(point => point.sum.valid && point.phase <= upTo);
  if (points.length < 2) return;
  context.save();
  context.globalAlpha = alpha; context.strokeStyle = palette.purple; context.lineWidth = width; context.lineJoin = 'round';
  context.beginPath();
  points.forEach((point, n) => {
    const { x, y } = toPoint(view, point.sum);
    if (n === 0) context.moveTo(x, y); else context.lineTo(x, y);
  });
  context.stroke();
  context.restore();
}

function drawFlips(context: CanvasRenderingContext2D, view: PlaneView, locus: SweepPoint[], flips: BitFlip[], options: GateDiagramOptions) {
  context.save();
  context.font = `10px ${MONO}`; context.textBaseline = 'middle';
  // Noise can make the bit chatter at the threshold. Then the crossings crowd together:
  // ring the first few and leave the angles to the readout beside the plot.
  const labelled = options.detailed && flips.length <= 4;
  flips.slice(0, 8).forEach(flip => {
    const point = locus.find(candidate => candidate.phase === flip.phase);
    if (!point?.sum.valid) return;
    const at = toPoint(view, point.sum);
    const reached = options.tracedTo == null || flip.phase <= options.tracedTo;
    context.globalAlpha = reached ? 1 : 0.45;
    context.beginPath(); context.arc(at.x, at.y, 4.5, 0, 2 * Math.PI);
    context.fillStyle = palette.surface; context.fill();
    context.strokeStyle = palette.text; context.lineWidth = 1.5; context.stroke();
    if (labelled) {
      const leftSide = at.x > view.size - 60;
      context.textAlign = leftSide ? 'right' : 'left';
      context.fillStyle = palette.text;
      context.fillText(`${flip.phase}°`, at.x + (leftSide ? -9 : 9), at.y - 9);
    }
  });
  context.restore();
}

/** The detector's verdict in the corner: green when it matches the truth table, red when it does not. */
function drawDecodedBit(context: CanvasRenderingContext2D, size: number, reading: GateReading) {
  const width = 76; const height = 24; const x = size - width - 8; const y = 8;
  const colour = reading.correct ? palette.green : palette.red;
  context.save();
  context.fillStyle = reading.correct ? '#142820' : '#2a141a';
  context.strokeStyle = colour; context.lineWidth = 1;
  context.fillRect(x, y, width, height); context.strokeRect(x + 0.5, y + 0.5, width - 1, height - 1);
  context.fillStyle = colour; context.font = `11px ${MONO}`;
  context.textAlign = 'center'; context.textBaseline = 'middle';
  context.fillText(reading.output === null ? 'NO BIT' : `READS ${reading.output}`, x + width / 2, y + height / 2 + 0.5);
  context.restore();
}

/**
 * The gate as three arrows fitted from one capture: left from the origin, right from
 * the left arrow's tip, and the microphone's sum from the origin.
 */
export function drawGateDiagram(context: CanvasRenderingContext2D, size: number, reading: GateReading, options: GateDiagramOptions) {
  const view: PlaneView = { size, extent: options.extent };
  const weight = options.detailed ? 1 : 0.62;
  drawThreshold(context, view, reading.threshold, options.detailed ? `threshold ${reading.threshold}` : undefined);
  drawAmplitudeRings(context, view, [1, 2, 3], options.detailed);
  drawAxes(context, view, options.detailed);

  if (options.locus) {
    drawLocus(context, view, options.locus, 360, 0.3, 1.25);
    if (options.tracedTo != null) drawLocus(context, view, options.locus, options.tracedTo, 0.95, 2.25);
    if (options.flips) drawFlips(context, view, options.locus, options.flips, options);
  }
  if (options.detailed) drawDecodedBit(context, size, reading);
  if (!reading.sum.valid) return;

  const origin = toPoint(view, { i: 0, q: 0 });
  const leftTip = toPoint(view, reading.left);
  const chainTip = toPoint(view, addPhasors(reading.left, reading.right));
  const sumTip = toPoint(view, reading.sum);
  // The sum goes underneath and to the other side, so it shows even when all three are in line.
  drawArrow(context, origin, sumTip, { colour: palette.purple, width: 5 * weight, head: 15 * weight, alpha: 0.9, offset: -3 * weight });
  drawArrow(context, origin, leftTip, { colour: palette.cyan, width: 3 * weight, head: 12 * weight, offset: 2.5 * weight });
  drawArrow(context, leftTip, chainTip, { colour: palette.amber, width: 3 * weight, head: 12 * weight, offset: 2.5 * weight });
  drawDot(context, sumTip, 4 * weight, palette.purple);
}
