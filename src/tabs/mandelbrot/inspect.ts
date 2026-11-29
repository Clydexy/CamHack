// Replays a single pixel of a render on the main thread and lines its orbit up against the
// digital reference.
import { fixedFormat, referenceEscape, type FixedFormat } from './fixedPoint';
import { AcousticExecutor, buildIteration, newWires, type IterationCircuit, type OrbitPoint } from './iteration';
import { pixelAir, pixelConstant, referenceOrbit, renderPixel, type RenderJob } from './job';
import { OP_NAMES, type Air } from './waveGate';

export interface Misread {
  iteration: number;
  /** Position of the gate within the iteration circuit. */
  gate: number;
  type: string;
  /** The arithmetic unit the gate belongs to. */
  block: string;
}

export interface Inspection {
  index: number;
  column: number;
  row: number;
  format: FixedFormat;
  /** c as fixed-point words. */
  cx: number;
  cy: number;
  air: Air;
  /** z before each step, as words. An orbit that escapes ends on the point that failed the test. */
  acoustic: OrbitPoint[];
  reference: { x: number; y: number }[];
  acousticCount: number;
  referenceCount: number;
  limit: number;
  gates: number;
  gatesPerIteration: number;
  errors: number;
  firstMisread: Misread | null;
  /** First iteration at which the two orbits are at different points, or one has stopped. */
  divergedAt: number | null;
}

const circuits = new Map<number, IterationCircuit>();
/** The iteration circuit for a word size, built once per size. */
export function circuitFor(bits: number): IterationCircuit {
  let circuit = circuits.get(bits);
  if (!circuit) circuits.set(bits, circuit = buildIteration(fixedFormat(bits)));
  return circuit;
}

export function inspectPixel(job: RenderJob, index: number): Inspection {
  const circuit = circuitFor(job.bits);
  const executor = new AcousticExecutor();
  const acoustic: OrbitPoint[] = [];
  const acousticCount = renderPixel(job, circuit, executor, newWires(circuit.net), index, acoustic);
  const reference = referenceOrbit(job, index);
  const { cx, cy } = pixelConstant(job, circuit.format, index);
  const referenceCount = referenceEscape(circuit.format, cx, cy, job.limit);

  let divergedAt: number | null = null;
  for (let i = 0; i < Math.max(acoustic.length, reference.length) && divergedAt === null; i++) {
    const a = acoustic[i], r = reference[i];
    if (!a || !r || a.x !== r.x || a.y !== r.y) divergedAt = i;
  }
  // Same points throughout but a different verdict: the last escape test itself was misread.
  if (divergedAt === null && acousticCount !== referenceCount) divergedAt = acoustic.length - 1;

  const iteration = acoustic.findIndex(point => point.firstError >= 0);
  const gate = iteration < 0 ? -1 : acoustic[iteration].firstError;
  const firstMisread = iteration < 0 ? null : {
    iteration, gate,
    type: OP_NAMES[circuit.net.op[gate]],
    block: circuit.net.blocks.find(block => gate >= block.from && gate < block.to)?.name ?? '',
  };
  return {
    index, column: index % job.width, row: Math.floor(index / job.width),
    format: circuit.format, cx, cy, air: pixelAir(job, index),
    acoustic, reference, acousticCount, referenceCount, limit: job.limit,
    gates: executor.gates, gatesPerIteration: circuit.net.gateCount, errors: executor.errors,
    firstMisread, divergedAt,
  };
}
