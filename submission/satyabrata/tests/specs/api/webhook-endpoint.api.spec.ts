import { describe, expect, it } from 'vitest';
import { aWebhook, useTestContext } from '../../support';

/**
 * Transport-level handling of POST /webhooks/payment-provider: authentication and payload
 * validation, kept separate from webhook BUSINESS logic (see lifecycle/ and reliability/).
 * Every rejection must leave the database byte-for-byte unchanged.
 */
describe('Webhook endpoint — signature & payload handling', () => {
  const world = useTestContext();

  async function arrange() {
    const ctx = world();
    const { sub } = await ctx.journeys.awaitingPaymentConfirmation();
    const event = aWebhook().paymentSucceeded().forInvoice(sub.latest_invoice!, sub.id).withEventId('evt_sig').build();
    return { ctx, sub, event, before: ctx.db.snapshot() };
  }

  it('accepts a correctly signed, well-formed event (positive control)', async () => {
    const { ctx, sub, event } = await arrange();

    const res = await ctx.webhooks.deliver(event);

    expect(res).toEqual({ status: 200, body: { status: 'processed' } });
    ctx.db.expectStatus(sub.id, 'active');
    await ctx.invariants.assertAll(sub.id);
  });

  describe('authentication → 401, nothing persisted', () => {
    it('missing X-Provider-Signature header', async () => {
      const { ctx, event, before } = await arrange();
      expect(await ctx.webhooks.deliverUnsigned(event)).toEqual({ status: 401, body: { error: 'invalid_signature' } });
      ctx.db.expectUnchangedSince(before);
    });

    it('signed with the wrong secret', async () => {
      const { ctx, event, before } = await arrange();
      expect(await ctx.webhooks.deliverSignedWithWrongSecret(event)).toEqual({ status: 401, body: { error: 'invalid_signature' } });
      ctx.db.expectUnchangedSince(before);
    });

    it('body tampered after signing (amount changed)', async () => {
      const { ctx, event, before } = await arrange();
      const res = await ctx.webhooks.deliverTampered(event, (e) => ({ ...e, amount: 1 }));
      expect(res).toEqual({ status: 401, body: { error: 'invalid_signature' } });
      ctx.db.expectUnchangedSince(before);
    });

    it('garbage signature value', async () => {
      const { ctx, event, before } = await arrange();
      expect(await ctx.api.postWebhook(JSON.stringify(event), 'not-hex')).toEqual({ status: 401, body: { error: 'invalid_signature' } });
      ctx.db.expectUnchangedSince(before);
    });

    it('a forged event does not consume its event_id (a later genuine delivery still processes)', async () => {
      const { ctx, sub, event } = await arrange();
      await ctx.webhooks.deliverSignedWithWrongSecret(event);

      expect(await ctx.webhooks.deliver(event)).toEqual({ status: 200, body: { status: 'processed' } });
      ctx.db.expectStatus(sub.id, 'active');
    });
  });

  describe('payload validation → 400, nothing persisted', () => {
    it('invalid JSON', async () => {
      const { ctx, before } = await arrange();
      expect(await ctx.webhooks.deliverRaw('{"event_id": "evt_1",')).toEqual({ status: 400, body: { error: 'malformed_payload' } });
      ctx.db.expectUnchangedSince(before);
    });

    it.each(['event_id', 'type', 'subscription_id', 'invoice_id', 'amount', 'currency'] as const)('missing %s', async (field) => {
      const { ctx, event, before } = await arrange();
      const { [field]: _omitted, ...rest } = event;
      const res = await ctx.webhooks.deliverRaw(JSON.stringify(rest));
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ error: 'malformed_payload' });
      ctx.db.expectUnchangedSince(before);
    });

    it('unknown event type', async () => {
      const { ctx, event, before } = await arrange();
      const res = await ctx.webhooks.deliverRaw(JSON.stringify({ ...event, type: 'payment.exploded' }));
      expect(res.status).toBe(400);
      ctx.db.expectUnchangedSince(before);
    });

    it('non-integer amount', async () => {
      const { ctx, event, before } = await arrange();
      const res = await ctx.webhooks.deliverRaw(JSON.stringify({ ...event, amount: '4900' }));
      expect(res.status).toBe(400);
      ctx.db.expectUnchangedSince(before);
    });
  });

  describe('authentic but irrelevant events → 200 ignored (so the provider stops retrying), recorded, no effects', () => {
    it('unknown subscription', async () => {
      const ctx = world();
      const event = aWebhook().paymentSucceeded().withEventId('evt_ghost').withSubscriptionId('sub_ghost').build();

      expect(await ctx.webhooks.deliver(event)).toEqual({ status: 200, body: { status: 'ignored', reason: 'unknown_subscription' } });
      ctx.db.expectWebhookEvent('evt_ghost', { result: 'ignored', reason: 'unknown_subscription' });
    });

    it('amount does not match the invoice', async () => {
      const { ctx, sub, event } = await arrange();
      const res = await ctx.webhooks.deliver({ ...event, amount: 100 });

      expect(res).toEqual({ status: 200, body: { status: 'ignored', reason: 'amount_mismatch' } });
      ctx.db.expectStatus(sub.id, 'trialing');
      await ctx.invariants.assertAll(sub.id);
    });
  });
});
