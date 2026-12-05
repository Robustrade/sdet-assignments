import { createDb } from '../../../src/db/createDb';
import { SEED } from '../../../src/db/seed';
import { aCustomer } from '../../support/builders/CustomerBuilder';
import { aSubscriptionRequest } from '../../support/builders/CreateSubscriptionBuilder';
import { aWebhook } from '../../support/builders/WebhookEventBuilder';

describe('CreateSubscriptionBuilder', () => {
  it('defaults to a valid basic request for a seeded customer and their own payment method', () => {
    expect(aSubscriptionRequest().build()).toEqual({
      customerId: SEED.alice.customerId,
      planId: 'basic',
      paymentMethodId: SEED.alice.paymentMethodId,
    });
  });

  it('changes only what the scenario states', () => {
    expect(aSubscriptionRequest().forPlan('pro').build()).toMatchObject({ planId: 'pro', customerId: SEED.alice.customerId });
    expect(aSubscriptionRequest().forCustomer(SEED.bob).build()).toEqual({
      customerId: SEED.bob.customerId,
      planId: 'basic',
      paymentMethodId: SEED.bob.paymentMethodId,
    });
    expect(aSubscriptionRequest().withPaymentMethod(SEED.bob.paymentMethodId).build()).toMatchObject({
      customerId: SEED.alice.customerId,
      paymentMethodId: SEED.bob.paymentMethodId,
    });
  });

  it('can build malformed requests: missing or wrongly typed fields', () => {
    expect(aSubscriptionRequest().without('planId').build()).not.toHaveProperty('planId');
    expect(aSubscriptionRequest().with('customerId', 42).build()).toMatchObject({ customerId: 42 });
  });

  it('returns a fresh object on every build', () => {
    const builder = aSubscriptionRequest();
    expect(builder.build()).not.toBe(builder.build());
  });
});

describe('CustomerBuilder', () => {
  it('builds a customer with its own payment method and unique ids', () => {
    const a = aCustomer().build();
    const b = aCustomer().build();
    expect(a.customerId).not.toBe(b.customerId);
    expect(a.paymentMethodId).not.toBe(b.paymentMethodId);
  });

  it('inserts the customer and payment method into a database', () => {
    const db = createDb();
    const c = aCustomer().named('Carol').insert(db);
    expect(db.prepare('SELECT id, name FROM customers WHERE id = ?').get(c.customerId)).toEqual({ id: c.customerId, name: 'Carol' });
    expect(db.prepare('SELECT customer_id FROM payment_methods WHERE id = ?').get(c.paymentMethodId)).toEqual({
      customer_id: c.customerId,
    });
  });

  it('can build a customer with no payment method', () => {
    const db = createDb();
    const c = aCustomer().withoutPaymentMethod().insert(db);
    expect(c.paymentMethodId).toBeNull();
    expect(db.prepare('SELECT COUNT(*) AS n FROM payment_methods WHERE customer_id = ?').get(c.customerId)).toEqual({ n: 0 });
  });
});

describe('WebhookEventBuilder', () => {
  it('defaults to a complete payment.succeeded event', () => {
    expect(aWebhook().forInvoice('inv_1').build()).toEqual({
      id: expect.stringMatching(/^evt_/),
      type: 'payment.succeeded',
      created_at: '2026-01-01T00:00:00.000Z',
      data: { invoice_id: 'inv_1', charge_id: expect.stringMatching(/^ch_/), amount: 999 },
    });
  });

  it('gives each builder a unique event id and charge id', () => {
    const a = aWebhook().build();
    const b = aWebhook().build();
    expect(a.id).not.toBe(b.id);
    expect(a.data.charge_id).not.toBe(b.data.charge_id);
  });

  it('repeats the same event id across builds of one builder (for duplicate delivery)', () => {
    const builder = aWebhook();
    expect(builder.build().id).toBe(builder.build().id);
  });

  it('builds failed events with a reason, and refunded events', () => {
    expect(aWebhook().failed().build()).toMatchObject({ type: 'payment.failed', data: { failure_reason: 'card_declined' } });
    expect(aWebhook().failed('expired_card').build().data.failure_reason).toBe('expired_card');
    const refunded = aWebhook().refunded().build();
    expect(refunded.type).toBe('payment.refunded');
    expect(refunded.data).not.toHaveProperty('failure_reason');
  });

  it('sets time explicitly or relative to another instant', () => {
    expect(aWebhook().at('2026-02-01T00:00:00.000Z').build().created_at).toBe('2026-02-01T00:00:00.000Z');
    expect(aWebhook().olderThan('2026-02-01T00:00:00.000Z').build().created_at).toBe('2026-01-31T23:59:00.000Z');
    expect(aWebhook().newerThan(new Date('2026-02-01T00:00:00.000Z')).build().created_at).toBe('2026-02-01T00:01:00.000Z');
  });

  it('overrides id, charge id and amount', () => {
    const e = aWebhook().withId('evt_fixed').withChargeId('ch_fixed').withAmount(2999).build();
    expect(e).toMatchObject({ id: 'evt_fixed', data: { charge_id: 'ch_fixed', amount: 2999 } });
  });
});
