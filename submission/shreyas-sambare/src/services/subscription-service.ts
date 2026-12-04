import { randomUUID } from 'node:crypto';
import { db } from '../database/database';
import { getPlan } from '../models/plan';
import type { PaymentProvider } from '../providers/payment-provider';
import {
  transitionSubscription,
  type SubscriptionStatus
} from '../states/subscription-state';

const MAX_PAYMENT_ATTEMPTS = 3;

export class SubscriptionService {
  constructor(private readonly paymentProvider: PaymentProvider) {}

  async createSubscription(
    customerId: string,
    planId: string
  ): Promise<{ subscriptionId: string; status: SubscriptionStatus }> {
    if (!customerId.trim()) {
      throw new Error('Customer ID is required');
    }

    const plan = getPlan(planId);
    const subscriptionId = `sub_${randomUUID()}`;

    const trialEndsAt = new Date(
      Date.now() + plan.trialDays * 24 * 60 * 60 * 1000
    ).toISOString();

    db.transaction(() => {
      db.prepare(`
        INSERT INTO subscriptions (
          id, customer_id, plan_id, status, trial_ends_at
        )
        VALUES (?, ?, ?, ?, ?)
      `).run(subscriptionId, customerId, plan.id, 'trialing', trialEndsAt);

      db.prepare(`
        INSERT INTO invoices (
          id, subscription_id, amount, currency, status
        )
        VALUES (?, ?, ?, ?, ?)
      `).run(
        `inv_${randomUUID()}`,
        subscriptionId,
        plan.amount,
        plan.currency,
        'pending'
      );
    })();

    return { subscriptionId, status: 'trialing' };
  }

  async chargeSubscription(
    subscriptionId: string
  ): Promise<SubscriptionStatus> {
    const subscription = db.prepare(`
      SELECT * FROM subscriptions WHERE id = ?
    `).get(subscriptionId) as {
      id: string;
      customer_id: string;
      plan_id: string;
      status: SubscriptionStatus;
      trial_ends_at: string | null;
    } | undefined;

    if (!subscription) {
      throw new Error('Subscription not found');
    }

    if (subscription.status === 'canceled') {
      throw new Error('Cannot charge canceled subscription');
    }

    if (subscription.status === 'active') {
      throw new Error('Subscription is already active');
    }

    if (
      subscription.status === 'trialing' &&
      subscription.trial_ends_at &&
      new Date(subscription.trial_ends_at).getTime() > Date.now()
    ) {
      throw new Error('Subscription trial is still active');
    }

    const invoice = db.prepare(`
      SELECT * FROM invoices
      WHERE subscription_id = ?
        AND status IN ('pending', 'failed')
      ORDER BY rowid DESC
      LIMIT 1
    `).get(subscriptionId) as {
      id: string;
      amount: number;
      currency: string;
    } | undefined;

    if (!invoice) {
      throw new Error('No chargeable invoice found');
    }

    const pendingAttempt = db.prepare(`
      SELECT id FROM payments
      WHERE invoice_id = ? AND status = 'pending'
    `).get(invoice.id);

    if (pendingAttempt) {
      throw new Error('Payment attempt is pending reconciliation');
    }

    const attemptCount = db.prepare(`
      SELECT COUNT(*) AS count
      FROM payments WHERE invoice_id = ?
    `).get(invoice.id) as { count: number };

    if (attemptCount.count >= MAX_PAYMENT_ATTEMPTS) {
      throw new Error('Maximum payment attempts reached');
    }

    const attemptNumber = attemptCount.count + 1;
    const paymentId = `pay_${randomUUID()}`;
    const idempotencyKey = `${invoice.id}:attempt:${attemptNumber}`;

    // Reserve the attempt before calling the external provider.
    // This prevents another request from starting the same attempt.
    db.prepare(`
      INSERT INTO payments (
        id,
        invoice_id,
        amount,
        status,
        attempt_number,
        idempotency_key
      )
      VALUES (?, ?, ?, 'pending', ?, ?)
    `).run(
      paymentId,
      invoice.id,
      invoice.amount,
      attemptNumber,
      idempotencyKey
    );

    // Never hold a database transaction open during an external API call.
    // If this times out, the pending attempt is retained for reconciliation.
    const result = await this.paymentProvider.charge({
      customerId: subscription.customer_id,
      amount: invoice.amount,
      currency: invoice.currency,
      idempotencyKey
    });

   const newStatus: SubscriptionStatus =
  result.status === 'succeeded'
    ? 'active'
    : attemptNumber >= MAX_PAYMENT_ATTEMPTS
      ? 'canceled'
      : 'past_due';

    db.transaction(() => {
      db.prepare(`
        UPDATE payments
        SET status = ?, provider_transaction_id = ?
        WHERE id = ?
      `).run(
        result.status === 'succeeded' ? 'succeeded' : 'failed',
        result.status === 'succeeded' ? result.transactionId : null,
        paymentId
      );

      db.prepare(`
        UPDATE invoices SET status = ? WHERE id = ?
      `).run(
        result.status === 'succeeded' ? 'paid' : 'failed',
        invoice.id
      );

      if (subscription.status !== newStatus) {
        const validatedStatus = transitionSubscription(
          subscription.status,
          newStatus
        );

        db.prepare(`
          UPDATE subscriptions SET status = ? WHERE id = ?
        `).run(validatedStatus, subscriptionId);

        db.prepare(`
          INSERT INTO audit_events (
            subscription_id, previous_status, new_status
          )
          VALUES (?, ?, ?)
        `).run(subscriptionId, subscription.status, validatedStatus);
      }
      
    })();
    
    return newStatus;
    
  }
  
  async cancelSubscription(
  subscriptionId: string
): Promise<SubscriptionStatus> {
  const subscription = db.prepare(`
    SELECT id, status
    FROM subscriptions
    WHERE id = ?
  `).get(subscriptionId) as {
    id: string;
    status: SubscriptionStatus;
  } | undefined;

  if (!subscription) {
    throw new Error('Subscription not found');
  }

  if (subscription.status === 'canceled') {
    return 'canceled';
  }

  const newStatus = transitionSubscription(
    subscription.status,
    'canceled'
  );

  db.transaction(() => {
    db.prepare(`
      UPDATE subscriptions
      SET status = ?
      WHERE id = ?
    `).run(newStatus, subscriptionId);

    db.prepare(`
      INSERT INTO audit_events (
        subscription_id,
        previous_status,
        new_status
      )
      VALUES (?, ?, ?)
    `).run(
      subscriptionId,
      subscription.status,
      newStatus
    );
  })();

  return newStatus;
    }
    private async chargeRecurringInvoice(
  subscription: {
    id: string;
    customer_id: string;
    plan_id: string;
    status: SubscriptionStatus;
  },
  invoiceId: string,
  amount: number,
  currency: string
): Promise<SubscriptionStatus> {
  const attemptNumber = 1;
  const paymentId = `pay_${randomUUID()}`;
  const idempotencyKey = `${invoiceId}:attempt:${attemptNumber}`;

  // Reserve the payment attempt before calling the provider.
  db.prepare(`
    INSERT INTO payments (
      id,
      invoice_id,
      amount,
      status,
      attempt_number,
      idempotency_key
    )
    VALUES (?, ?, ?, 'pending', ?, ?)
  `).run(
    paymentId,
    invoiceId,
    amount,
    attemptNumber,
    idempotencyKey
  );

  // Call the external provider outside the database transaction.
  const result = await this.paymentProvider.charge({
    customerId: subscription.customer_id,
    amount,
    currency,
    idempotencyKey
  });

  const newStatus: SubscriptionStatus =
    result.status === 'succeeded' ? 'active' : 'past_due';

  db.transaction(() => {
    db.prepare(`
      UPDATE payments
      SET status = ?, provider_transaction_id = ?
      WHERE id = ?
    `).run(
      result.status === 'succeeded' ? 'succeeded' : 'failed',
      result.status === 'succeeded' ? result.transactionId : null,
      paymentId
    );

    db.prepare(`
      UPDATE invoices
      SET status = ?
      WHERE id = ?
    `).run(
      result.status === 'succeeded' ? 'paid' : 'failed',
      invoiceId
    );

    if (subscription.status !== newStatus) {
      const validatedStatus = transitionSubscription(
        subscription.status,
        newStatus
      );

      db.prepare(`
        UPDATE subscriptions
        SET status = ?
        WHERE id = ?
      `).run(validatedStatus, subscription.id);

      db.prepare(`
        INSERT INTO audit_events (
          subscription_id,
          previous_status,
          new_status
        )
        VALUES (?, ?, ?)
      `).run(
        subscription.id,
        subscription.status,
        validatedStatus
      );
    }
  })();

  return newStatus;
}
    async runRecurringBilling(
  subscriptionId: string
): Promise<SubscriptionStatus> {
  const subscription = db.prepare(`
    SELECT id, customer_id, plan_id, status
    FROM subscriptions
    WHERE id = ?
  `).get(subscriptionId) as {
    id: string;
    customer_id: string;
    plan_id: string;
    status: SubscriptionStatus;
  } | undefined;

  if (!subscription) {
    throw new Error('Subscription not found');
  }

  if (subscription.status === 'canceled') {
    throw new Error('Cannot charge canceled subscription');
  }

  if (subscription.status !== 'active') {
    throw new Error('Recurring billing requires an active subscription');
  }

  const plan = getPlan(subscription.plan_id);
  const invoiceId = `inv_${randomUUID()}`;

  db.prepare(`
    INSERT INTO invoices (
      id, subscription_id, amount, currency, status
    )
    VALUES (?, ?, ?, ?, 'pending')
  `).run(
    invoiceId,
    subscriptionId,
    plan.amount,
    plan.currency
  );

  // Reuse the existing payment-attempt workflow.
  // The new invoice is pending and the subscription is active,
  // so a dedicated recurring attempt is needed rather than retry logic.

  return this.chargeRecurringInvoice(
    subscription,
    invoiceId,
    plan.amount,
    plan.currency
  );
}
}