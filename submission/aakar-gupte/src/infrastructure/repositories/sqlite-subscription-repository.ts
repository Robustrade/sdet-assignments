
import type {
  SubscriptionRepository,
  CreateSubscriptionRecords,
  ProcessWebhookRecords,
} from "../../ports/subscription-repository.js";

import { Invoice } from "../../domain/models/invoice.js";
import { Subscription } from "../../domain/models/subscription.js";
import type { SqliteDatabase } from "../database/database.js";

export class SqliteSubscriptionRepository implements SubscriptionRepository {
  constructor(private readonly database: SqliteDatabase) {}

  create(records: CreateSubscriptionRecords): void {
    if ((records.invoice === undefined) !== (records.paymentAttempt === undefined)) {
      throw new Error("Invoice and payment attempt must be persisted together");
    }

    const transaction = this.database.connection.transaction(() => {
      this.database.connection
        .prepare(
          `INSERT INTO subscriptions (id, customer_id, plan_id, payment_method_id, status)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(
          records.subscription.id,
          records.customerId,
          records.subscription.planId,
          records.paymentMethodId,
          records.subscription.status,
        );

      if (records.invoice !== undefined && records.paymentAttempt !== undefined) {
        this.database.connection
          .prepare(
            "INSERT INTO invoices (id, subscription_id, amount_minor_units, status) VALUES (?, ?, ?, ?)",
          )
          .run(
            records.invoice.id,
            records.invoice.subscriptionId,
            records.invoice.amountMinorUnits,
            records.invoice.status,
          );

        this.database.connection
          .prepare(
            "INSERT INTO payments (id, invoice_id, amount_minor_units, outcome) VALUES (?, ?, ?, ?)",
          )
          .run(
            records.paymentAttempt.id,
            records.paymentAttempt.invoiceId,
            records.paymentAttempt.amountMinorUnits,
            records.paymentAttempt.outcome,
          );
      }
    });

    transaction();
  }

  findById(id: string): Subscription | null {
    const row = this.database.connection
      .prepare(
        `SELECT id, plan_id, status
         FROM subscriptions
         WHERE id = ?`,
      )
      .get(id) as
      | {
          id: string;
          plan_id: string;
          status: "trialing" | "active" | "past_due" | "canceled";
        }
      | undefined;

    if (row === undefined) {
      return null;
    }

    return new Subscription(row.id, row.plan_id, row.status);
  }

  update(subscription: Subscription): void {
    const result = this.database.connection
      .prepare("UPDATE subscriptions SET status = ? WHERE id = ?")
      .run(subscription.status, subscription.id);

    if (result.changes === 0) {
      throw new Error(`Subscription ${subscription.id} does not exist`);
    }

    if (result.changes !== 1) {
      throw new Error(
        `Expected to update one row for subscription ${subscription.id}, but updated ${result.changes}`,
      );
    }
  }

  findInvoiceWithSubscription(
    invoiceId: string,
  ): { invoice: Invoice; subscription: Subscription } | null {
    const row = this.database.connection
      .prepare(
        `SELECT
           invoices.id AS invoice_id,
           invoices.subscription_id,
           invoices.amount_minor_units,
           invoices.status AS invoice_status,
           subscriptions.plan_id,
           subscriptions.status AS subscription_status
         FROM invoices
         JOIN subscriptions ON subscriptions.id = invoices.subscription_id
         WHERE invoices.id = ?`,
      )
      .get(invoiceId) as
      | {
          invoice_id: string;
          subscription_id: string;
          amount_minor_units: number;
          invoice_status: "pending" | "failed" | "paid";
          plan_id: string;
          subscription_status: "trialing" | "active" | "past_due" | "canceled";
        }
      | undefined;

    if (row === undefined) {
      return null;
    }

    return {
      invoice: new Invoice(
        row.invoice_id,
        row.subscription_id,
        row.amount_minor_units,
        row.invoice_status,
      ),
      subscription: new Subscription(
        row.subscription_id,
        row.plan_id,
        row.subscription_status,
      ),
    };
  }

  processWebhook(records: ProcessWebhookRecords): "inserted" | "duplicate" {
    const transaction = this.database.connection.transaction(() => {
      const eventInsert = this.database.connection
        .prepare(
          `INSERT INTO webhook_events (
             event_id,
             type,
             subscription_id,
             invoice_id,
             amount_minor_units,
             currency,
             processing_status
           )
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(event_id) DO NOTHING`,
        )
        .run(
          records.event.eventId,
          records.event.type,
          records.event.subscriptionId,
          records.event.invoiceId,
          records.event.amountMinorUnits,
          records.event.currency,
          records.event.processingStatus,
        );

      if (eventInsert.changes === 0) {
        const duplicateUpdate = this.database.connection
          .prepare(
            `UPDATE webhook_events
             SET duplicate_count = duplicate_count + 1
             WHERE event_id = ?`,
          )
          .run(records.event.eventId);

        if (duplicateUpdate.changes !== 1) {
          throw new Error(
            `Webhook event ${records.event.eventId} could not be updated`,
          );
        }

        return "duplicate" as const;
      }

      const subscriptionUpdate = this.database.connection
        .prepare("UPDATE subscriptions SET status = ? WHERE id = ?")
        .run(records.subscription.status, records.subscription.id);

      if (subscriptionUpdate.changes !== 1) {
        throw new Error(
          `Subscription ${records.subscription.id} could not be updated`,
        );
      }

      const invoiceUpdate = this.database.connection
        .prepare(
          "UPDATE invoices SET status = ? WHERE id = ? AND subscription_id = ?",
        )
        .run(
          records.invoice.status,
          records.invoice.id,
          records.invoice.subscriptionId,
        );

      if (invoiceUpdate.changes !== 1) {
        throw new Error(`Invoice ${records.invoice.id} could not be updated`);
      }

      if (records.paymentAttempt !== undefined) {
        this.database.connection
          .prepare(
            `INSERT INTO payments (id, invoice_id, amount_minor_units, outcome)
             VALUES (?, ?, ?, ?)`,
          )
          .run(
            records.paymentAttempt.id,
            records.paymentAttempt.invoiceId,
            records.paymentAttempt.amountMinorUnits,
            records.paymentAttempt.outcome,
          );
      }

      return "inserted" as const;
    });

    return transaction();
  }
}
