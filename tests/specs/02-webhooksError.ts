import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SubscriptionRequestBuilder, WebhookPayloadBuilder } from '../builders/testDataBuilders';
import { createTestContext, TestContext } from '../testHarness';

describe('Webhooks, Idempotency, Validation & Provider Failures', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = createTestContext();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  it('ignores duplicate event_id on replay without creating extra invoices', async () => {
    const createRes = await ctx.api.createSubscription(
      new SubscriptionRequestBuilder().withPlan('basic').build()
    );
    const subId = createRes.body.id;

    const wh = new WebhookPayloadBuilder()
      .withEventId('evt_dup_101')
      .forSubscription(subId)
      .forInvoice('inv_101')
      .ofType('payment.succeeded')
      .withAmount(1900)
      .build();
    const sig = ctx.webhooks.sign(JSON.stringify(wh));

    const first = await ctx.api.sendWebhook(wh, sig);
    const second = await ctx.api.sendWebhook(wh, sig);

    expect(first.status).toBe(200);
    expect(first.body.status).toBe('processed');
    expect(second.status).toBe(200);
    expect(second.body.status).toBe('duplicate_ignored');

    ctx.verify.assertInvoiceCount(subId, 1);
    ctx.verify.assertProviderCalledTimes(0);
  });

  it('ignores late payment.failed after payment.succeeded for the same paid invoice', async () => {
    const createRes = await ctx.api.createSubscription(
      new SubscriptionRequestBuilder().withPlan('basic').build()
    );
    const subId = createRes.body.id;
    const invoiceId = 'inv_out_of_order_1';

    const okWh = new WebhookPayloadBuilder()
      .withEventId('evt_ok_1')
      .forSubscription(subId)
      .forInvoice(invoiceId)
      .ofType('payment.succeeded')
      .build();
    await ctx.api.sendWebhook(okWh, ctx.webhooks.sign(JSON.stringify(okWh)));

    const lateFailWh = new WebhookPayloadBuilder()
      .withEventId('evt_fail_late_1')
      .forSubscription(subId)
      .forInvoice(invoiceId)
      .ofType('payment.failed')
      .build();
    const failRes = await ctx.api.sendWebhook(
      lateFailWh,
      ctx.webhooks.sign(JSON.stringify(lateFailWh))
    );

    expect(failRes.body.status).toBe('out_of_order_ignored');
    const sub = await ctx.api.getSubscription(subId);
    ctx.verify.assertSubscriptionStateMatchesDb(sub.body, 'active');
  });

  it('rejects invalid webhook signatures with 401 and bad requests with 400/409', async () => {
    const createRes = await ctx.api.createSubscription(
      new SubscriptionRequestBuilder().withPlan('basic').build()
    );
    const subId = createRes.body.id;

    const wh = new WebhookPayloadBuilder().forSubscription(subId).build();
    const badSigRes = await ctx.api.sendWebhook(wh, ctx.webhooks.invalidSignature());
    expect(badSigRes.status).toBe(401);

    const badPlanRes = await ctx.api.createSubscription(
      new SubscriptionRequestBuilder().withPlan('invalid_plan').build()
    );
    expect(badPlanRes.status).toBe(400);

    const cancel1 = await ctx.api.cancelSubscription(subId);
    expect(cancel1.status).toBe(200);
    const cancel2 = await ctx.api.cancelSubscription(subId);
    expect(cancel2.status).toBe(409);
  });

  it('moves pro subscription to past_due on provider decline or timeout', async () => {
    ctx.provider.willDecline();
    const declineRes = await ctx.api.createSubscription(
      new SubscriptionRequestBuilder().withPlan('pro').build()
    );
    expect(declineRes.status).toBe(201);
    ctx.verify.assertSubscriptionStateMatchesDb(declineRes.body, 'past_due');
    ctx.verify.assertProviderCalledTimes(1);

    ctx.provider.willTimeout();
    const timeoutRes = await ctx.api.createSubscription(
      new SubscriptionRequestBuilder().withPlan('pro').build()
    );
    expect(timeoutRes.status).toBe(201);
    ctx.verify.assertSubscriptionStateMatchesDb(timeoutRes.body, 'past_due');
    ctx.verify.assertProviderCalledTimes(2);
  });
});