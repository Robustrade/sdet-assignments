import { addDays, Clock } from '../../src/shared/clock';

/** Deterministic time. Tests move it forward explicitly ("the trial ends", "3 days later"). */
export class FakeClock implements Clock {
  private current: Date;

  constructor(start: Date) {
    this.current = new Date(start.getTime());
  }

  now(): Date {
    return new Date(this.current.getTime());
  }

  advanceDays(days: number): Date {
    this.current = addDays(this.current, days);
    return this.now();
  }

  set(date: Date): void {
    this.current = new Date(date.getTime());
  }
}
