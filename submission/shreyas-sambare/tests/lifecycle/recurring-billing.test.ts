import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '../../src/database/database';
import { SubscriptionService } from '../../src/services/subscription-service';
import { MockPaymentProvider } from '../../src/providers/mock-payment-provider';

describe('Recurring Billing Workflow', () => {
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

  async function createActiveSubscription(): Promise<string> {
    const result = await service.createSubscription(
      'cus_recurring',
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

    await service.chargeSubscription(result.subscriptionId);

    return result.subscriptionId;
  }

  it('should successfully process recurring payment', async () => {
    const subscriptionId = await createActiveSubscription();

    const status = await service.runRecurringBilling(subscriptionId);

    expect(status).toBe('active');
    expect(provider.callCount).toBe(2);

    const invoices = db.prepare(`
      SELECT status FROM invoices WHERE subscription_id = ?
    `).all(subscriptionId) as { status: string }[];

    expect(invoices).toHaveLength(2);
    expect(invoices.every(invoice => invoice.status === 'paid')).toBe(true);
  });

  it('should move active subscription to past_due when recurring payment fails', async () => {
    const subscriptionId = await createActiveSubscription();

    provider.setOutcome('declined');

    const status = await service.runRecurringBilling(subscriptionId);

    expect(status).toBe('past_due');

    const subscription = db.prepare(`
      SELECT status FROM subscriptions WHERE id = ?
    `).get(subscriptionId) as { status: string } | undefined;

    expect(subscription?.status).toBe('past_due');
    expect(provider.callCount).toBe(2);
  });

  it('should create a separate invoice for each recurring billing cycle', async () => {
    const subscriptionId = await createActiveSubscription();

    await service.runRecurringBilling(subscriptionId);

    const invoices = db.prepare(`
      SELECT id, amount, currency, status
      FROM invoices
      WHERE subscription_id = ?
    `).all(subscriptionId) as {
      id: string;
      amount: number;
      currency: string;
      status: string;
    }[];

    expect(invoices).toHaveLength(2);
    expect(invoices[0]?.id).not.toBe(invoices[1]?.id);
    expect(invoices[1]?.amount).toBe(1000);
    expect(invoices[1]?.currency).toBe('INR');
  });

  it('should not process recurring billing for a canceled subscription', async () => {
    const subscriptionId = await createActiveSubscription();

    await service.cancelSubscription(subscriptionId);

    await expect(
      service.runRecurringBilling(subscriptionId)
    ).rejects.toThrow('Cannot charge canceled subscription');

    expect(provider.callCount).toBe(1);
  });

  it('should not process recurring billing for a trialing subscription', async () => {
    const result = await service.createSubscription(
      'cus_trial_recurring',
      'basic'
    );

    await expect(
      service.runRecurringBilling(result.subscriptionId)
    ).rejects.toThrow(
      'Recurring billing requires an active subscription'
    );

    expect(provider.callCount).toBe(0);
  });
  it('should recover from recurring payment failure when retry succeeds', async () => {
  const subscriptionId = await createActiveSubscription();

  provider.setOutcome('declined');

  const failedStatus = await service.runRecurringBilling(subscriptionId);

  expect(failedStatus).toBe('past_due');

  provider.setOutcome('success');

  const retryStatus = await service.chargeSubscription(subscriptionId);

  expect(retryStatus).toBe('active');

  const subscription = db.prepare(`
    SELECT status FROM subscriptions WHERE id = ?
  `).get(subscriptionId) as { status: string } | undefined;

  expect(subscription?.status).toBe('active');
  expect(provider.callCount).toBe(3);
});
});