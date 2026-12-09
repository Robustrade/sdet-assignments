import type { TableCounts } from '../DbInspector';
import type { TestEnvironment } from '../TestEnvironment';

/**
 * Proves a rejected request had NO side effects: no new rows anywhere and no
 * provider call. Takes a snapshot first, then compares after the action.
 */
export async function expectNoSideEffects<T>(env: TestEnvironment, action: () => Promise<T>): Promise<T> {
  const before: TableCounts = env.inspector.counts();
  const callsBefore = env.provider.charge.mock.calls.length;
  const result = await action();
  expect(env.inspector.counts()).toEqual(before);
  expect(env.provider.charge.mock.calls.length).toBe(callsBefore);
  return result;
}

/** ISO timestamp `days` after `iso`. */
export const plusDays = (iso: string | Date, days: number): string =>
  new Date(new Date(iso).getTime() + days * 24 * 60 * 60 * 1000).toISOString();
