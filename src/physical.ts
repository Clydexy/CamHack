import { estimateAmplitude, idealConfig, type Bit } from './engine/acoustic';
import type { Gate, Trace } from './engine/circuit';

interface GateEvent {
  event: 'gate';
  gate: string;
  batch?: number;
  left_level: number;
  right_level: number;
  inputs: Bit[];
  output: Bit;
  timestamp: number;
  normalized_amplitude: number;
  calibration_scale: number;
  threshold: number;
  speaker_phase_deg: number;
  sample_rate: number;
  frequency: number;
  left: string;
  right: string;
  microphone: string;
}

type RunEvent = GateEvent | { event: 'calibrating' } |
  { event: 'batch'; number: number; gates: string[] } |
  { event: 'complete'; binary: string; decimal: number; gates_completed: number } |
  { event: 'error'; message: string };

function samples(encoded: string) {
  const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  return Float32Array.from({ length: bytes.length / 4 }, (_, i) => view.getFloat32(i * 4, true));
}

export function toPhysicalTrace(event: GateEvent, gate: Gate): Trace {
  const microphone = samples(event.microphone);
  const config = {
    ...idealConfig,
    frequency: event.frequency,
    sampleRate: event.sample_rate,
    sampleCount: microphone.length,
    phase: event.speaker_phase_deg,
    leftGain: event.left_level,
    rightGain: event.right_level,
  };
  const fit = estimateAmplitude(microphone, config);
  return {
    gate, batch: event.batch, timestamp: event.timestamp, inputs: event.inputs, output: event.output, status: 'completed',
    capture: {
      microphone, calibrationScale: event.calibration_scale, left: samples(event.left), right: samples(event.right), config,
      measurement: {
        ...fit, amplitude: event.normalized_amplitude, residual: fit.residual / event.calibration_scale,
      },
      threshold: event.threshold, output: event.output, valid: true,
    },
  };
}

export async function streamPhysicalRun(a: number, b: number, width: number, carriers: number, runId: string, signal: AbortSignal,
  onEvent: (event: RunEvent) => void) {
  const response = await fetch('/api/physical/run', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ a, b, width, carriers, runId }), signal,
  });
  if (!response.ok || !response.body) {
    const error = await response.json();
    throw new Error(error.message ?? 'Unable to start the physical run.');
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  let complete = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      pending += value;
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        if (!line) continue;
        const event = JSON.parse(line) as RunEvent;
        if (event.event === 'error') throw new Error(event.message);
        onEvent(event);
        if (event.event === 'complete') complete = true;
      }
    }
    if (!complete) throw new Error('The audio stream ended before the circuit finished.');
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function stopPhysicalRun(runId: string) {
  return fetch('/api/physical/stop', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ runId }), keepalive: true,
  });
}
