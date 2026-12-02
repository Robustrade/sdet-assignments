import type Database from "better-sqlite3";
import type { Invoice } from "../types/billing.types.js";

export class InvoiceRepository {
  constructor(private database: Database.Database) {}

  create(invoice: Invoice): void {
    this.database
      .prepare(`
        INSERT INTO invoices (
          id, subscription_id, amount, currency, status,
          provider_reference, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        invoice.id,
        invoice.subscriptionId,
        invoice.amount,
        invoice.currency,
        invoice.status,
        invoice.providerReference,
        invoice.createdAt,
        invoice.updatedAt
      );
  }

  findById(id: string): Invoice | undefined {
    return this.database
      .prepare(`
        SELECT id, subscription_id AS subscriptionId, amount, currency,
          status, provider_reference AS providerReference,
          created_at AS createdAt, updated_at AS updatedAt
        FROM invoices WHERE id = ?
      `)
      .get(id) as Invoice | undefined;
  }

  findBySubscription(subscriptionId: string): Invoice[] {
    return this.database
      .prepare(`
        SELECT id, subscription_id AS subscriptionId, amount, currency,
          status, provider_reference AS providerReference,
          created_at AS createdAt, updated_at AS updatedAt
        FROM invoices WHERE subscription_id = ? ORDER BY created_at
      `)
      .all(subscriptionId) as Invoice[];
  }

  updateStatus(
    id: string,
    status: Invoice["status"],
    updatedAt: string,
    providerReference: string | null
  ): void {
    this.database
      .prepare(`
        UPDATE invoices
        SET status = ?, updated_at = ?, provider_reference = ?
        WHERE id = ?
      `)
      .run(status, updatedAt, providerReference, id);
  }

  countBySubscription(subscriptionId: string): number {
    const result = this.database
      .prepare(
        "SELECT COUNT(*) AS count FROM invoices WHERE subscription_id = ?"
      )
      .get(subscriptionId) as { count: number };
    return result.count;
  }
}
