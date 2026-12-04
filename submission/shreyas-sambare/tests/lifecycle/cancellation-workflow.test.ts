import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '../../src/database/database';
import { SubscriptionService } from '../../src/services/subscription-service';
import { MockPaymentProvider } from '../../src/providers/mock-payment-provider';

describe('Subscription Cancellation Workflow', () => {
  let provider: MockPaymentProvider;
  let service: SubscriptionService;

  beforeEach(() => {
    db.prepare('DELETE FROM audit_events').run();
    db.prepare('DELETE FROM payments').run();
    db.prepare('DELETE FROM invoices').run();
    db.prepare('DELETE FROM webhook_events').run();
    db.prepare('DELETE FROM subscriptions').run();

    provider = new MockPaymentProvider();
    service = new SubscriptionService(provider);
  });

  async function createExpiredTrial(): Promise<string> {
    const result = await service.createSubscription(
      'cus_cancel',
      'basic'
    );

    db.prepare(`
      UPDATE subscriptions
      SET trial_ends_at = ?
      WHERE id = ?
    `).run(
      new Date(Date.now() - 1000).toISOString(),
      result.subscriptionId
    );

    return result.subscriptionId;
  }

  it('should cancel a trialing subscription', async () => {
    const result = await service.createSubscription(
      'cus_trial',
      'basic'
    );

    const status = await service.cancelSubscription(
      result.subscriptionId
    );

    expect(status).toBe('canceled');

    const subscription = db.prepare(`
      SELECT status FROM subscriptions WHERE id = ?
    `).get(result.subscriptionId) as { status: string } | undefined;

    expect(subscription?.status).toBe('canceled');
    expect(provider.callCount).toBe(0);
  });

  it('should cancel an active subscription', async () => {
    const subscriptionId = await createExpiredTrial();

    await service.chargeSubscription(subscriptionId);

    const status = await service.cancelSubscription(subscriptionId);

    expect(status).toBe('canceled');

    const subscription = db.prepare(`
      SELECT status FROM subscriptions WHERE id = ?
    `).get(subscriptionId) as { status: string } | undefined;

    expect(subscription?.status).toBe('canceled');
    expect(provider.callCount).toBe(1);
  });

  it('should cancel a past_due subscription', async () => {
    const subscriptionId = await createExpiredTrial();

    provider.setOutcome('declined');

    await service.chargeSubscription(subscriptionId);

    const status = await service.cancelSubscription(subscriptionId);

    expect(status).toBe('canceled');

    const subscription = db.prepare(`
      SELECT status FROM subscriptions WHERE id = ?
    `).get(subscriptionId) as { status: string } | undefined;

    expect(subscription?.status).toBe('canceled');
    expect(provider.callCount).toBe(1);
  });

  it('should not create another audit event when already canceled', async () => {
    const result = await service.createSubscription(
      'cus_trial',
      'basic'
    );

    await service.cancelSubscription(result.subscriptionId);
    await service.cancelSubscription(result.subscriptionId);

    const events = db.prepare(`
      SELECT * FROM audit_events
      WHERE subscription_id = ?
    `).all(result.subscriptionId);

    expect(events).toHaveLength(1);
  });

  it('should prevent payment attempts after cancellation', async () => {
    const subscriptionId = await createExpiredTrial();

    await service.cancelSubscription(subscriptionId);

    await expect(
      service.chargeSubscription(subscriptionId)
    ).rejects.toThrow('Cannot charge canceled subscription');

    expect(provider.callCount).toBe(0);

    const payments = db.prepare(`
      SELECT * FROM payments
    `).all();

    expect(payments).toHaveLength(0);
  });
});