import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Pause, Play, RotateCcw, StepForward, Volume2, VolumeX, Zap } from 'lucide-react';
import type { TabProps } from '../registry';
import { stopAudio } from '../../shared/audio';
import { bridgeAvailable } from '../../shared/bridge';
import { noteName } from '../../shared/music';
import { Card, ModeBadge, Range, Stat, TabHeader } from '../../shared/ui';
import { BoardView } from './BoardView';
import { captureCount, CARRIER_CHOICES, formatDuration, hardwareSeconds } from './carriers';
import { COLOURS } from './draw';
import { hardwareDuration, hardwareGates, hardwareProblem } from './hardware';
import { RULE_NUMBERS, RULES, type EdgeMode, type RuleNumber } from './rules';
import { AutomatonSession, type StartMode } from './session';
import { playGeneration } from './sound';
import './automaton.css';

function Choice<T extends string | number>({ label, value, options, disabled, onChange }: {
  label: string; value: T; options: { value: T; label: string }[]; disabled?: boolean; onChange: (value: T) => void;
}) {
  return <label className="tab-select">{label}
    <select value={String(value)} disabled={disabled}
      onChange={event => onChange(options.find(option => String(option.value) === event.target.value)!.value)}>
      {options.map(option => <option key={String(option.value)} value={String(option.value)}>{option.label}</option>)}
    </select>
  </label>;
}

function Swatch({ colour, children }: { colour: string; children: ReactNode }) {
  return <span className="automaton-swatch"><i style={{ background: colour }}/>{children}</span>;
}

const RULE_OPTIONS = RULE_NUMBERS.map(rule => ({ value: rule, label: `Rule ${rule} · ${RULES[rule].formula}` }));
const EDGE_OPTIONS: { value: EdgeMode; label: string }[] = [
  { value: 'zero', label: 'Fixed zero' },
  { value: 'wrap', label: 'Wrap around' },
];
const START_OPTIONS: { value: StartMode; label: string }[] = [
  { value: 'centre', label: 'Single centre cell' },
  { value: 'random', label: 'Random' },
  { value: 'custom', label: 'Custom (click the top row)' },
];
const CARRIER_OPTIONS = CARRIER_CHOICES.map(count => ({ value: count, label: count === 1 ? '1 (one gate)' : String(count) }));

export default function AutomatonTab({ active }: TabProps) {
  const session = useMemo(() => new AutomatonSession(), []);
  useSyncExternalStore(session.subscribe, session.getVersion);
  const [sound, setSound] = useState(false);
  const [bridge, setBridge] = useState(false);

  useEffect(() => () => session.dispose(), [session]);

  useEffect(() => {
    const abort = new AbortController();
    void bridgeAvailable(abort.signal).then(available => { if (!abort.signal.aborted) setBridge(available); });
    return () => abort.abort();
  }, []);

  // Each simulated generation is played as it is decoded while the sound toggle is on.
  useEffect(() => {
    session.onGeneration = sound
      ? result => { if (session.audible) playGeneration(result, session.speed); }
      : null;
    return () => { session.onGeneration = null; };
  }, [session, sound]);

  useEffect(() => { if (!active) session.pause(); }, [active, session]);

  const halted = !active || session.state === 'paused' || session.state === 'ready';
  useEffect(() => { if (sound && halted) stopAudio(); }, [sound, halted]);

  const toggleSound = () => {
    if (sound) stopAudio();
    setSound(!sound);
  };

  const { settings, board, sync, hardware } = session;
  const { stats } = board;
  const locked = session.hardwareBusy;
  const running = session.state === 'running';
  const physical = board.source === 'physical';
  const shape = { cells: settings.cells, generations: settings.generations, gatesPerCell: RULES[settings.rule].gates.length };
  const bank = session.automaton.bank;
  const speakerProblem = hardwareProblem(settings);
  const faultNote = session.faultArmed ? 'Armed: the next cell where both speakers play gets its phase flipped.'
    : session.lastFault ? `Flipped the phase of ${session.lastFault}.` : '';

  return <div className="tab-page automaton-page">
    <TabHeader eyebrow="CELLULAR AUTOMATON" title="A fractal made by interference"
      subtitle={<>Rule 90 is one XOR per cell: the left speaker plays the left neighbour, the right speaker plays the right
        neighbour in antiphase, and the microphone decides the new cell from what survives. Each column computes on its own
        tone, so a row is a chord. When the speakers fall out of sync, one wrong cell seeds a scar that spreads down the triangle.</>}>
      <ModeBadge mode={board.source}/>
    </TabHeader>

    <div className="tab-grid">
      <div className="tab-stack">
        <Card title="Automaton">
          <div className="tab-stack automaton-fields">
            <Choice label="Rule" value={settings.rule} options={RULE_OPTIONS} disabled={locked}
              onChange={(rule: RuleNumber) => session.configure({ rule })}/>
            <Choice label="Starting row" value={session.startMode} options={START_OPTIONS} disabled={locked}
              onChange={mode => session.setStartMode(mode)}/>
            <div className="automaton-pair">
              <Choice label="Edges" value={settings.edge} options={EDGE_OPTIONS} disabled={locked}
                onChange={edge => session.configure({ edge })}/>
              <Choice label="Carriers per capture" value={settings.carriers} options={CARRIER_OPTIONS} disabled={locked}
                onChange={carriers => session.configure({ carriers })}/>
            </div>
          </div>
          <Range label="Cells" value={settings.cells} min={8} max={64} disabled={locked} onChange={cells => session.configure({ cells })}/>
          <Range label="Generations" value={settings.generations} min={4} max={64} disabled={locked}
            onChange={generations => session.configure({ generations })}/>
          {session.startMode === 'random' && <button className="ghost-button automaton-wide" disabled={locked}
            onClick={() => session.setStartMode('random')}>Roll another row</button>}
        </Card>

        <Card title="Run">
          <div className="tab-row">
            {running
              ? <button className="primary-button" onClick={() => session.pause()}><Pause size={14}/>Pause</button>
              : <button className="primary-button" disabled={locked} onClick={() => session.run()}><Play size={14}/>
                {session.state === 'paused' ? 'Resume' : session.state === 'finished' || physical ? 'Run again' : 'Run'}</button>}
            <button className="ghost-button" disabled={locked || running} onClick={() => void session.step()}><StepForward size={14}/>Step</button>
            <button className="ghost-button" disabled={locked} onClick={() => session.reset()}><RotateCcw size={14}/>Reset</button>
          </div>
          <Range label="Speed" value={session.speed} min={1} max={30} unit=" gen/s" onChange={speed => session.setSpeed(speed)}/>
          <button className={`ghost-button automaton-wide ${sound ? 'active' : ''}`} aria-pressed={sound} onClick={toggleSound}>
            {sound ? <Volume2 size={14}/> : <VolumeX size={14}/>}{sound ? 'Sound on: each generation is a chord' : 'Sound off'}
          </button>
        </Card>

        <Card title="Out of sync" aside="from the next capture on">
          <Range label="Phase error" value={sync.phase} min={0} max={180} unit="°" onChange={phase => session.setSync({ phase })}/>
          <Range label="Jitter" value={sync.jitter} min={0} max={90} unit="°" onChange={jitter => session.setSync({ jitter })}/>
          <Range label="Noise" value={sync.noise} min={0} max={40} unit="× tone" onChange={noise => session.setSync({ noise })}/>
          <div className="tab-row automaton-sync-buttons">
            <button className="ghost-button" disabled={physical || session.faultArmed || session.automaton.finished} onClick={() => session.armFault()}><Zap size={14}/>Inject one fault</button>
            <button className="ghost-button" onClick={() => session.resynchronise()}>Resynchronise</button>
          </div>
          {faultNote && <p className="tab-note" role="status">{faultNote}</p>}
          <p className="tab-note">Two tones meant to cancel leave 2·sin(error/2), which crosses the 0.5 threshold near 29°.
            The 200 ms fit averages noise away, so noise has to be many times louder than a tone to flip a cell.</p>
        </Card>

        {bridge && <Card title="Speakers" aside={<ModeBadge mode="physical"/>}>
          <p className="tab-note">One carrier, one gate every 512 ms: these {hardwareGates(settings)} gates take
            about {formatDuration(hardwareDuration(settings))} with calibration and pilot tones.</p>
          {speakerProblem && <p className="tab-note automaton-warning">{speakerProblem}</p>}
          <div className="tab-row automaton-sync-buttons">
            {locked
              ? <button className="ghost-button" onClick={() => session.stopSpeakers()}>Stop</button>
              : <button className="primary-button" disabled={!!speakerProblem} onClick={() => void session.runOnSpeakers()}>Run on speakers</button>}
          </div>
          {hardware.state !== 'idle' && <p className={`tab-note ${hardware.state === 'error' ? 'automaton-warning' : ''}`} role="status">
            {hardware.state === 'running' ? `Gate ${hardware.gates} of ${hardware.totalGates || hardwareGates(settings)}. ` : ''}{hardware.message}
          </p>}
        </Card>}
      </div>

      <div className="tab-stack">
        <Card title={`Rule ${board.shape.rule} · ${RULES[board.shape.rule].formula}`} aside={<ModeBadge mode={board.source}/>}>
          <BoardView session={session}/>
          <div className="automaton-legend">
            <Swatch colour={physical ? COLOURS.physical : COLOURS.simulated}>1, decoded from sound</Swatch>
            <Swatch colour={COLOURS.originOn}>wrong: this cell's gate misheard</Swatch>
            <Swatch colour={COLOURS.inheritedOn}>wrong because a cell above was</Swatch>
            <Swatch colour={COLOURS.offInCone}>within reach of a fault</Swatch>
          </div>
        </Card>

        <Card title="Run so far" aside={physical ? 'one gate per capture' : `${bank.length} carriers · ${noteName(bank[0])} to ${noteName(bank[bank.length - 1])}`}>
          <div className="stat-row">
            <Stat label="Generations" value={`${board.completed} / ${board.shape.generations}`}/>
            <Stat label="Gates evaluated" value={stats.gates}/>
            <Stat label="Captures" value={stats.captures}/>
            <Stat label="Gate errors" value={stats.gateErrors} tone={stats.gateErrors ? 'bad' : stats.gates ? 'good' : undefined}/>
            <Stat label="Cells wrong" value={stats.cellsWrong} tone={stats.cellsWrong ? 'bad' : stats.gates ? 'good' : undefined}/>
          </div>
          <p className="tab-note automaton-spaced">A gate error is a gate whose decoded bit is not what its own inputs call for. A cell is
            wrong when it differs from a digital run of the same rule, which is kept apart and only used to colour the picture.</p>
        </Card>

        <Card title="The same run on real speakers" aside="512 ms per capture">
          <table className="automaton-table">
            <thead><tr><th>Carriers</th><th>Captures</th><th>Time</th><th/></tr></thead>
            <tbody>{CARRIER_CHOICES.map(count => {
              const captures = captureCount(shape, count);
              return <tr key={count} className={!physical && count === settings.carriers ? 'automaton-current' : ''}>
                <td>{count}</td><td>{captures}</td><td>{formatDuration(hardwareSeconds(captures))}</td>
                <td>{count === 1 ? 'what the speaker runner does today' : `${Math.ceil(shape.cells / count)} capture${shape.cells > count ? 's' : ''} per gate layer`}</td>
              </tr>;
            })}</tbody>
          </table>
          <p className="tab-note automaton-spaced">Cells of a generation do not depend on each other, so cells on different carriers share a
            capture. A column's own gates ({shape.gatesPerCell} for this rule) still run one after another. Times include 20
            calibration tones and a 5-tone pilot every 8 captures; the 8 and 26 carrier rows are estimates, not measurements.</p>
        </Card>
      </div>
    </div>
  </div>;
}
