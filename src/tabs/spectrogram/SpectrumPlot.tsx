// Spectrum of a single capture: level against frequency, with each gate's carrier, its fitted
// amplitude and the threshold that decided the bit.
import { useEffect, useMemo, useRef } from 'react';
import { frequencyAt, frequencyTicks, positionOf, type FrequencyAxis } from './axis';
import { captureSpectrum } from './blockSpectra';
import type { GateReading } from './blocks';
import { toDecibels } from './peak';
import { monoFont, theme } from './theme';
import { useElementSize } from './useElementSize';

interface SpectrumPlotProps {
  samples: Float32Array | null;
  sampleRate: number;
  gates: GateReading[];
  axis: FrequencyAxis;
  floorDb: number;
  ceilDb: number;
}

const MARGIN = { left: 44, right: 12, top: 16, bottom: 24 };

// Loudest magnitude between two fractional bins, so a peak narrower than a pixel still shows.
function loudest(magnitudes: Float32Array, from: number, to: number): number {
  const last = magnitudes.length - 1;
  const at = (bin: number) => {
    if (bin < 0 || bin > last) return 0;
    const below = Math.floor(bin);
    return magnitudes[below] + (magnitudes[Math.min(last, below + 1)] - magnitudes[below]) * (bin - below);
  };
  let peak = Math.max(at(from), at(to));
  for (let bin = Math.ceil(from); bin <= to && bin <= last; bin++) peak = Math.max(peak, magnitudes[bin]);
  return peak;
}

export function SpectrumPlot({ samples, sampleRate, gates, axis, floorDb, ceilDb }: SpectrumPlotProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const size = useElementSize(wrapRef);
  const spectrum = useMemo(() => samples ? captureSpectrum(samples, sampleRate) : null, [samples, sampleRate]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context || !size.width || !size.height) return;
    canvas.width = Math.round(size.width * size.ratio);
    canvas.height = Math.round(size.height * size.ratio);
    context.setTransform(size.ratio, 0, 0, size.ratio, 0, 0);
    context.clearRect(0, 0, size.width, size.height);

    const plot = { x: MARGIN.left, y: MARGIN.top, width: size.width - MARGIN.left - MARGIN.right, height: size.height - MARGIN.top - MARGIN.bottom };
    if (plot.width < 20 || plot.height < 20) return;
    const top = ceilDb + 4;
    const xOf = (frequency: number) => plot.x + positionOf(axis, frequency) * plot.width;
    const yOf = (decibels: number) => plot.y + (1 - (Math.max(floorDb, Math.min(top, decibels)) - floorDb) / (top - floorDb)) * plot.height;
    const bottom = plot.y + plot.height;

    context.fillStyle = theme.plot;
    context.fillRect(plot.x, plot.y, plot.width, plot.height);
    context.lineWidth = 1;
    context.font = monoFont(9);

    context.textAlign = 'right';
    context.textBaseline = 'middle';
    for (let decibels = Math.ceil(floorDb / 20) * 20; decibels <= top; decibels += 20) {
      const y = Math.round(yOf(decibels)) + 0.5;
      context.strokeStyle = decibels === 0 ? 'rgba(203, 215, 230, 0.2)' : 'rgba(203, 215, 230, 0.07)';
      context.beginPath(); context.moveTo(plot.x, y); context.lineTo(plot.x + plot.width, y); context.stroke();
      context.fillStyle = theme.muted;
      context.fillText(`${decibels > 0 ? '+' : ''}${decibels} dB`, plot.x - 6, y);
    }
    context.textAlign = 'center';
    context.textBaseline = 'top';
    for (const tick of frequencyTicks(axis, Math.floor(plot.width / 56))) {
      const x = xOf(tick.frequency);
      if (x < plot.x || x > plot.x + plot.width) continue;
      context.fillStyle = theme.muted;
      context.fillText(tick.label, x, bottom + 6);
    }

    if (spectrum) {
      const { magnitudes, binHz } = spectrum;
      context.beginPath();
      context.moveTo(plot.x, bottom);
      for (let pixel = 0; pixel <= plot.width; pixel++) {
        const from = frequencyAt(axis, (pixel - 0.5) / plot.width) / binHz;
        const to = frequencyAt(axis, (pixel + 0.5) / plot.width) / binHz;
        context.lineTo(plot.x + pixel, yOf(toDecibels(loudest(magnitudes, Math.max(0, from), to))));
      }
      context.lineTo(plot.x + plot.width, bottom);
      context.closePath();
      const fill = context.createLinearGradient(0, plot.y, 0, bottom);
      fill.addColorStop(0, 'rgba(172, 142, 244, 0.5)');
      fill.addColorStop(1, 'rgba(172, 142, 244, 0.04)');
      context.fillStyle = fill;
      context.fill();
      context.strokeStyle = theme.purple;
      context.lineWidth = 1.25;
      context.stroke();
      context.lineWidth = 1;
    } else {
      context.fillStyle = theme.muted;
      context.textBaseline = 'middle';
      context.font = monoFont(10);
      context.fillText('NO USABLE SAMPLES', plot.x + plot.width / 2, plot.y + plot.height / 2);
      context.font = monoFont(9);
    }

    // Carriers: a guide line, the threshold as a short amber bar, the fitted amplitude as a dot.
    // Carrier labels are skipped where they would run into the previous one.
    let lastLabelX = -Infinity;
    for (const gate of [...gates].sort((first, second) => first.frequency - second.frequency)) {
      if (!(gate.frequency > 0)) continue;
      const x = Math.round(xOf(gate.frequency)) + 0.5;
      if (x < plot.x || x > plot.x + plot.width) continue;
      context.strokeStyle = 'rgba(99, 213, 238, 0.45)';
      context.setLineDash([2, 4]);
      context.beginPath(); context.moveTo(x, plot.y); context.lineTo(x, bottom); context.stroke();
      context.setLineDash([]);
      if (gate.threshold !== null) {
        const y = Math.round(yOf(toDecibels(gate.threshold))) + 0.5;
        context.strokeStyle = theme.amber;
        context.lineWidth = 1.5;
        context.beginPath(); context.moveTo(x - 12, y); context.lineTo(x + 12, y); context.stroke();
        context.lineWidth = 1;
      }
      if (gate.amplitude !== null) {
        const diverged = gate.reference !== null && gate.output !== gate.reference;
        context.fillStyle = diverged ? theme.red : theme.green;
        context.beginPath();
        context.arc(x, yOf(toDecibels(gate.amplitude)), 3.5, 0, 2 * Math.PI);
        context.fill();
      }
      const labelX = Math.max(plot.x + 26, Math.min(plot.x + plot.width - 26, x));
      if (labelX - lastLabelX >= 54) {
        context.fillStyle = theme.cyan;
        context.textBaseline = 'bottom';
        context.fillText(`${gate.frequency} Hz`, labelX, plot.y - 3);
        lastLabelX = labelX;
      }
    }
    context.strokeStyle = theme.line;
    context.strokeRect(plot.x - 0.5, plot.y - 0.5, plot.width + 1, plot.height + 1);
  }, [size, spectrum, gates, axis.scale, axis.min, axis.max, floorDb, ceilDb]);

  return <div className="spectrogram-spectrum" ref={wrapRef}>
    <canvas ref={canvasRef} role="img" aria-label="Spectrum of the selected capture: level against frequency"/>
  </div>;
}
