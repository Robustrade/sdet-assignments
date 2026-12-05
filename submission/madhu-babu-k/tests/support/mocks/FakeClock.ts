import type { Clock } from '../../../src/clock';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Deterministic Clock for tests. Only moves when told to. */
export class FakeClock implements Clock {
  private current: number;

  constructor(start: string | Date = '2026-01-01T00:00:00.000Z') {
    this.current = FakeClock.toMs(start);
  }

  now(): Date {
    return new Date(this.current);
  }

  advance({ days = 0, ms = 0 }: { days?: number; ms?: number }): this {
    this.current += days * DAY_MS + ms;
    return this;
  }

  set(instant: string | Date): this {
    this.current = FakeClock.toMs(instant);
    return this;
  }

  private static toMs(instant: string | Date): number {
    const ms = new Date(instant).getTime();
    if (Number.isNaN(ms)) throw new Error(`FakeClock: invalid date "${String(instant)}"`);
    return ms;
  }
}
