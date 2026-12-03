import { addDays, type Clock } from '../../src/domain/clock';

export class ManualClock implements Clock {
  private current: Date;

  constructor(start = new Date('2026-01-01T09:00:00.000Z')) {
    this.current = new Date(start);
  }

  now(): Date {
    return new Date(this.current);
  }

  advanceDays(days: number): void {
    this.current = addDays(this.current, days);
  }

  advanceMinutes(minutes: number): void {
    this.current = new Date(this.current.getTime() + minutes * 60_000);
  }
}
