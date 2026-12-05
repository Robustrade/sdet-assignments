import type { Clock } from '../../../src/clock';
import { FakeClock } from '../../support/mocks/FakeClock';

describe('FakeClock', () => {
  it('starts at a fixed default instant and does not move on its own', () => {
    const clock: Clock = new FakeClock();
    expect(clock.now().toISOString()).toBe('2026-01-01T00:00:00.000Z');
    expect(clock.now().toISOString()).toBe('2026-01-01T00:00:00.000Z');
  });

  it('accepts a custom start', () => {
    expect(new FakeClock('2026-03-01T12:00:00.000Z').now().toISOString()).toBe('2026-03-01T12:00:00.000Z');
  });

  it('advances by days and milliseconds', () => {
    const clock = new FakeClock();
    clock.advance({ days: 14 });
    expect(clock.now().toISOString()).toBe('2026-01-15T00:00:00.000Z');
    clock.advance({ ms: 1 });
    expect(clock.now().toISOString()).toBe('2026-01-15T00:00:00.001Z');
  });

  it('can be set to an exact instant', () => {
    const clock = new FakeClock();
    clock.set('2026-02-01T00:00:00.000Z');
    expect(clock.now().toISOString()).toBe('2026-02-01T00:00:00.000Z');
  });

  it('returns a copy, so callers cannot move the clock by mutating the Date', () => {
    const clock = new FakeClock();
    clock.now().setFullYear(2000);
    expect(clock.now().toISOString()).toBe('2026-01-01T00:00:00.000Z');
  });

  it('rejects an invalid date', () => {
    expect(() => new FakeClock('not a date')).toThrow(/invalid/i);
  });
});
