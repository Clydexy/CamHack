// Plumbing for the scrolling view: a paced source of columns and a bounded history of them.

// Something the waterfall can ask, once per animation frame, for the columns that became due.
export interface ColumnProducer {
  next(nowMs: number): Float32Array[];
}

// Emits columns at a fixed rate whatever the frame rate. `makeColumn(index)` is called once per
// due column; returning null ends the stream. After a stall (a hidden tab, a long frame) the
// clock restarts instead of replaying the gap, so at most `maxBurst` columns arrive at once.
export function clockedProducer(columnsPerSecond: number, makeColumn: (index: number) => Float32Array | null,
  maxBurst = 6): ColumnProducer {
  let startedAt: number | null = null;
  let emitted = 0;
  let index = 0;
  return {
    next(nowMs) {
      if (startedAt === null) { startedAt = nowMs; emitted = 0; }
      let due = Math.floor((nowMs - startedAt) / 1000 * columnsPerSecond) + 1 - emitted;
      if (due > maxBurst) {
        startedAt = nowMs; emitted = 0; due = 1;
      }
      const columns: Float32Array[] = [];
      for (; due > 0; due--) {
        const column = makeColumn(index);
        if (!column) break;
        columns.push(column);
        index++; emitted++;
      }
      return columns;
    },
  };
}

// The most recent `capacity` columns, oldest first, kept so the picture can be redrawn
// after a resize or a change of axis.
export class ColumnHistory {
  private readonly slots: Float32Array[] = [];
  private start = 0;

  constructor(readonly capacity: number) {}

  get length() { return this.slots.length; }

  push(column: Float32Array) {
    if (this.slots.length < this.capacity) { this.slots.push(column); return; }
    this.slots[this.start] = column;
    this.start = (this.start + 1) % this.capacity;
  }

  // Column `age` steps back from the newest (0 is the newest).
  recent(age: number): Float32Array | undefined {
    if (age < 0 || age >= this.slots.length) return undefined;
    return this.slots[(this.start + this.slots.length - 1 - age) % this.slots.length];
  }

  // The newest `count` columns, oldest first.
  *latest(count = this.slots.length): Generator<Float32Array> {
    for (let age = Math.min(count, this.slots.length) - 1; age >= 0; age--) yield this.recent(age)!;
  }

  clear() { this.slots.length = 0; this.start = 0; }
}
