import type { Database } from 'better-sqlite3';
import type { PlanId } from '../domain/plans';
import { transition, type FromStatus, type SubscriptionStatus } from '../domain/subscriptionStateMachine';

export interface Subscription {
  id: string;
  customerId: string;
  planId: PlanId;
  paymentMethodId: string;
  status: SubscriptionStatus;
  trialEndsAt: string | null;
  canceledAt: string | null;
  lastEventAt: string | null;
  createdAt: string;
}

export type NewSubscription = Pick<Subscription, 'id' | 'customerId' | 'planId' | 'paymentMethodId' | 'trialEndsAt' | 'createdAt'>;

export interface TransitionMeta {
  trigger: string;
  at: string;
  eventId?: string | null;
}

const COLS = `id, customer_id AS customerId, plan_id AS planId, payment_method_id AS paymentMethodId, status,
  trial_ends_at AS trialEndsAt, canceled_at AS canceledAt, last_event_at AS lastEventAt, created_at AS createdAt`;

/** Status is never written directly: every change goes through the state machine and the audit log, atomically. */
export class SubscriptionRepository {
  constructor(private readonly db: Database) {}

  findById(id: string): Subscription | undefined {
    return this.db.prepare(`SELECT ${COLS} FROM subscriptions WHERE id = ?`).get(id) as Subscription | undefined;
  }

  /** (new) -> status. Throws IllegalTransitionError for a status the table does not allow at creation. */
  insert(sub: NewSubscription, status: SubscriptionStatus, meta: TransitionMeta): void {
    this.db.transaction(() => {
      const to = transition(null, status);
      this.db
        .prepare(
          `INSERT INTO subscriptions (id, customer_id, plan_id, payment_method_id, status, trial_ends_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(sub.id, sub.customerId, sub.planId, sub.paymentMethodId, to, sub.trialEndsAt, sub.createdAt);
      this.recordTransition(sub.id, null, to, meta);
    })();
  }

  /**
   * Moves an existing subscription to `to`, reading its current status inside the transaction.
   * Throws IllegalTransitionError for anything outside the table. Canceling also stamps canceled_at.
   */
  applyTransition(id: string, to: SubscriptionStatus, meta: TransitionMeta): void {
    this.db.transaction(() => {
      const current = this.findById(id)!;
      transition(current.status, to);
      const canceledAt = to === 'canceled' ? meta.at : current.canceledAt;
      this.db.prepare('UPDATE subscriptions SET status = ?, canceled_at = ? WHERE id = ?').run(to, canceledAt, id);
      this.recordTransition(id, current.status, to, meta);
    })();
  }

  /** Trialing subscriptions whose trial has ended (inclusive) and that have not been billed yet. */
  findTrialsDue(now: string): Subscription[] {
    return this.db
      .prepare(
        `SELECT ${COLS} FROM subscriptions s
         WHERE status = 'trialing' AND trial_ends_at <= ?
           AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.subscription_id = s.id)
         ORDER BY rowid`,
      )
      .all(now) as Subscription[];
  }

  setLastEventAt(id: string, at: string): void {
    this.db.prepare('UPDATE subscriptions SET last_event_at = ? WHERE id = ?').run(at, id);
  }

  private recordTransition(subscriptionId: string, from: FromStatus, to: SubscriptionStatus, meta: TransitionMeta): void {
    this.db
      .prepare(
        `INSERT INTO subscription_transitions (subscription_id, from_status, to_status, trigger, event_id, at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(subscriptionId, from, to, meta.trigger, meta.eventId ?? null, meta.at);
  }
}
