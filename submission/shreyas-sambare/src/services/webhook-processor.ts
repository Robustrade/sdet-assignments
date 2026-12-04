import { db } from '../database/database';
import type { WebhookEvent } from '../models/webhook';
import {
  transitionSubscription,
  type SubscriptionStatus
} from '../states/subscription-state';

export class WebhookProcessor {
  process(event: WebhookEvent): boolean {
    const processTransaction = db.transaction(() => {
      // 1. Insert event. Duplicate event IDs are ignored.
      const inserted = db.prepare(`
        INSERT OR IGNORE INTO webhook_events (event_id, event_type)
        VALUES (?, ?)
      `).run(event.event_id, event.type);

      if (inserted.changes === 0) {
        return false;
      }

      // 2. Load subscription and invoice.
      const subscription = db.prepare(`
        SELECT id, status
        FROM subscriptions
        WHERE id = ?
      `).get(event.subscription_id) as
        | { id: string; status: SubscriptionStatus }
        | undefined;

        const invoice = db.prepare(`
            SELECT id, status, amount, currency
            FROM invoices
            WHERE id = ? AND subscription_id = ?
        `).get(event.invoice_id, event.subscription_id) as
        | {
            id: string;
            status: string;
            amount: number;
            currency: string;
            }
        | undefined;

      if (!subscription || !invoice) {
        throw new Error('Subscription or invoice not found');
      }

      if (
  event.amount !== invoice.amount ||
  event.currency !== invoice.currency
) {
  throw new Error('Webhook amount or currency mismatch');
}

      // 3. Never reactivate a canceled subscription.
      if (subscription.status === 'canceled') {
        return true;
      }
      // 4. Never overwrite a refunded invoice.
if (invoice.status === 'refunded') {
  return true;
}
      // 4. Ignore stale failure events after successful payment.
      if (
        event.type === 'payment.failed' &&
        invoice.status === 'paid'
      ) {
        return true;
      }

      // 5. Process successful payment.
      if (event.type === 'payment.succeeded') {
        db.prepare(`
          INSERT INTO payments (id, invoice_id, amount, status)
          VALUES (?, ?, ?, ?)
        `).run(
          `pay_${event.event_id}`,
          event.invoice_id,
          event.amount,
          'succeeded'
        );

        db.prepare(`
          UPDATE invoices
          SET status = 'paid'
          WHERE id = ?
        `).run(event.invoice_id);

        if (
          subscription.status === 'trialing' ||
          subscription.status === 'past_due'
        ) {
          const newStatus = transitionSubscription(
            subscription.status,
            'active'
          );

          db.prepare(`
            UPDATE subscriptions
            SET status = ?
            WHERE id = ?
          `).run(newStatus, event.subscription_id);

          this.recordAudit(
            event.subscription_id,
            subscription.status,
            newStatus
          );
        }
      }

      // 6. Process failed payment.
      if (event.type === 'payment.failed') {
        db.prepare(`
          INSERT INTO payments (id, invoice_id, amount, status)
          VALUES (?, ?, ?, ?)
        `).run(
          `pay_${event.event_id}`,
          event.invoice_id,
          event.amount,
          'failed'
        );

        db.prepare(`
          UPDATE invoices
          SET status = 'failed'
          WHERE id = ?
        `).run(event.invoice_id);

        if (
          subscription.status === 'trialing' ||
          subscription.status === 'active'
        ) {
          const newStatus = transitionSubscription(
            subscription.status,
            'past_due'
          );

          db.prepare(`
            UPDATE subscriptions
            SET status = ?
            WHERE id = ?
          `).run(newStatus, event.subscription_id);

          this.recordAudit(
            event.subscription_id,
            subscription.status,
            newStatus
          );
        }
      }
            // 7. Process refunded payment.
      if (event.type === 'payment.refunded') {
        const refundResult = db.prepare(`
          UPDATE payments
          SET status = 'refunded'
          WHERE invoice_id = ? AND status = 'succeeded'
        `).run(event.invoice_id);

        if (refundResult.changes === 0) {
          throw new Error('No successful payment found to refund');
        }

        db.prepare(`
          UPDATE invoices
          SET status = 'refunded'
          WHERE id = ?
        `).run(event.invoice_id);
      }
      return true;
    });

    return processTransaction();
  }

  private recordAudit(
    subscriptionId: string,
    previousStatus: string,
    newStatus: string
  ): void {
    db.prepare(`
      INSERT INTO audit_events (
        subscription_id,
        previous_status,
        new_status
      )
      VALUES (?, ?, ?)
    `).run(subscriptionId, previousStatus, newStatus);
  }
}