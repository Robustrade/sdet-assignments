import { FakeClock } from '../../support/mocks/FakeClock';

describe('FakeClock', () => {
  it('stays fixed until advanced or set, and hands out copies', () => {
    const clock = new FakeClock();
    clock.now().setFullYear(2000);
    expect(clock.now().toISOString()).toBe('2026-01-01T00:00:00.000Z');

    clock.advance({ days: 14 }).advance({ ms: 1 });
    expect(clock.now().toISOString()).toBe('2026-01-15T00:00:00.001Z');

    clock.set('2026-02-01T00:00:00.000Z');
    expect(clock.now().toISOString()).toBe('2026-02-01T00:00:00.000Z');
  });
});
