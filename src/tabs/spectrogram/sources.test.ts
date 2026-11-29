import { describe, expect, it } from 'vitest';
import { estimateAmplitude, idealConfig, SimulatedAcousticBackend, thresholdFor } from '../../engine/acoustic';
import { buildMultiplier, executeCircuit, type Trace } from '../../engine/circuit';
import { pentatonic } from '../../shared/music';
import { blockBinHz, captureSpectrum, COLUMNS_PER_BLOCK, hasSpectra, planBlockStft, spectraOf } from './blockSpectra';
import { blocksOfRun, carriersOf } from './blocks';
import { frameProducer, LIVE_COLUMNS_PER_SECOND, LIVE_FRAME, liveBinHz, replayReader } from './live';
import { decodedProduct, runLocalMultiplier } from './localRun';
import { MICROPHONE_CONSTRAINTS, MicrophoneError, openMicrophone, toMicrophoneError, type MicrophoneEnvironment } from './microphone';
import { findPeak } from './peak';
import { performGates, renderPerformance } from './performance';
import { runSliced, runToEnd } from './slices';
import { stft } from './stft';
import { clockedProducer, ColumnHistory } from './waterfall';

const argmax = (values: ArrayLike<number>) => Array.from(values).reduce((best, value, i, all) => value > all[best] ? i : best, 0);

describe('blocks of a multiplier run', () => {
  it('lays out one block per gate of a simulated run, in order, all matching the reference', async () => {
    const run = await runLocalMultiplier({ noise: 0 });
    const blocks = blocksOfRun(run);
    expect(blocks.map(block => block.key)).toEqual(run.circuit.gates.map(gate => gate.id));
    expect(blocks.every(block => block.flag === 'ok' && block.gates.length === 1)).toBe(true);
    expect(blocks[0].samples).toBe(run.traces[0].capture!.microphone);
    expect(blocks[0].sampleRate).toBe(48000);
    expect(blocks[0].gates[0]).toMatchObject({ id: 'p00.and1', type: 'AND', wires: ['a0', 'b0'], inputs: [1, 1], output: 1, reference: 1, frequency: 1500, threshold: 1.5 });
    expect(blocks[0].gates[0].amplitude).toBeCloseTo(2, 6);
    expect(carriersOf(blocks)).toEqual([1500]);
    expect(decodedProduct(run)).toBe(143);
  });

  it('flags gates whose decoded bit differs from the digital reference', async () => {
    const run = await runLocalMultiplier({ phase: 125, noise: 0 });
    const blocks = blocksOfRun(run);
    const diverged = blocks.filter(block => block.flag === 'diverged');
    expect(diverged.length).toBeGreaterThan(0);
    for (const block of diverged) expect(block.gates[0].output).not.toBe(block.gates[0].reference);
    for (const block of blocks.filter(block => block.flag === 'ok')) expect(block.gates[0].output).toBe(block.gates[0].reference);
    expect(decodedProduct(run)).not.toBe(143);
  });

  it('marks captures from a failed microphone as invalid, with no samples', async () => {
    const circuit = buildMultiplier(4);
    const { trace } = await executeCircuit(circuit, 13, 11, { ...idealConfig, microphoneFailed: true }, new SimulatedAcousticBackend());
    const blocks = blocksOfRun({ circuit, traces: trace, a: 13, b: 11 });
    expect(blocks.length).toBe(circuit.gates.length);
    expect(blocks.every(block => block.flag === 'invalid' && block.samples === null)).toBe(true);
    expect(spectraOf(blocks[0]).length).toBe(COLUMNS_PER_BLOCK);
    expect(Math.max(...spectraOf(blocks[0]).map(column => Math.max(...column)))).toBe(0);
  });

  // A hardware-shaped trace: a raw 200 ms microphone window plus the calibration scale.
  function physicalTrace(run: { circuit: ReturnType<typeof buildMultiplier> }, index: number, frequency: number, level: number, scale: number, batch?: number): Trace {
    const gate = run.circuit.gates[index];
    const microphone = Float32Array.from({ length: 9600 }, (_, i) => level * Math.sin(2 * Math.PI * frequency * i / 48000));
    const config = { ...idealConfig, frequency, sampleCount: 9600 };
    const measurement = { ...estimateAmplitude(microphone, config), amplitude: level / scale };
    return {
      gate, batch, inputs: [1, 1], output: 1, timestamp: index, status: 'completed',
      capture: { microphone, left: microphone, right: microphone, valid: true, calibrationScale: scale, measurement, threshold: thresholdFor(gate.type), output: 1, config },
    };
  }

  it('normalises physical captures by the calibration scale', () => {
    const circuit = buildMultiplier(4);
    const traces = [physicalTrace({ circuit }, 0, 2200, 0.04, 0.02)];
    const [block] = blocksOfRun({ circuit, traces, a: 15, b: 15 });
    expect(block.samples).not.toBe(traces[0].capture!.microphone);
    expect(block.samples!.length).toBe(9600);
    expect(Math.max(...block.samples!)).toBeCloseTo(2, 3);
    expect(block.gates[0].amplitude).toBeCloseTo(2, 6);
    // The same capture is not normalised twice.
    expect(blocksOfRun({ circuit, traces, a: 15, b: 15 })[0].samples).toBe(block.samples);
    const columns = spectraOf(block);
    expect(columns.length).toBe(COLUMNS_PER_BLOCK);
    expect(Math.abs(argmax(columns[5]) * blockBinHz(block) - 2200)).toBeLessThan(blockBinHz(block));
    expect(columns[5][argmax(columns[5])]).toBeGreaterThan(1.7);
  });

  it('groups gates that shared one multi-carrier capture into a single block', () => {
    const circuit = buildMultiplier(4);
    const shared = physicalTrace({ circuit }, 0, 4190, 0.03, 0.03, 1);
    const second = { ...physicalTrace({ circuit }, 1, 5225, 0.03, 0.03, 1), capture: { ...shared.capture!, config: { ...shared.capture!.config, frequency: 5225 } } };
    const later = physicalTrace({ circuit }, 2, 4190, 0.03, 0.03, 2);
    const blocks = blocksOfRun({ circuit, traces: [shared, second, later], a: 15, b: 15 });
    expect(blocks.map(block => block.gates.map(gate => gate.id))).toEqual([['p00.and1', 'p01.and1'], ['p02.and1']]);
    expect(blocks[0].label).toBe('#1 ×2');
    expect(blocks[1].label).toBe('p02.and1');
    expect(carriersOf(blocks)).toEqual([4190, 5225]);
  });
});

describe('block spectra', () => {
  it('plans frames for simulated and hardware captures', () => {
    expect(planBlockStft(256)).toMatchObject({ size: 192, fftSize: 1024 });
    expect(planBlockStft(9600)).toMatchObject({ size: 1024, fftSize: 2048 });
    // The bin width does not depend on the simulated sample rate.
    for (const rate of [24000, 48000, 96000]) expect(rate / planBlockStft(256, rate).fftSize).toBe(46.875);
    for (const count of [256, 9600]) {
      const { size, offsets } = planBlockStft(count);
      expect(offsets.length).toBe(COLUMNS_PER_BLOCK);
      expect(offsets[0]).toBe(0);
      expect(offsets.at(-1)).toBe(count - size);
    }
  });

  it('shows a simulated gate at its carrier and caches the result', async () => {
    const run = await runLocalMultiplier({ noise: 0 });
    const [first] = blocksOfRun(run);
    expect(hasSpectra(first)).toBe(false);
    const columns = spectraOf(first);
    expect(hasSpectra(first)).toBe(true);
    expect(spectraOf(first)).toBe(columns);
    const binHz = blockBinHz(first);
    for (const column of columns) {
      expect(Math.abs(argmax(column) * binHz - 1500)).toBeLessThanOrEqual(binHz);
      expect(column[argmax(column)]).toBeCloseTo(2, 1);
    }
    // XOR(1,1) cancels: its block is silent at every frequency.
    const cancelled = blocksOfRun(run).find(block => block.gates[0].type === 'XOR' && block.gates[0].inputs.join('') === '11')!;
    expect(Math.max(...spectraOf(cancelled).map(column => Math.max(...column)))).toBeLessThan(1e-5);
  });

  it('resolves the carrier of a whole capture finely', () => {
    const samples = Float32Array.from({ length: 9600 }, (_, i) => 0.7 * Math.sin(2 * Math.PI * 2200 * i / 48000));
    const { magnitudes, binHz } = captureSpectrum(samples, 48000);
    expect(binHz).toBeLessThan(2);
    const peak = findPeak(magnitudes, binHz, 100, 10000)!;
    expect(peak.frequency).toBeCloseTo(2200, 0);
    expect(peak.magnitude).toBeCloseTo(0.7, 2);
    expect(captureSpectrum(new Float32Array(256), 48000).binHz).toBeCloseTo(48000 / 2048, 9);
  });
});

describe('synthetic performance', () => {
  it('decodes the right product from the rendered samples', () => {
    for (const [a, b] of [[13, 11], [0, 0], [15, 15], [1, 15], [7, 9]]) {
      const performance = renderPerformance(a, b);
      expect(performance.product).toBe(a * b);
      expect(performance.blocks.every(block => block.flag === 'ok')).toBe(true);
    }
  });

  it('gives each gate 250 ms on the next pentatonic carrier', () => {
    const performance = renderPerformance(13, 11);
    const scale = pentatonic('C6', 10);
    expect(performance.carriers).toEqual(scale);
    expect(performance.samplesPerGate).toBe(12000);
    expect(performance.blocks.length).toBe(64);
    expect(performance.audio.length).toBe(64 * 12000);
    performance.blocks.forEach((block, index) => {
      expect(block.gates[0].frequency).toBe(scale[index % 10]);
      expect(block.samples!.length).toBe(12000);
      expect(block.samples!.buffer).toBe(performance.audio.buffer);
    });
  });

  it('plays loud, soft and silent notes according to the interference', () => {
    const { blocks } = renderPerformance(13, 11);
    const reading = (type: string, inputs: string) => blocks.map(block => block.gates[0]).find(gate => gate.type === type && gate.inputs.join('') === inputs)!;
    expect(reading('AND', '11').amplitude).toBeCloseTo(2, 4);
    expect(reading('AND', '10').amplitude).toBeCloseTo(1, 4);
    expect(reading('AND', '00').amplitude).toBeCloseTo(0, 6);
    expect(reading('XOR', '11').amplitude).toBeLessThan(1e-4);
    expect(reading('XOR', '10').amplitude).toBeCloseTo(1, 4);
    expect(Math.max(...blocks.map(block => Math.max(...block.samples!.map(Math.abs))))).toBeLessThanOrEqual(2.0001);
  });

  it('shows each sounding gate on its own lane of the score', () => {
    const performance = renderPerformance(13, 11);
    const hop = 480;
    const { columns, binHz } = stft(performance.audio.subarray(0, 12 * 12000), { size: 2048, hop, sampleRate: 48000, centered: true, maxFrequency: 12000 });
    expect(columns.length).toBe(12 * 25);
    performance.blocks.slice(0, 12).forEach((block, index) => {
      const middle = columns[index * 25 + 12];
      const gate = block.gates[0];
      if ((gate.amplitude ?? 0) > 0.5) expect(Math.abs(findPeak(middle, binHz, 500, 6000)!.frequency - gate.frequency)).toBeLessThan(3);
      else expect(Math.max(...middle)).toBeLessThan(1e-3);
    });
  });
});

describe('sliced work', () => {
  it('renders the same performance in slices as in one go, and can be aborted', async () => {
    const whole = renderPerformance(7, 9);
    const sliced = await runSliced(performGates(7, 9), undefined, 0);
    expect(sliced.product).toBe(63);
    expect(sliced.audio).toEqual(whole.audio);
    expect(sliced.blocks.map(block => block.gates[0].output)).toEqual(whole.blocks.map(block => block.gates[0].output));
    const controller = new AbortController();
    const pending = runSliced(performGates(7, 9), controller.signal, 0);
    controller.abort();
    await expect(pending).rejects.toThrow();
  });

  it('yields between slices and returns the generator’s result', async () => {
    function* count() { for (let i = 0; i < 50; i++) yield i; return 'done'; }
    let otherTasks = 0;
    const timer = setInterval(() => { otherTasks++; }, 0);
    expect(await runSliced(count(), undefined, 0)).toBe('done');
    clearInterval(timer);
    expect(otherTasks).toBeGreaterThan(0);
    expect(runToEnd(count())).toBe('done');
  });
});

describe('waterfall plumbing', () => {
  it('paces columns by the clock, not by the frame rate', () => {
    let made = 0;
    const producer = clockedProducer(50, () => { made++; return new Float32Array(1); });
    expect(producer.next(1000).length).toBe(1);
    expect(producer.next(1005).length).toBe(0);
    expect(producer.next(1020).length).toBe(1);
    expect(producer.next(1065).length).toBe(2);
    for (let time = 1080; time <= 3000; time += 16) producer.next(time);
    // 2 s at 50 columns a second, give or take one, although frames came every 16 ms.
    expect(Math.abs(made - 101)).toBeLessThanOrEqual(1);
  });

  it('restarts its clock after a stall instead of flooding, and stops when the source ends', () => {
    const indices: number[] = [];
    const producer = clockedProducer(50, index => { indices.push(index); return index < 5 ? new Float32Array(1) : null; });
    producer.next(0);
    expect(producer.next(60000).length).toBe(1);
    expect(producer.next(60020).length).toBe(1);
    for (let time = 60040; time < 60400; time += 20) producer.next(time);
    expect(indices.filter(index => index < 5)).toEqual([0, 1, 2, 3, 4]);
    expect(producer.next(61000)).toEqual([]);
  });

  it('remembers only the most recent columns, oldest first', () => {
    const history = new ColumnHistory(3);
    const columns = [1, 2, 3, 4, 5].map(value => Float32Array.of(value));
    expect(history.recent(0)).toBeUndefined();
    columns.slice(0, 2).forEach(column => history.push(column));
    expect([...history.latest()].map(column => column[0])).toEqual([1, 2]);
    columns.slice(2).forEach(column => history.push(column));
    expect(history.length).toBe(3);
    expect([...history.latest()].map(column => column[0])).toEqual([3, 4, 5]);
    expect([...history.latest(2)].map(column => column[0])).toEqual([4, 5]);
    expect(history.recent(0)![0]).toBe(5);
    expect(history.recent(2)![0]).toBe(3);
    expect(history.recent(3)).toBeUndefined();
    history.clear();
    expect(history.length).toBe(0);
  });

  it('replays a performance through the live pipeline, landing each gate on its lane', () => {
    const performance = renderPerformance(13, 11);
    const producer = frameProducer(replayReader(performance.audio, performance.sampleRate), performance.sampleRate);
    const columns: Float32Array[] = [];
    // One call per 20 ms, as 50 animation frames a second would make.
    for (let time = 0; columns.length < 4 * 13; time += 1000 / LIVE_COLUMNS_PER_SECOND) columns.push(...producer.next(time + 0.001));
    const binHz = liveBinHz(performance.sampleRate);
    expect(binHz).toBeCloseTo(48000 / LIVE_FRAME, 9);
    expect(Math.max(...columns[0])).toBe(0);
    const columnsPerGate = LIVE_COLUMNS_PER_SECOND * 0.25;
    performance.blocks.slice(0, 4).forEach((block, index) => {
      // The last column inside a gate has a frame that lies wholly within that gate.
      const column = columns[Math.round((index + 1) * columnsPerGate) - 1];
      const gate = block.gates[0];
      if ((gate.amplitude ?? 0) > 0.5) expect(Math.abs(findPeak(column, binHz, 500, 6000)!.frequency - gate.frequency)).toBeLessThan(5);
      else expect(Math.max(...column)).toBeLessThan(0.05);
    });
    expect(columns[1]).not.toBe(columns[2]);
  });

  it('loops the replay after a pause', () => {
    const audio = Float32Array.from({ length: 4800 }, () => 1);
    const read = replayReader(audio, 48000, 0.1);
    const frame = new Float32Array(LIVE_FRAME);
    read(frame, 5);
    expect(frame.every(sample => sample === 1)).toBe(true);
    read(frame, 9);
    expect(frame.some(sample => sample === 0)).toBe(true);
    // The loop is 4800 + 4800 samples, ten columns: column 15 equals column 5.
    read(frame, 15);
    expect(frame.every(sample => sample === 1)).toBe(true);
  });
});

describe('microphone', () => {
  function fakeEnvironment(options: { reject?: unknown; contextFails?: boolean } = {}) {
    const log = { constraints: null as unknown, tracksStopped: 0, closed: 0, connections: [] as string[], disconnected: 0, listeners: [] as (() => void)[] };
    const tracks = [0, 1].map(() => ({
      stop: () => { log.tracksStopped++; },
      addEventListener: (_type: string, listener: () => void) => { log.listeners.push(listener); },
    }));
    const stream = { getTracks: () => tracks };
    const analyser = {
      fftSize: 0,
      getFloatTimeDomainData: (into: Float32Array) => { into.fill(0.25); },
    };
    const context = {
      sampleRate: 44100, state: 'running', destination: { name: 'speakers' },
      createMediaStreamSource: () => {
        if (options.contextFails) throw new Error('no graph');
        return { connect: (node: unknown) => { log.connections.push(node === analyser ? 'analyser' : 'other'); }, disconnect: () => { log.disconnected++; } };
      },
      createAnalyser: () => analyser,
      close: async () => { log.closed++; },
    };
    const environment = {
      mediaDevices: {
        getUserMedia: async (constraints: MediaStreamConstraints) => {
          log.constraints = constraints;
          if (options.reject) throw options.reject;
          return stream as unknown as MediaStream;
        },
      },
      createContext: () => context as unknown as AudioContext,
    } satisfies MicrophoneEnvironment;
    return { environment, log, analyser };
  }

  it('asks for a raw microphone and never connects it to the speakers', async () => {
    const { environment, log, analyser } = fakeEnvironment();
    const feed = await openMicrophone(2048, environment);
    expect(log.constraints).toEqual({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, video: false });
    expect(log.constraints).toBe(MICROPHONE_CONSTRAINTS);
    expect(log.connections).toEqual(['analyser']);
    expect(analyser.fftSize).toBe(2048);
    expect(feed.sampleRate).toBe(44100);
    const frame = new Float32Array(2048);
    feed.read(frame);
    expect(frame[100]).toBe(0.25);
  });

  it('releases every track and closes its audio context when stopped, once', async () => {
    const { environment, log } = fakeEnvironment();
    const feed = await openMicrophone(2048, environment);
    let ended = 0;
    feed.onEnded(() => { ended++; });
    expect(log.listeners.length).toBe(2);
    log.listeners[0]();
    expect(ended).toBe(1);
    feed.stop();
    feed.stop();
    expect(log.tracksStopped).toBe(2);
    expect(log.closed).toBe(1);
    expect(log.disconnected).toBe(1);
  });

  it('explains a refused permission, a missing device and an unsupported page', async () => {
    const refused = fakeEnvironment({ reject: Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }) });
    await expect(openMicrophone(2048, refused.environment)).rejects.toMatchObject({ kind: 'denied', message: expect.stringMatching(/refused.*Listen again/) });
    const missing = fakeEnvironment({ reject: Object.assign(new Error('none'), { name: 'NotFoundError' }) });
    await expect(openMicrophone(2048, missing.environment)).rejects.toMatchObject({ kind: 'missing' });
    expect(refused.log.closed).toBe(1);
    await expect(openMicrophone(2048, { createContext: () => { throw new Error('unused'); } })).rejects.toMatchObject({ kind: 'unsupported' });
    expect(toMicrophoneError(Object.assign(new Error('x'), { name: 'NotReadableError' })).kind).toBe('busy');
    const odd = toMicrophoneError(new Error('strange'));
    expect(odd).toBeInstanceOf(MicrophoneError);
    expect(odd.kind).toBe('unknown');
    expect(odd.message).toContain('strange');
  });

  it('lets go of the microphone if the audio graph cannot be built', async () => {
    const { environment, log } = fakeEnvironment({ contextFails: true });
    await expect(openMicrophone(2048, environment)).rejects.toBeInstanceOf(MicrophoneError);
    expect(log.tracksStopped).toBe(2);
    expect(log.closed).toBe(1);
  });
});
