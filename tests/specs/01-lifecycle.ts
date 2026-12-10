import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SubscriptionRequestBuilder, WebhookPayloadBuilder } from '../builders/testDataBuilders';
import { createTestContext, TestContext } from '../testHarness';

describe('Subscription Lifecycle & State Machine', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = createTestContext();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  it('starts basic plan in trialing without immediate charge, then activates on payment.succeeded', async () => {
    const createRes = await ctx.api.createSubscription(
      new SubscriptionRequestBuilder().forCustomer('cust_basic_1').withPlan('basic').build()
    );

    expect(createRes.status).toBe(201);
    ctx.verify.assertSubscriptionStateMatchesDb(createRes.body, 'trialing');
    ctx.verify.assertProviderCalledTimes(0);

    const wh = new WebhookPayloadBuilder()
      .forSubscription(createRes.body.id)
      .ofType('payment.succeeded')
      .withAmount(1900)
      .build();

    const whRes = await ctx.api.sendWebhook(wh, ctx.webhooks.sign(JSON.stringify(wh)));
    expect(whRes.status).toBe(200);

    const getRes = await ctx.api.getSubscription(createRes.body.id);
    ctx.verify.assertSubscriptionStateMatchesDb(getRes.body, 'active');
    ctx.verify.assertInvoiceCount(createRes.body.id, 1);
    ctx.verify.assertAuditTrailContains(createRes.body.id, ['null->trialing', 'trialing->active']);
  });

  it('charges pro plan immediately on creation and activates subscription', async () => {
    const createRes = await ctx.api.createSubscription(
      new SubscriptionRequestBuilder()
        .forCustomer('cust_pro_1')
        .withPlan('pro')
        .withPaymentMethod('pm_visa_9999')
        .build()
    );

    expect(createRes.status).toBe(201);
    ctx.verify.assertSubscriptionStateMatchesDb(createRes.body, 'active');
    ctx.verify.assertProviderCalledTimes(1);
    ctx.verify.assertLastProviderCharge({
      customerId: 'cust_pro_1',
      amount: 4900,
      paymentMethodId: 'pm_visa_9999',
    });
    ctx.verify.assertInvoiceCount(createRes.body.id, 1);
  });

  it('moves active -> past_due on payment.failed and back to active on retry payment.succeeded', async () => {
    const createRes = await ctx.api.createSubscription(
      new SubscriptionRequestBuilder().withPlan('pro').build()
    );
    const subId = createRes.body.id;

    const failWh = new WebhookPayloadBuilder()
      .forSubscription(subId)
      .ofType('payment.failed')
      .build();
    await ctx.api.sendWebhook(failWh, ctx.webhooks.sign(JSON.stringify(failWh)));

    let current = await ctx.api.getSubscription(subId);
    ctx.verify.assertSubscriptionStateMatchesDb(current.body, 'past_due');

    const retryWh = new WebhookPayloadBuilder()
      .forSubscription(subId)
      .ofType('payment.succeeded')
      .build();
    await ctx.api.sendWebhook(retryWh, ctx.webhooks.sign(JSON.stringify(retryWh)));

    current = await ctx.api.getSubscription(subId);
    ctx.verify.assertSubscriptionStateMatchesDb(current.body, 'active');
  });

  it('moves past_due -> canceled after retries are exhausted', async () => {
    const createRes = await ctx.api.createSubscription(
      new SubscriptionRequestBuilder().withPlan('pro').build()
    );
    const subId = createRes.body.id;

    for (let i = 0; i < 3; i++) {
      const failWh = new WebhookPayloadBuilder()
        .forSubscription(subId)
        .ofType('payment.failed')
        .build();
      await ctx.api.sendWebhook(failWh, ctx.webhooks.sign(JSON.stringify(failWh)));
    }

    const current = await ctx.api.getSubscription(subId);
    ctx.verify.assertSubscriptionStateMatchesDb(current.body, 'canceled');
  });

  it('supports canceling trialing and active subscriptions and rejects reactivation after cancel', async () => {
    const basicRes = await ctx.api.createSubscription(
      new SubscriptionRequestBuilder().withPlan('basic').build()
    );
    const cancelBasic = await ctx.api.cancelSubscription(basicRes.body.id);
    expect(cancelBasic.status).toBe(200);
    ctx.verify.assertSubscriptionStateMatchesDb(cancelBasic.body, 'canceled');

    const proRes = await ctx.api.createSubscription(
      new SubscriptionRequestBuilder().withPlan('pro').build()
    );
    const cancelPro = await ctx.api.cancelSubscription(proRes.body.id);
    expect(cancelPro.status).toBe(200);
    ctx.verify.assertSubscriptionStateMatchesDb(cancelPro.body, 'canceled');

    const strayWh = new WebhookPayloadBuilder()
      .forSubscription(proRes.body.id)
      .ofType('payment.succeeded')
      .build();
    const whRes = await ctx.api.sendWebhook(strayWh, ctx.webhooks.sign(JSON.stringify(strayWh)));
    expect(whRes.body.status).toBe('transition_rejected');

    const afterStray = await ctx.api.getSubscription(proRes.body.id);
    ctx.verify.assertSubscriptionStateMatchesDb(afterStray.body, 'canceled');
  });
});