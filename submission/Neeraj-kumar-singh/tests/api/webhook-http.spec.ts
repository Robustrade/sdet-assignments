import { describe, it } from 'vitest';
import { signWebhookBody } from '../../src/payments/webhook-signature.js';
import { SubscriptionRequestBuilder, WebhookPayloadBuilder } from '../support/builders.js';
import { bindFixture } from '../support/fixture.js';

const fixture = bindFixture();

describe('webhook HTTP handling, before business rules', () => {
  it('rejects a missing signature and stores nothing', async () => {
    const fx = fixture();
    const created = fx.assertions.expectSubscription(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().build()),
      201,
    );
    const raw = new WebhookPayloadBuilder().forSubscription(created.id, 1900).toRaw();

    fx.assertions.expectError(await fx.client.postWebhook(raw, null), 401, 'invalid_signature');
    fx.assertions.expectWebhookCount(0);
    fx.assertions.expectStoredStatus(created.id, 'trialing');
    fx.assertions.expectInvoices(created.id, []);
    fx.assertions.expectProviderCalls(0);
  });

  it('rejects a forged signature', async () => {
    const fx = fixture();
    const created = fx.assertions.expectSubscription(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().build()),
      201,
    );
    const raw = new WebhookPayloadBuilder().forSubscription(created.id, 1900).toRaw();

    fx.assertions.expectError(await fx.client.postWebhook(raw, '0'.repeat(64)), 401, 'invalid_signature');
    fx.assertions.expectWebhookCount(0);
    fx.assertions.expectStoredStatus(created.id, 'trialing');
  });

  it('rejects a body changed after its signature was calculated', async () => {
    const fx = fixture();
    const created = fx.assertions.expectSubscription(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().build()),
      201,
    );
    const signedBody = new WebhookPayloadBuilder()
      .withEventId('evt_tampered')
      .forSubscription(created.id, 1900)
      .toRaw();
    const tamperedBody = signedBody.replace('"amount":1900', '"amount":1901');

    fx.assertions.expectError(
      await fx.client.postWebhook(tamperedBody, signWebhookBody('whsec_test_fixture', signedBody)),
      401,
      'invalid_signature',
    );
    fx.assertions.expectWebhookCount(0);
    fx.assertions.expectStoredStatus(created.id, 'trialing');
    fx.assertions.expectInvoices(created.id, []);
  });

  it('rejects malformed JSON after a valid signature', async () => {
    const fx = fixture();
    fx.assertions.expectError(await fx.client.postWebhook('{'), 400, 'malformed_payload');
    fx.assertions.expectWebhookCount(0);
    fx.assertions.expectSubscriptionCount(0);
  });

  it('rejects a payload that is missing required fields', async () => {
    const fx = fixture();
    fx.assertions.expectError(await fx.client.postWebhook(JSON.stringify({ event_id: 'evt_partial' })), 400, 'malformed_payload');
    fx.assertions.expectWebhookCount(0);
  });

  it('does not apply a signed success event when the amount does not match the plan', async () => {
    const fx = fixture();
    const created = fx.assertions.expectSubscription(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().build()),
      201,
    );
    const raw = new WebhookPayloadBuilder().forSubscription(created.id, 1900).withAmount(1).toRaw();

    fx.assertions.expectError(await fx.client.postWebhook(raw), 400, 'amount_mismatch');
    fx.assertions.expectWebhookCount(0);
    fx.assertions.expectStoredStatus(created.id, 'trialing');
    fx.assertions.expectNoSucceededInvoice(created.id);
  });

  it('returns 404 and stores nothing for an unknown subscription', async () => {
    const fx = fixture();
    const raw = new WebhookPayloadBuilder()
      .withEventId('evt_unknown_subscription')
      .forSubscription('sub_missing', 1900)
      .toRaw();

    fx.assertions.expectError(await fx.client.postWebhook(raw), 404, 'unknown_subscription');
    fx.assertions.expectWebhookCount(0);
    fx.assertions.expectSubscriptionCount(0);
    fx.assertions.expectAuditCount(0);
  });
});
