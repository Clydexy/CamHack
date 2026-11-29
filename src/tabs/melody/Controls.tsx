// Sidebar cards: what to compute, how to break it, and what else plays along.
import { RefreshCw, Speaker, Square } from 'lucide-react';
import { Card, ModeBadge, Range } from '../../shared/ui';
import type { PhysicalRun } from './physical';
import { songs } from './songs';

export type Mode = 'song' | 'chord';
export const WIDTHS = [2, 3, 4, 5, 6];
export const CARRIER_CAPS = [2, 3, 4, 5, 6, 8, 10];

function Operand({ label, value, max, onChange }: { label: string; value: number; max: number; onChange: (value: number) => void }) {
  return <label className="tab-select melody-operand">{label}
    <input type="number" min={0} max={max} value={value} className="mono"
      onChange={event => onChange(Math.max(0, Math.min(max, Math.round(Number(event.target.value) || 0))))}/>
  </label>;
}

export interface ProgramProps {
  a: number; b: number; width: number; mode: Mode; songId: string; maxCarriers: number; gateCount: number; disabled: boolean;
  onOperands: (a: number, b: number) => void;
  onWidth: (width: number) => void;
  onMode: (mode: Mode) => void;
  onSong: (id: string) => void;
  onMaxCarriers: (count: number) => void;
}

export function ProgramCard(props: ProgramProps) {
  const max = 2 ** props.width - 1;
  return <Card title="Program" aside={`${props.gateCount} gates`}>
    <fieldset className="melody-fields" disabled={props.disabled}>
      <div className="melody-operands">
        <Operand label="A" value={props.a} max={max} onChange={value => props.onOperands(value, props.b)}/>
        <span className="mono">×</span>
        <Operand label="B" value={props.b} max={max} onChange={value => props.onOperands(props.a, value)}/>
        <label className="tab-select">Bits
          <select value={props.width} onChange={event => props.onWidth(Number(event.target.value))}>
            {WIDTHS.map(width => <option key={width} value={width}>{width}</option>)}
          </select>
        </label>
      </div>
      <div className="melody-toggle" role="group" aria-label="Arrangement">
        <button type="button" className={props.mode === 'song' ? 'active' : ''} aria-pressed={props.mode === 'song'} onClick={() => props.onMode('song')}>Song</button>
        <button type="button" className={props.mode === 'chord' ? 'active' : ''} aria-pressed={props.mode === 'chord'} onClick={() => props.onMode('chord')}>Chords</button>
      </div>
      {props.mode === 'song'
        ? <label className="tab-select">Song
          <select value={props.songId} onChange={event => props.onSong(event.target.value)}>
            {songs.map(song => <option key={song.id} value={song.id}>{song.title} · {song.detail}</option>)}
          </select>
        </label>
        : <label className="tab-select">Carriers per capture
          <select value={props.maxCarriers} onChange={event => props.onMaxCarriers(Number(event.target.value))}>
            {CARRIER_CAPS.map(count => <option key={count} value={count}>up to {count} gates at once</option>)}
          </select>
        </label>}
    </fieldset>
    <p className="tab-note">{props.mode === 'song'
      ? 'Each gate, in evaluation order, takes the next note as its carrier. A 0 is silence, so the operands decide which notes sound.'
      : 'Gates that do not depend on each other share one capture, each on its own pentatonic carrier, and are decoded from the same microphone signal.'}</p>
  </Card>;
}

export function DisturbanceCard({ phase, jitter, disabled, onPhase, onJitter, onResync }:
  { phase: number; jitter: number; disabled: boolean; onPhase: (value: number) => void; onJitter: (value: number) => void; onResync: () => void }) {
  const clean = phase === 0 && jitter === 0;
  return <Card title="Hear it break" aside={clean ? 'in sync' : 'out of sync'}>
    <Range label="Phase error" value={phase} min={0} max={180} unit="°" disabled={disabled} onChange={onPhase}/>
    <Range label="Jitter" value={jitter} min={0} max={180} unit="°" disabled={disabled} onChange={onJitter}/>
    <button type="button" className="ghost-button melody-wide" disabled={disabled || clean} onClick={onResync}><RefreshCw size={13}/>Resynchronise</button>
    <p className="tab-note">Past 29° two cancelling tones no longer cancel; past 83° two adding tones no longer reach the AND threshold. A wrong bit changes which later notes sound.</p>
  </Card>;
}

export function AccompanimentCard({ enabled, shift, disabled, onToggle }:
  { enabled: boolean; shift: number | null; disabled: boolean; onToggle: (enabled: boolean) => void }) {
  return <Card title="Accompaniment" aside="off-carrier">
    <label className="melody-check"><input type="checkbox" checked={enabled} disabled={disabled} onChange={event => onToggle(event.target.checked)}/>Bass line under the gates</label>
    <div className="melody-proof">
      <b className="mono">{enabled && shift !== null ? shift.toExponential(1) : '·'}</b>
      <small>largest change in any gate's measured amplitude, bass on versus off (thresholds are 0.5 and 1.5)</small>
    </div>
    <p className="tab-note">The bass plays on both speakers, into the simulated microphone too, on 5 Hz-grid frequencies no gate uses. Over the 200 ms window it is orthogonal to every carrier, so the fit does not see it.</p>
  </Card>;
}

export function HardwareCard({ run, canStart, onStart, onStop, onDismiss }:
  { run: PhysicalRun | null; canStart: boolean; onStart: () => void; onStop: () => void; onDismiss: () => void }) {
  const busy = run?.status === 'calibrating' || run?.status === 'playing';
  return <Card title="Speakers" aside={<ModeBadge mode="physical"/>}>
    {!run && <button type="button" className="primary-button melody-wide" disabled={!canStart} onClick={onStart}><Speaker size={14}/>Run on speakers</button>}
    {busy && <button type="button" className="ghost-button melody-wide" onClick={onStop}><Square size={12}/>Stop</button>}
    {run && !busy && <button type="button" className="ghost-button melody-wide" onClick={onDismiss}>Back to simulation</button>}
    <p className="tab-note">{!run ? (canStart ? 'Calibrates every note of the song on each speaker, then plays one gate per 512 ms segment through the real speakers and microphone.' : 'Hardware plays the song arrangement; switch from Chords to Song to use it.')
      : run.status === 'calibrating' ? 'Calibrating every note on each speaker…'
      : run.status === 'playing' ? `Playing. ${run.notes.length} notes calibrated, ${run.pilots} pilot re-calibrations so far.`
      : run.status === 'complete' ? `Finished on the speakers after ${run.pilots} pilot re-calibrations.`
      : run.status === 'stopped' ? 'Stopped.'
      : <span className="red-text">{run.message ?? 'The run failed.'}</span>}</p>
    {run && run.notes.length > 0 && <div className="melody-calibration" title="Right-speaker phase at which the two speakers add, per note, as last measured">
      {run.notes.map(note => <span key={note.frequency}><b>{note.note}</b>{note.phase}°</span>)}
    </div>}
  </Card>;
}
