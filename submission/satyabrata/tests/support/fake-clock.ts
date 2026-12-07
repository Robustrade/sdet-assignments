import { addDays, type Clock } from '../../src/shared/time';

export const DEFAULT_START = new Date('2026-01-01T00:00:00.000Z');

/** Deterministic clock. Tests move time explicitly instead of sleeping. */
export class FakeClock implements Clock {
  private current: Date;

  constructor(start: Date = DEFAULT_START) {
    this.current = new Date(start);
  }

  now(): Date {
    return new Date(this.current);
  }

  advanceDays(days: number): void {
    this.current = addDays(this.current, days);
  }

  set(date: Date | string): void {
    this.current = new Date(date);
  }
}
