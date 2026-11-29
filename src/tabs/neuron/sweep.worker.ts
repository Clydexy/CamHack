// Measures one point of a sweep curve per message, off the main thread.
import { SimulatedAcousticBackend } from '../../engine/acoustic';
import { buildMultiplier } from '../../engine/circuit';
import { capturePilot } from './inference';
import { classifierAccuracy, multiplierCorrectness, randomProducts, type CurveId, type SweepKind } from './sweep';
import { testset } from './testset';

export interface SweepTask { id: number; kind: SweepKind; curve: CurveId; x: number }
export interface SweepAnswer { id: number; y: number }

const backend = new SimulatedAcousticBackend();
const pilot = capturePilot(backend);
const circuit = buildMultiplier(4);
const products = randomProducts();

self.onmessage = async ({ data: task }: MessageEvent<SweepTask>) => {
  const y = task.curve === 'classifier'
    ? await classifierAccuracy(task.kind, task.x, testset, await pilot, backend)
    : await multiplierCorrectness(task.kind, task.x, products, circuit, backend);
  self.postMessage({ id: task.id, y } satisfies SweepAnswer);
};
