import { LifecycleEvent, nextStatus } from '../domain/subscriptionStateMachine';
import type { Db } from './schema';
import type { AuditSource, SubscriptionRow } from './rows';

export type NewSubscription = Omit<SubscriptionRow, 'status' | 'failed_attempts' | 'canceled_at' | 'updated_at'>;

/** Billing fields that may change without a status change (e.g. a renewal extends the period). */
export type BillingFields = Partial<
  Pick<
    SubscriptionRow,
    'current_period_start' | 'current_period_end' | 'next_charge_at' | 'failed_attempts' | 'canceled_at'
  >
>;

/**
 * Repository pattern: the only code that writes the subscriptions table.
 *
 * - insert() always creates `trialing` and writes the first audit row.
 * - applyTransition() is the ONLY statement in the code base that changes `status`.
 *   It asks the state machine for the target state, then updates the row and the
 *   audit log in one transaction, so state and history can never disagree.
 */
export class SubscriptionRepository {
  constructor(private readonly db: Db) {}

  insert(sub: NewSubscription, source: AuditSource): SubscriptionRow {
    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO subscriptions
             (id, customer_id, payment_method_id, plan, status, price_amount, currency, trial_ends_at,
              current_period_start, current_period_end, next_charge_at, created_at, updated_at)
           VALUES (@id, @customer_id, @payment_method_id, @plan, 'trialing', @price_amount, @currency, @trial_ends_at,
              @current_period_start, @current_period_end, @next_charge_at, @created_at, @created_at)`,
        )
        .run(sub);
      this.audit(sub.id, null, 'trialing', 'CREATED', source, null, sub.created_at);
    })();
    return this.get(sub.id);
  }

  find(id: string): SubscriptionRow | undefined {
    return this.db.prepare('SELECT * FROM subscriptions WHERE id = ?').get(id) as SubscriptionRow | undefined;
  }

  get(id: string): SubscriptionRow {
    const row = this.find(id);
    if (!row) throw new Error(`Subscription ${id} not found`);
    return row;
  }

  /** Throws InvalidTransitionError (and writes nothing) when the move is not in the table. */
  applyTransition(
    id: string,
    event: LifecycleEvent,
    at: Date,
    source: AuditSource,
    reference: string | null,
    fields: BillingFields = {},
  ): SubscriptionRow {
    this.db.transaction(() => {
      const current = this.get(id);
      const to = nextStatus(current.status, event);
      this.db
        .prepare('UPDATE subscriptions SET status = ?, updated_at = ? WHERE id = ? AND status = ?')
        .run(to, at.toISOString(), id, current.status);
      this.writeFields(id, fields, at);
      this.audit(id, current.status, to, event, source, reference, at.toISOString());
    })();
    return this.get(id);
  }

  /** Update billing bookkeeping only. Deliberately cannot touch `status`. */
  updateBilling(id: string, fields: BillingFields, at: Date): SubscriptionRow {
    this.writeFields(id, fields, at);
    return this.get(id);
  }

  /** Subscriptions whose next charge is due: ended trials, renewals and past_due retries. */
  findDue(at: Date): SubscriptionRow[] {
    return this.db
      .prepare(
        `SELECT * FROM subscriptions
         WHERE status IN ('trialing','active','past_due') AND next_charge_at IS NOT NULL AND next_charge_at <= ?
         ORDER BY next_charge_at, id`,
      )
      .all(at.toISOString()) as SubscriptionRow[];
  }

  private writeFields(id: string, fields: BillingFields, at: Date): void {
    const keys = Object.keys(fields) as Array<keyof BillingFields>;
    if (keys.length === 0) return;
    const assignments = keys.map((k) => `${k} = @${k}`).join(', ');
    this.db
      .prepare(`UPDATE subscriptions SET ${assignments}, updated_at = @updated_at WHERE id = @id`)
      .run({ ...fields, updated_at: at.toISOString(), id });
  }

  private audit(
    subscriptionId: string,
    from: string | null,
    to: string,
    event: string,
    source: AuditSource,
    reference: string | null,
    at: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO audit_log (subscription_id, from_status, to_status, event, source, reference, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(subscriptionId, from, to, event, source, reference, at);
  }
}
