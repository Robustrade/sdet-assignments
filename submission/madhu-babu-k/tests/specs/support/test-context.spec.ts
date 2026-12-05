import { createTestContext } from '../../support/context';

describe('createTestContext', () => {
  it('isolates every context: own DB, own provider, own clock', () => {
    const a = createTestContext();
    const b = createTestContext();

    a.provider.willDecline();
    a.clock.advance({ days: 1 });
    a.db.exec("DELETE FROM payment_methods WHERE customer_id = 'cus_bob'");

    expect(b.clock.now().toISOString()).toBe('2026-01-01T00:00:00.000Z');
    expect(b.db.prepare('SELECT COUNT(*) AS n FROM payment_methods').get()).toEqual({ n: 2 });
    expect(b.provider.calls).toEqual([]);
  });
});
