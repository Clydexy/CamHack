// Source A: the Multiplier tab's latest run, one block of sound per gate capture.
import { useMemo, useRef, useState } from 'react';
import type { MultiplierRun } from '../../shared/runStore';
import { useMultiplierRun } from '../../shared/runStore';
import { Card, ModeBadge, Stat } from '../../shared/ui';
import { axisFor } from './axis';
import { blockBinHz, COLUMNS_PER_BLOCK } from './blockSpectra';
import { blocksOfRun, carriersOf } from './blocks';
import { GateDetail } from './GateDetail';
import { decodedProduct, runLocalMultiplier, type LocalRunOptions } from './localRun';
import { hertzLane, UNIT_CEILING_DB, UNIT_REFERENCE, type SourceProps } from './settings';
import { SpectrogramCanvas } from './SpectrogramCanvas';
import { useBlockSpectra } from './useBlockSpectra';

// Keeps returning the value it had when `frozen` became true, so a hidden tab does no work.
function useFrozenWhile<T>(frozen: boolean, value: T): T {
  const held = useRef(value);
  if (!frozen) held.current = value;
  return held.current;
}

function LocalRunButtons({ busy, onRun }: { busy: boolean; onRun: (options: LocalRunOptions) => void }) {
  return <div className="tab-row">
    <button className="primary-button" disabled={busy} onClick={() => onRun({})}>Run 13 × 11 in simulation</button>
    <button className="ghost-button" disabled={busy} onClick={() => onRun({ phase: 125 })}>…with the speakers 125° out of sync</button>
  </div>;
}

export function RunView({ active, scale, rangeDb }: SourceProps) {
  const published = useMultiplierRun();
  const [local, setLocal] = useState<MultiplierRun | null>(null);
  const [busy, setBusy] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  // The Multiplier tab's run wins once it has captured something; until then a run made here shows.
  const fromMultiplier = !!published && published.traces.length > 0;
  const run = useFrozenWhile(!active, fromMultiplier ? published : local);

  const blocks = useMemo(() => run ? blocksOfRun(run) : [], [run]);
  const columns = useBlockSpectra(blocks, active);
  const carriers = useMemo(() => carriersOf(blocks), [blocks]);

  const runLocally = async (options: LocalRunOptions) => {
    setBusy(true);
    try { setLocal(await runLocalMultiplier(options)); } finally { setBusy(false); }
  };

  if (!run || !blocks.length) {
    return <Card title="Latest multiplier run">
      <div className="spectrogram-empty">
        <p>No run to show yet. Execute the circuit on the <a href="#/multiplier">Multiplier</a> tab and its captures appear here as they are decoded, or make a simulated run right here.</p>
        <LocalRunButtons busy={busy} onRun={runLocally}/>
      </div>
    </Card>;
  }

  const mode = run.physical ? 'physical' : 'simulated';
  // Geometry comes from a block that has samples; the first may be a failed capture.
  const first = blocks.find(block => block.samples) ?? blocks[0];
  const nyquist = first.sampleRate / 2;
  const axis = axisFor(scale, carriers, nyquist);
  const floorDb = UNIT_CEILING_DB - rangeDb;
  // A multi-carrier batch decodes several gates from one capture, so the number of blocks is
  // only known once the run ends; until then reserve room for the fewest it could take.
  const batched = blocks.some(block => block.gates.length > 1) || run.carriers > 1;
  const expectedBlocks = batched ? Math.ceil(run.circuit.gates.length / Math.max(1, run.carriers)) : run.circuit.gates.length;
  const totalBlocks = Math.max(blocks.length, run.running || !batched ? expectedBlocks : blocks.length);
  const selectedIndex = selectedKey === null ? -1 : blocks.findIndex(block => block.key === selectedKey);
  // Until the user picks a block, follow the newest capture.
  const selected = selectedIndex >= 0 ? selectedIndex : blocks.length - 1;
  const captureMs = (first.samples?.length ?? 0) / first.sampleRate * 1000;
  const diverged = blocks.reduce((count, block) => count + block.gates.filter(gate => gate.reference !== null && gate.output !== null && gate.output !== gate.reference).length, 0);
  const product = decodedProduct(run);
  const gatesDecoded = run.traces.length;

  return <>
    <Card title={fromMultiplier ? 'Latest multiplier run' : 'Simulated run made in this tab'} aside={<ModeBadge mode={mode}/>}>
      <div className="tab-stack">
        <div className="stat-row">
          <Stat label="Operands" value={`${run.a} × ${run.b}`}/>
          <Stat label={run.running ? 'Gates decoded · running' : 'Gates decoded'} value={`${gatesDecoded} / ${run.circuit.gates.length}`}/>
          <Stat label="Product read from sound" value={product ?? '—'} tone={product === null ? undefined : product === run.a * run.b ? 'good' : 'bad'}/>
          <Stat label="Bits off the reference" value={diverged} tone={diverged ? 'bad' : 'good'}/>
          <Stat label={carriers.length > 1 ? 'Carriers' : 'Carrier'} value={carriers.length > 1 ? carriers.length : `${carriers[0] ?? '—'} Hz`}/>
          <Stat label="Each capture" value={`${captureMs.toFixed(captureMs < 10 ? 1 : 0)} ms`}/>
        </div>
        <SpectrogramCanvas active={active} binHz={blockBinHz(first)} axis={axis} floorDb={floorDb} ceilDb={UNIT_CEILING_DB}
          lanes={carriers.map(hertzLane)} levelReference={UNIT_REFERENCE}
          ariaLabel={`Spectrogram of ${blocks.length} gate captures from a ${mode} multiplier run`}
          timeline={{
            kind: 'blocks', columns, columnsPerBlock: COLUMNS_PER_BLOCK, totalBlocks,
            labels: blocks.map(block => block.label), flags: blocks.map(block => block.flag),
            selected, onSelect: index => setSelectedKey(blocks[index].key),
            describeTime: (index, fraction) => `${blocks[index].label} +${(fraction * captureMs).toFixed(captureMs < 10 ? 2 : 0)} ms`,
          }}/>
        <p className="tab-note">
          Each block is one microphone capture, in the order the gates ran; the captures are separate recordings, shown side by side.
          A red marker means the bit decoded from that capture differs from the digital reference, amber that no bit could be decoded.
          {run.physical ? ' Levels are divided by the calibration scale measured at the start of the run.' : ''}
        </p>
        {!fromMultiplier && <LocalRunButtons busy={busy} onRun={runLocally}/>}
      </div>
    </Card>
    <GateDetail block={blocks[selected] ?? null} axis={axis} floorDb={floorDb} ceilDb={UNIT_CEILING_DB} badge={<ModeBadge mode={mode}/>}/>
  </>;
}
