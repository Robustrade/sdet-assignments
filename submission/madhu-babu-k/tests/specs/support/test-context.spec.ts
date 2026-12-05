import { SEED } from '../../../src/db/seed';
import { createTestContext } from '../../support/context';
import { FakeClock } from '../../support/mocks/FakeClock';
import { MockPaymentProvider } from '../../support/mocks/MockPaymentProvider';

describe('createTestContext', () => {
  it('wires a seeded DB, inspector, mock provider, fake clock and API client', () => {
    const ctx = createTestContext();
    expect(ctx.provider).toBeInstanceOf(MockPaymentProvider);
    expect(ctx.clock).toBeInstanceOf(FakeClock);
    expect(ctx.provider.calls).toEqual([]);
    expect(ctx.clock.now().toISOString()).toBe('2026-01-01T00:00:00.000Z');
    expect(ctx.webhookSecret).toEqual(expect.any(String));
    expect(ctx.db.prepare('SELECT COUNT(*) AS n FROM customers').get()).toEqual({ n: 2 });
    expect(ctx.inspect.counts().subscriptions).toBe(0);
    expect(SEED.alice.customerId).toBeTruthy();
  });

  it('isolates every context: own DB, own provider, own clock', () => {
    const a = createTestContext();
    const b = createTestContext();
    expect(a.db).not.toBe(b.db);
    a.provider.willDecline();
    a.clock.advance({ days: 1 });
    expect(b.clock.now().toISOString()).toBe('2026-01-01T00:00:00.000Z');
    a.db.exec("DELETE FROM payment_methods WHERE customer_id = 'cus_bob'");
    expect(b.db.prepare('SELECT COUNT(*) AS n FROM payment_methods').get()).toEqual({ n: 2 });
  });

  it('accepts a custom start time', () => {
    expect(createTestContext({ now: '2026-06-01T00:00:00.000Z' }).clock.now().toISOString()).toBe('2026-06-01T00:00:00.000Z');
  });

  it('API client reaches the in-process app (no routes yet, so 404)', async () => {
    const res = await createTestContext().api.get('sub_missing');
    expect(res.status).toBe(404);
  });
});
