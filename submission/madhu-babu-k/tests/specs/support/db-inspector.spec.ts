import { createDb } from '../../../src/db/createDb';
import { SEED } from '../../../src/db/seed';
import { DbInspector } from '../../support/assertions/DbInspector';

const T = '2026-01-01T00:00:00.000Z';

function arrange() {
  const db = createDb();
  db.exec(`
    INSERT INTO subscriptions (id, customer_id, plan_id, payment_method_id, status, trial_ends_at, created_at)
      VALUES ('sub_1', '${SEED.alice.customerId}', 'pro', '${SEED.alice.paymentMethodId}', 'active', '${T}', '${T}');
    INSERT INTO invoices (id, subscription_id, amount, currency, status, created_at) VALUES ('inv_1', 'sub_1', 2999, 'USD', 'paid', '${T}');
    INSERT INTO payments (id, invoice_id, provider_charge_id, amount, status, created_at) VALUES ('pay_1', 'inv_1', 'ch_1', 2999, 'succeeded', '${T}');
    INSERT INTO webhook_events (event_id, type, payload, outcome, received_at) VALUES ('evt_1', 'payment.succeeded', '{}', 'applied', '${T}');
    INSERT INTO subscription_transitions (subscription_id, from_status, to_status, trigger, event_id, at)
      VALUES ('sub_1', NULL, 'trialing', 'create', NULL, '${T}'),
             ('sub_1', 'trialing', 'active', 'payment.succeeded', 'evt_1', '${T}');
  `);
  return new DbInspector(db);
}

describe('DbInspector', () => {
  it('reports zero rows on a fresh database (seed aside)', () => {
    expect(new DbInspector(createDb()).counts()).toEqual({
      subscriptions: 0,
      invoices: 0,
      payments: 0,
      webhookEvents: 0,
      transitions: 0,
    });
  });

  it('reads a subscription row in camelCase, or undefined when missing', () => {
    const inspect = arrange();
    expect(inspect.subscription('sub_1')).toEqual({
      id: 'sub_1',
      customerId: SEED.alice.customerId,
      planId: 'pro',
      paymentMethodId: SEED.alice.paymentMethodId,
      status: 'active',
      trialEndsAt: T,
      canceledAt: null,
      lastEventAt: null,
      createdAt: T,
    });
    expect(inspect.subscription('sub_missing')).toBeUndefined();
    expect(inspect.subscriptions()).toHaveLength(1);
  });

  it('reads invoices, payments, webhook events and transitions', () => {
    const inspect = arrange();
    expect(inspect.invoicesFor('sub_1')).toEqual([
      { id: 'inv_1', subscriptionId: 'sub_1', amount: 2999, currency: 'USD', status: 'paid', createdAt: T },
    ]);
    expect(inspect.paymentsForSubscription('sub_1')).toEqual([
      { id: 'pay_1', invoiceId: 'inv_1', providerChargeId: 'ch_1', amount: 2999, status: 'succeeded', failureReason: null, createdAt: T },
    ]);
    expect(inspect.webhookEvent('evt_1')).toMatchObject({ eventId: 'evt_1', outcome: 'applied' });
    expect(inspect.transitionsFor('sub_1').map((t) => [t.fromStatus, t.toStatus, t.eventId])).toEqual([
      [null, 'trialing', null],
      ['trialing', 'active', 'evt_1'],
    ]);
    expect(inspect.counts()).toEqual({ subscriptions: 1, invoices: 1, payments: 1, webhookEvents: 1, transitions: 2 });
  });

  it('is read-only: refuses any statement that writes', () => {
    const inspect = arrange();
    expect(() => inspect.query('DELETE FROM subscriptions')).toThrow(/read-only/);
    expect(inspect.query<{ n: number }>('SELECT COUNT(*) AS n FROM subscriptions')).toEqual([{ n: 1 }]);
  });
});
