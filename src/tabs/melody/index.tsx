// Melody: the multiplier performs a song. Every gate is evaluated on the pitch of the next note.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pause, Play, Repeat, RotateCcw, SkipForward, StepForward, Volume2, VolumeX } from 'lucide-react';
import type { TabProps } from '../registry';
import { buildMultiplier } from '../../engine/circuit';
import { setVolume } from '../../shared/audio';
import { Card, ModeBadge, Range, Stat, TabHeader } from '../../shared/ui';
import { compareWithReference } from './annotate';
import { AccompanimentCard, DisturbanceCard, HardwareCard, ProgramCard, type Mode } from './Controls';
import type { GateResult } from './engine';
import { Inspector } from './Inspector';
import { decodedGates } from './physical';
import { PianoRoll } from './PianoRoll';
import { bassEvents, eventsBetween, melodyEvents, type AudioEvent } from './playback';
import { productSoFar } from './product';
import { scheduleChords, scheduleSong, type Schedule, type Slot } from './schedule';
import { chordBass, songById } from './songs';
import { SoundQueue } from './sound';
import { useAcousticRun } from './useAcousticRun';
import { usePhysicalRun } from './usePhysicalRun';
import { useTransport } from './useTransport';
import './melody.css';

const HARDWARE_BEAT_MS = 512;
const NO_SLOTS: Slot[] = [];
const NO_RESULTS: GateResult[] = [];

export default function MelodyTab({ active }: TabProps) {
  const [width, setWidth] = useState(4);
  const [operands, setOperands] = useState({ a: 15, b: 15 });
  const [mode, setMode] = useState<Mode>('song');
  const [songId, setSongId] = useState('jingle');
  const [maxCarriers, setMaxCarriers] = useState(5);
  const [phase, setPhase] = useState(0);
  const [jitter, setJitter] = useState(0);
  const [accompany, setAccompany] = useState(false);
  const [beatMs, setBeatMs] = useState(HARDWARE_BEAT_MS);
  const [loop, setLoop] = useState(false);
  const [sound, setSound] = useState(false);
  const [volume, setVolumeLevel] = useState(0.2);
  const [selected, setSelected] = useState<number | null>(null);

  const song = songById(songId);
  const circuit = useMemo(() => buildMultiplier(width), [width]);
  const schedule: Schedule = useMemo(
    () => mode === 'song' ? scheduleSong(circuit, song) : scheduleChords(circuit, maxCarriers),
    [circuit, mode, song, maxCarriers]);
  const bass = accompany ? (mode === 'song' ? song.bass : chordBass) : null;
  const { run, computing } = useAcousticRun(circuit, schedule, { ...operands, phase, jitter, bass });
  const physical = usePhysicalRun();

  // Sound: exactly the tones of the run on show, queued a little ahead of the playhead.
  const melody = useMemo(() => run ? melodyEvents(run.schedule, run.results) : [], [run]);
  const bassline = useMemo(() => run?.settings.bass ? bassEvents(run.settings.bass, run.schedule.totalBeats) : null, [run]);
  const [speaker] = useState(() => new SoundQueue());
  const queue = (event: AudioEvent | undefined, delayMs: number) => { if (sound) speaker.queue(event, beatMs, delayMs); };
  const silence = useCallback(() => speaker.halt(), [speaker]);

  const transport = useTransport({
    slots: run?.schedule.slots ?? NO_SLOTS, totalBeats: run?.schedule.totalBeats ?? 0, beatMs, loop,
    onQueue: (after, until, msUntil) => {
      for (const event of eventsBetween(melody, after, until)) queue(event, msUntil(event.start));
      for (const event of eventsBetween(bassline ?? [], after, until)) queue(event, msUntil(event.start));
    },
    onStep: slot => queue(melody[slot], 0),
    onHalt: silence,
  });
  const { status, pause, reset } = transport;

  const onHardware = physical.run !== null;
  useEffect(() => {
    if ((!active || onHardware) && status === 'playing') pause();
    if (!active) silence();
  }, [active, onHardware, status, pause, silence]);
  useEffect(() => () => silence(), [silence]);
  useEffect(() => setSelected(null), [run?.schedule, physical.run?.schedule]);

  const toggleSound = () => {
    if (sound) silence(); else setVolume(volume);
    setSound(!sound);
  };

  // One view for both sources: the simulated run under the transport, or the hardware run as it arrives.
  const shown = physical.run
    ? { ...physical.run, results: physical.run.results, reached: decodedGates(physical.run), source: 'physical' as const }
    : run && { circuit: run.circuit, schedule: run.schedule, a: run.settings.a, b: run.settings.b, results: run.results, reached: transport.reached, source: 'simulated' as const };
  const results = shown?.results ?? NO_RESULTS;
  const verdict = useMemo(
    () => shown ? compareWithReference(shown.circuit, shown.a, shown.b, shown.schedule, results.map(result => result?.output)) : null,
    [shown?.circuit, shown?.schedule, shown?.a, shown?.b, results]);

  if (!shown || !verdict) return <div className="tab-page"><TabHeader eyebrow="ACOUSTIC SEQUENCER" title="Melody"/><p className="tab-note">Tuning up…</p></div>;

  const { schedule: score } = shown;
  const gatesReached = shown.source === 'physical' ? shown.reached : score.slots.slice(0, shown.reached).reduce((count, slot) => count + slot.gates.length, 0);
  const revealed = (order: number) => shown.source === 'physical' ? order < shown.reached : score.gates[order].slot < shown.reached;
  const wrongSoFar = verdict.wrong.filter((wrong, order) => wrong && revealed(order)).length;
  const soundingSoFar = results.filter((result, order) => result && revealed(order) && (result.left || result.right)).length;
  const product = productSoFar(shown.circuit, score, results, revealed);
  const finished = gatesReached === score.gates.length;

  const playing = shown.source === 'simulated' && status === 'playing';
  const underPlayhead = shown.source === 'physical'
    ? (shown.reached > 0 && !finished ? score.gates[shown.reached - 1].slot : null)
    : (status === 'playing' || status === 'paused') && shown.reached > 0 ? shown.reached - 1 : null;
  const position = shown.source === 'physical'
    ? (shown.reached > 0 && !finished ? score.gates[shown.reached - 1].start : null)
    : status === 'playing' || status === 'paused' ? transport.position : null;
  const inspected = selected ?? (underPlayhead !== null ? score.slots[underPlayhead].gates[0] : null);
  const sequentialCaptures = score.gates.length;

  return <div className="tab-page">
    <TabHeader eyebrow="ACOUSTIC SEQUENCER" title="Melody"
      subtitle="The detector fits one known frequency per gate, so every gate can have its own pitch. Here the multiplier's gates take the notes of a song as carriers, and the bits being multiplied decide which notes are heard.">
      <ModeBadge mode={shown.source}/>
    </TabHeader>
    <div className="tab-grid">
      <div className="tab-stack">
        <ProgramCard a={operands.a} b={operands.b} width={width} mode={mode} songId={songId} maxCarriers={maxCarriers}
          gateCount={circuit.gates.length} disabled={onHardware}
          onOperands={(a, b) => setOperands({ a, b })}
          onWidth={next => { setWidth(next); setOperands(({ a, b }) => ({ a: Math.min(a, 2 ** next - 1), b: Math.min(b, 2 ** next - 1) })); }}
          onMode={setMode} onSong={setSongId} onMaxCarriers={setMaxCarriers}/>
        <DisturbanceCard phase={phase} jitter={jitter} disabled={onHardware} onPhase={setPhase} onJitter={setJitter}
          onResync={() => { setPhase(0); setJitter(0); }}/>
        <AccompanimentCard enabled={accompany} shift={run?.maxBassShift ?? null} disabled={onHardware} onToggle={setAccompany}/>
        {physical.available && <HardwareCard run={physical.run} canStart={mode === 'song'}
          onStart={() => { reset(); physical.start(circuit, song, operands.a, operands.b); }}
          onStop={physical.stop} onDismiss={physical.dismiss}/>}
      </div>
      <div className="tab-stack">
        <Card title={`${shown.a} × ${shown.b}`} aside={<ModeBadge mode={shown.source}/>}>
          <div className="stat-row">
            <Stat label={finished ? 'Acoustic product' : 'Acoustic product so far'} value={<>{product.value ?? '–'}<span className="melody-bits">{product.bits}</span></>}
              tone={product.value === null ? undefined : product.value === verdict.reference ? 'good' : 'bad'}/>
            <div className="stat"><b>{verdict.reference}</b><small>Digital reference</small></div>
            <Stat label="Gates played" value={`${gatesReached}/${score.gates.length}`}/>
            <Stat label="Notes that sounded" value={soundingSoFar}/>
            <Stat label="Bits differing" value={wrongSoFar} tone={wrongSoFar ? 'bad' : gatesReached ? 'good' : undefined}/>
            {score.mode === 'chord' && <Stat label={`Captures · ${sequentialCaptures} if sequential`} value={`${score.slots.length}`} tone="good"/>}
          </div>
        </Card>
        <Card title="Piano roll" aside={shown.source === 'physical' ? 'one gate per 512 ms segment' : computing ? 'recomputing…' : `${score.totalBeats} beats · ${(score.totalBeats * beatMs / 1000).toFixed(0)} s`}>
          {shown.source === 'simulated' && <div className="melody-transport">
            <div className="tab-row">
              {playing
                ? <button type="button" className="primary-button" onClick={transport.pause}><Pause size={14}/>Pause</button>
                : <button type="button" className="primary-button" onClick={transport.play}><Play size={14}/>{status === 'paused' ? 'Resume' : 'Play'}</button>}
              <button type="button" className="ghost-button" onClick={transport.step} disabled={playing || status === 'done'} title="Evaluate the next capture"><StepForward size={13}/>Step</button>
              <button type="button" className="ghost-button" onClick={transport.finish} disabled={status === 'done'} title="Show the whole run at once"><SkipForward size={13}/>Finish</button>
              <button type="button" className="ghost-button" onClick={transport.reset} disabled={status === 'idle'}><RotateCcw size={13}/>Reset</button>
              <button type="button" className={`ghost-button ${loop ? 'active' : ''}`} aria-pressed={loop} onClick={() => setLoop(!loop)}><Repeat size={13}/>Loop</button>
              <button type="button" className={`ghost-button ${sound ? 'active' : ''}`} aria-pressed={sound} onClick={toggleSound}>
                {sound ? <Volume2 size={13}/> : <VolumeX size={13}/>}Sound {sound ? 'on' : 'off'}</button>
            </div>
            <div className="melody-sliders">
              <Range label="One beat" value={beatMs} min={128} max={1024} step={32} unit={` ms · ${Math.round(60000 / beatMs)} bpm`} onChange={setBeatMs}/>
              {sound && <Range label="Volume" value={volume} min={0} max={1} step={0.05} onChange={next => { setVolumeLevel(next); setVolume(next); }}/>}
            </div>
          </div>}
          <PianoRoll schedule={score} results={results} wrong={verdict.wrong} reached={shown.reached} position={position}
            follow={playing || shown.source === 'physical'} current={underPlayhead} selected={selected} onSelect={setSelected}
            bass={shown.source === 'simulated' ? bassline : null} bassNames={run?.settings.bass?.map(note => note.name) ?? null}/>
          <div className="melody-legend">
            <span><i className="scheduled"/>scheduled</span>
            <span><i className="left"/>left speaker · input A</span>
            <span><i className="right"/>right speaker · input B</span>
            <span><i className="both"/>both speakers</span>
            <span><i className="silent"/>both inputs 0 · silence</span>
            <span><i className="wrong"/>bit differs from reference</span>
          </div>
        </Card>
        <Card title="Gate" aside={<ModeBadge mode={shown.source}/>}>
          {inspected === null
            ? <p className="tab-note">Select a note to see its gate: the two inputs, the carrier, the amplitude the detector measured, the threshold and the decoded bit.</p>
            : <Inspector entry={score.gates[inspected]} order={inspected} result={revealed(inspected) ? results[inspected] : undefined}
              expected={verdict.expected[inspected]} pinned={selected !== null}/>}
        </Card>
      </div>
    </div>
  </div>;
}
