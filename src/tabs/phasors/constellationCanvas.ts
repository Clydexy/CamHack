// Canvas drawing and hit-testing for the latest-run constellation.
import type { GateType } from '../../engine/acoustic';
import type { Constellation, ConstellationPoint } from './constellation';
import { drawAmplitudeRings, drawAxes, gateColours, palette, toPoint, unitsToPixels, type PlaneView } from './planeCanvas';

const MARKER_RADIUS = 4.5;
const MONO = "'IBM Plex Mono', monospace";

/** Gate types differ in shape as well as colour, so the plot does not rely on hue alone. */
function markerPath(context: CanvasRenderingContext2D, type: GateType, x: number, y: number, radius: number) {
  context.beginPath();
  switch (type) {
    case 'AND': context.arc(x, y, radius, 0, 2 * Math.PI); break;
    case 'XOR':
      context.moveTo(x, y - radius * 1.25); context.lineTo(x + radius * 1.25, y);
      context.lineTo(x, y + radius * 1.25); context.lineTo(x - radius * 1.25, y); context.closePath(); break;
    case 'OR': context.rect(x - radius * 0.9, y - radius * 0.9, radius * 1.8, radius * 1.8); break;
    case 'NOT':
      context.moveTo(x, y - radius * 1.2); context.lineTo(x + radius * 1.1, y + radius * 0.9);
      context.lineTo(x - radius * 1.1, y + radius * 0.9); context.closePath(); break;
  }
}

function drawThresholdRing(context: CanvasRenderingContext2D, view: PlaneView, radius: number, label: string) {
  const centre = view.size / 2;
  context.save();
  context.beginPath(); context.arc(centre, centre, radius * unitsToPixels(view), 0, 2 * Math.PI);
  context.setLineDash([5, 4]); context.strokeStyle = palette.threshold; context.lineWidth = 1.25; context.stroke();
  context.setLineDash([]);
  const edge = toPoint(view, { i: -radius * Math.SQRT1_2, q: radius * Math.SQRT1_2 });
  context.fillStyle = palette.text; context.font = `10px ${MONO}`;
  context.textAlign = 'right'; context.textBaseline = 'bottom';
  context.fillText(label, edge.x - 4, edge.y - 3);
  context.restore();
}

export function drawConstellation(context: CanvasRenderingContext2D, view: PlaneView, constellation: Constellation, highlighted: ReadonlySet<number>) {
  drawAmplitudeRings(context, view, [1, 2, 3], true);
  drawAxes(context, view, true);
  drawThresholdRing(context, view, 0.5, '0.5 · XOR, OR');
  drawThresholdRing(context, view, 1.5, '1.5 · AND');

  // Wrong gates go on last so a correct neighbour never hides them.
  const ordered = [...constellation.points].sort((a, b) => Number(a.wrong) - Number(b.wrong));
  for (const point of ordered) {
    const { x, y } = toPoint(view, point);
    context.save();
    markerPath(context, point.type, x, y, MARKER_RADIUS + 1.5);
    context.fillStyle = palette.surface; context.fill();
    markerPath(context, point.type, x, y, MARKER_RADIUS);
    context.globalAlpha = 0.9;
    context.fillStyle = point.wrong ? palette.red : gateColours[point.type]; context.fill();
    context.restore();
  }
  for (const point of constellation.points) {
    if (!highlighted.has(point.index)) continue;
    const { x, y } = toPoint(view, point);
    context.save();
    context.beginPath(); context.arc(x, y, MARKER_RADIUS + 5, 0, 2 * Math.PI);
    context.strokeStyle = '#edf5ff'; context.lineWidth = 1.5; context.stroke();
    context.restore();
  }
}

/** Points whose marker is within `reach` pixels of (x, y), nearest first. Identical captures overlap exactly, so there can be many. */
export function pointsNear(constellation: Constellation, view: PlaneView, x: number, y: number, reach = 10): ConstellationPoint[] {
  return constellation.points
    .map(point => { const at = toPoint(view, point); return { point, distance: Math.hypot(at.x - x, at.y - y) }; })
    .filter(candidate => candidate.distance <= reach)
    .sort((a, b) => a.distance - b.distance || a.point.index - b.point.index)
    .map(candidate => candidate.point);
}
