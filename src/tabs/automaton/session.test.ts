import { describe, expect, it } from 'vitest';
import { referenceRows } from './reference';
import { AutomatonSession, startRow, type RunState } from './session';

// Resolves once the session reaches `state`.
function reaches(session: AutomatonSession, state: RunState): Promise<void> {
  return new Promise(resolve => {
    const check = () => {
      if (session.state !== state) return false;
      unsubscribe();
      resolve();
      return true;
    };
    const unsubscribe = session.subscribe(check);
    check();
  });
}

function smallSession() {
  const session = new AutomatonSession();
  session.setSpeed(1000);
  session.configure({ cells: 9, generations: 6 });
  return session;
}

describe('starting rows', () => {
  it('builds the three kinds', () => {
    expect(startRow('centre', 9, [], 1)).toEqual([0, 0, 0, 0, 1, 0, 0, 0, 0]);
    expect(startRow('custom', 5, [1, 1, 0, 1, 1, 1, 1], 1)).toEqual([1, 1, 0, 1, 1]);
    expect(startRow('custom', 5, [1, 1], 1)).toEqual([1, 1, 0, 0, 0]);
    const random = startRow('random', 64, [], 7);
    expect(random).toEqual(startRow('random', 64, [], 7));
    expect(random).not.toEqual(startRow('random', 64, [], 8));
    expect(random.filter(Boolean).length).toBeGreaterThan(16);
  });
});

describe('automaton session', () => {
  it('runs to the end and fills the board from sound', async () => {
    const session = smallSession();
    let generations = 0;
    session.onGeneration = () => { generations++; };
    session.run();
    expect(session.state).toBe('running');
    await reaches(session, 'finished');
    expect(session.board.rows).toEqual(referenceRows(90, session.start, 6, 'zero'));
    expect(session.board.stats).toEqual({ gates: 54, captures: 6, gateErrors: 0, cellsWrong: 0, origins: 0 });
    expect(generations).toBe(6);
  });

  it('pauses after the generation in flight, steps one at a time and resumes', async () => {
    const session = smallSession();
    session.run();
    session.pause();
    expect(session.state).toBe('paused');
    await session.step();
    const afterStep = session.board.completed;
    expect(afterStep).toBe(1);
    await session.step();
    expect(session.board.completed).toBe(2);
    session.run();
    session.run();
    await reaches(session, 'finished');
    expect(session.board.completed).toBe(6);
    expect(session.board.stats.gates).toBe(54);
  });

  it('finishes rather than restarts when paused during the last generation', async () => {
    const session = smallSession();
    session.configure({ generations: 4 });
    for (let generation = 0; generation < 3; generation++) await session.step();
    session.run();
    session.pause();
    await reaches(session, 'finished');
    expect(session.board.completed).toBe(4);
    expect(session.board.stats.gates).toBe(36);
  });

  it('abandons the generation in flight when the automaton changes', async () => {
    const session = smallSession();
    session.run();
    session.configure({ rule: 150, cells: 8, edge: 'wrap' });
    expect(session.state).toBe('ready');
    expect(session.board.stats.gates).toBe(0);
    expect(session.board.completed).toBe(0);
    session.run();
    await reaches(session, 'finished');
    expect(session.board.rows).toEqual(referenceRows(150, session.start, 6, 'wrap'));
    expect(session.board.stats.gates).toBe(8 * 6 * 2);
  });

  it('lets the top row be edited only before the first generation', async () => {
    const session = smallSession();
    expect(session.editable).toBe(true);
    session.toggleStartCell(0);
    expect(session.startMode).toBe('custom');
    expect(session.start).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 0]);
    expect(session.board.rows[0]).toEqual(session.start);
    await session.step();
    expect(session.editable).toBe(false);
    session.toggleStartCell(1);
    expect(session.start[1]).toBe(0);
    session.reset();
    expect(session.editable).toBe(true);
    expect(session.board.completed).toBe(0);
  });

  it('injects one fault that scars the rest of the run, and resynchronises', async () => {
    const session = smallSession();
    session.setSync({ phase: 10 });
    session.armFault();
    expect(session.faultArmed).toBe(true);
    session.run();
    await reaches(session, 'finished');
    expect(session.lastFault).toBe('g2c4.xor1');
    expect(session.faultArmed).toBe(false);
    expect(session.board.stats.gateErrors).toBe(1);
    expect(session.board.stats.origins).toBe(1);
    expect(session.board.stats.cellsWrong).toBeGreaterThan(4);

    session.armFault();
    session.resynchronise();
    expect(session.sync).toEqual({ phase: 0, jitter: 0, noise: 0 });
    // Running again starts a clean automaton.
    session.run();
    await reaches(session, 'finished');
    expect(session.board.stats).toMatchObject({ gateErrors: 0, cellsWrong: 0 });
  });

  it('applies sync changes to the generations still to come', async () => {
    const session = smallSession();
    await session.step();
    await session.step();
    expect(session.board.stats.cellsWrong).toBe(0);
    session.setSync({ phase: 90 });
    session.run();
    await reaches(session, 'finished');
    expect(session.board.marks[1].concat(session.board.marks[2]).every(mark => mark === 0)).toBe(true);
    expect(session.board.stats.cellsWrong).toBeGreaterThan(0);
  });

  it('stops for good when disposed', async () => {
    const session = smallSession();
    session.run();
    session.dispose();
    expect(session.state).toBe('paused');
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(session.board.completed).toBe(0);
  });
});
