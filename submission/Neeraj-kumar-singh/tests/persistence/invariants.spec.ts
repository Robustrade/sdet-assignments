import { describe, expect, it } from 'vitest';
import { chargeDeclined } from '../../src/payments/fake-payment-provider.js';
import { SubscriptionRequestBuilder, WebhookPayloadBuilder } from '../support/builders.js';
import { bindFixture } from '../support/fixture.js';

const fixture = bindFixture();

describe('persistence invariants', () => {
  it('keeps the API body, subscription row, invoice, and audit aligned after activation', async () => {
    const fx = fixture();
    const created = fx.assertions.expectSubscription(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().withPlan('pro').build()),
      201,
    );
    const fetched = fx.assertions.expectSubscription(await fx.client.getSubscription(created.id), 200);

    expect(fetched).toEqual(created);
    fx.assertions.expectApiMatchesDatabase(fetched);
    fx.assertions.expectInvoices(created.id, ['succeeded']);
    fx.assertions.expectInvoiceAmount(created.id, fx.plans.get('pro')!.priceCents);
    fx.assertions.expectInvoiceRecords(created.id, [{
      providerRef: 'ch_default',
      amountCents: 4900,
      currency: 'USD',
      status: 'succeeded',
      refunded: false,
    }]);
    fx.assertions.expectAuditTrail(created.id, [
      { kind: 'created', fromStatus: null, toStatus: 'trialing', detail: 'plan:pro' },
      {
        kind: 'transition',
        fromStatus: 'trialing',
        toStatus: 'active',
        detail: 'trial_charge_succeeded:provider_succeeded',
      },
    ]);
    fx.assertions.expectNoContradictoryRecords();
  });

  it('does not store a successful invoice when the charge is declined', async () => {
    const fx = fixture();
    fx.provider.enqueue(chargeDeclined());
    const created = fx.assertions.expectSubscription(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().withPlan('pro').build()),
      201,
    );

    expect(created.status).toBe('past_due');
    fx.assertions.expectApiMatchesDatabase(created);
    fx.assertions.expectInvoices(created.id, ['failed']);
    fx.assertions.expectInvoiceRecords(created.id, [{
      providerRef: 'ch_declined',
      amountCents: 4900,
      currency: 'USD',
      status: 'failed',
      refunded: false,
    }]);
    fx.assertions.expectNoSucceededInvoice(created.id);
    fx.assertions.expectInvoiceAmount(created.id, 4900);
    fx.assertions.expectNoContradictoryRecords();
  });

  it('records a duplicate webhook without a second invoice', async () => {
    const fx = fixture();
    const created = fx.assertions.expectSubscription(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().build()),
      201,
    );
    const raw = new WebhookPayloadBuilder().withEventId('evt_db').forSubscription(created.id, 1900).withInvoiceId('inv_db').toRaw();
    await fx.client.postWebhook(raw);
    await fx.client.postWebhook(raw);

    fx.assertions.expectWebhook('evt_db', 2, 'applied');
    fx.assertions.expectInvoices(created.id, ['succeeded']);
    fx.assertions.expectStoredStatus(created.id, 'active');
    fx.assertions.expectNoContradictoryRecords();
  });
});
