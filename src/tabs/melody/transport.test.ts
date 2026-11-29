import { describe, expect, it } from 'vitest';
import { buildMultiplier } from '../../engine/circuit';
import { eventsBetween, type AudioEvent } from './playback';
import { scheduleSong } from './schedule';
import { songById } from './songs';
import { LOOKAHEAD_MS, Transport, type TransportHost } from './transport';

const schedule = scheduleSong(buildMultiplier(2), songById('jingle'));  // 8 gates: E E E:2 E E E:2 E G = 10 beats
const events: AudioEvent[] = schedule.slots.map(slot => ({ start: slot.start, beats: slot.beats, tones: [] }));

// A transport on a hand-wound clock that records when each note would start, in ms of clock time.
function rig(overrides: Partial<TransportHost> = {}) {
  const clock = { now: 0 };
  const sounded: { start: number; at: number }[] = [];
  const log = { halts: 0, steps: [] as number[] };
  const host: TransportHost = {
    slots: schedule.slots, totalBeats: schedule.totalBeats, beatMs: 500, loop: false,
    onQueue: (after, until, msUntil) => { for (const event of eventsBetween(events, after, until)) sounded.push({ start: event.start, at: clock.now + msUntil(event.start) }); },
    onStep: slot => log.steps.push(slot),
    onHalt: () => { log.halts++; },
    ...overrides,
  };
  const transport = new Transport(() => host, () => clock.now);
  const run = (ms: number, frame = 16) => { for (let t = 0; t < ms; t += frame) { clock.now += frame; transport.tick(); } };
  return { transport, clock, sounded, log, host, run };
}

describe('transport', () => {
  it('starts idle with nothing reached', () => {
    const { transport, host } = rig();
    expect([transport.status, transport.position]).toEqual(['idle', 0]);
    expect(host.slots.length).toBe(8);
  });
  it('queues every note once, at its beat, ahead of the playhead', () => {
    const { transport, sounded, run } = rig();
    transport.play();
    expect(sounded).toEqual([{ start: 0, at: 0 }]);
    run(6000);
    expect(sounded.map(note => note.start)).toEqual(schedule.slots.map(slot => slot.start));
    for (const note of sounded) expect(note.at).toBeCloseTo(note.start * 500, 6);
    expect(transport.status).toBe('done');
    expect(transport.position).toBe(10);
  });
  it('never queues further ahead than the lookahead', () => {
    const { transport, clock, host, run } = rig();
    let furthest = 0;
    host.onQueue = (_after, until) => { furthest = Math.max(furthest, until * 500 - clock.now); };
    transport.play();
    run(2000);
    expect(furthest).toBeLessThanOrEqual(LOOKAHEAD_MS + 1e-6);
  });
  it('halts sound on pause and resumes without replaying the note under the playhead', () => {
    const { transport, sounded, log, run } = rig();
    transport.play();
    run(1250);   // inside the two-beat note that started at beat 2
    transport.pause();
    expect(transport.status).toBe('paused');
    expect(log.halts).toBe(1);
    const before = sounded.length;
    transport.play();
    run(400);
    expect(sounded.slice(before).map(note => note.start)).toEqual([]);
    run(1000);
    expect(sounded.slice(before).map(note => note.start)).toEqual([4, 5]);
  });
  it('follows a tempo change mid-run', () => {
    const { transport, host, sounded, clock, run } = rig();
    transport.play();
    run(992);                 // just short of beat 2
    host.beatMs = 250;
    run(1000, 8);             // four more beats
    expect(transport.position).toBeCloseTo(992 / 500 + 1000 / 250, 6);
    expect(sounded.find(note => note.start === 4)!.at).toBeLessThan(clock.now);
  });
  it('steps one slot at a time and sounds it', () => {
    const { transport, log } = rig();
    transport.step();
    expect([transport.status, transport.position, log.steps]).toEqual(['paused', 0, [0]]);
    transport.step(); transport.step();
    expect([transport.position, log.steps]).toEqual([2, [0, 1, 2]]);
    for (let i = 0; i < 6; i++) transport.step();
    expect(transport.status).toBe('done');
    expect(log.steps).toHaveLength(8);
  });
  it('loops without dropping or doubling the first note', () => {
    const { transport, sounded, run } = rig({ loop: true });
    transport.play();
    run(5000 * 2 + 600);
    expect(transport.status).toBe('playing');
    const starts = schedule.slots.map(slot => slot.start);
    expect(sounded.map(note => note.start)).toEqual([...starts, ...starts, 0, 1]);
    sounded.forEach((note, i) => expect(note.at).toBeCloseTo(Math.floor(i / 8) * 5000 + note.start * 500, 6));
  });
  it('drops notes it is badly late for instead of playing them in a burst', () => {
    const { transport, clock, sounded } = rig();
    transport.play();
    clock.now += 1600;        // the page was asleep for three beats
    transport.tick();
    expect(sounded.map(note => note.start)).toEqual([0]);
  });
  it('restarts on a new schedule, but keeps a finished run finished', () => {
    const { transport, host, run } = rig();
    transport.play(); run(700);
    transport.retarget();
    expect([transport.status, transport.position]).toEqual(['idle', 0]);
    transport.finish();
    host.totalBeats = 37;
    transport.retarget();
    expect([transport.status, transport.position]).toEqual(['done', 37]);
  });
  it('plays again from the top after finishing', () => {
    const { transport, sounded } = rig();
    transport.finish();
    transport.play();
    expect(transport.position).toBe(0);
    expect(sounded).toEqual([{ start: 0, at: 0 }]);
  });
});
