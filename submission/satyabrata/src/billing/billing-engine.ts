/**
 * Charges subscriptions and applies payment outcomes.
 *
 * Every charge follows "record → call → settle":
 *   tx1   insert invoice (if new) + payment_attempt(outcome=pending)       ← durable before money moves
 *   call  provider.charge(...)                                             ← outside any transaction
 *   tx2   applyOutcome(): attempt/invoice status, lifecycle transition, audit, notification
 *
 * If tx2 fails, the attempt stays `pending` — nothing is lost and the provider's webhook
 * reconciles it later through the same applyOutcome() path. A timeout leaves the attempt as
 * `timeout`; the scheduler re-sends it with the SAME idempotency key, or a webhook settles it.
 */
import type { Db } from '../persistence/db';
import { inTransaction } from '../persistence/db';
import type { Repositories } from '../persistence/repositories';
import type { Cause, InvoiceRow, PaymentAttemptRow, SubscriptionRow } from '../persistence/rows';
import type { PlanCatalog } from '../domain/plans';
import type { LifecycleEvent } from '../domain/state-machine';
import type { PaymentProvider } from './payment-provider';
import type { FaultInjector } from '../shared/faults';
import type { IdGenerator } from '../shared/ids';
import { addDays, iso, type Clock } from '../shared/time';

export interface BillingConfig {
  /** Retries after the first failed charge before the subscription is canceled. */
  maxRetries: number;
  retryIntervalDays: number;
}

export const DEFAULT_BILLING_CONFIG: BillingConfig = { maxRetries: 3, retryIntervalDays: 3 };

export type ChargeOutcome =
  | { kind: 'succeeded'; chargeId: string }
  | { kind: 'declined'; reason: string }
  | { kind: 'timeout'; reason: string };

export type ApplyResult = { applied: true } | { applied: false; reason: string };

interface BillingDeps {
  db: Db;
  repos: Repositories;
  provider: PaymentProvider;
  clock: Clock;
  catalog: PlanCatalog;
  ids: IdGenerator;
  faults: FaultInjector;
  config: BillingConfig;
}

export class BillingEngine {
  constructor(private readonly deps: BillingDeps) {}

  /** First charge: at creation for no-trial plans, at trial end for trial plans. */
  async chargeFirstInvoice(subscriptionId: string, cause: Cause): Promise<void> {
    const sub = this.deps.repos.subscriptions.getById(subscriptionId);
    await this.chargeNewInvoice(sub, 'initial', sub.trial_end, cause);
  }

  /**
   * Scheduler tick (stands in for a cron job): trial ends, renewals, dunning retries and
   * re-sends of attempts whose outcome was unknown. Canceled subscriptions are never billed.
   */
  async runDue(): Promise<void> {
    const now = this.deps.clock.now();
    const cause: Cause = { type: 'scheduler', ref: `tick@${iso(now)}` };
    for (const sub of this.deps.repos.subscriptions.listAll()) {
      if (sub.status === 'canceled') continue;

      const latest = this.deps.repos.invoices.latestForSubscription(sub.id);
      const inFlight = latest ? this.deps.repos.attempts.findInFlight(latest.id) : undefined;

      if (latest?.status === 'pending' && inFlight?.outcome === 'timeout') {
        await this.send(sub, latest, inFlight, cause); // same attempt, same idempotency key
      } else if (sub.status === 'trialing' && !latest && new Date(sub.trial_end) <= now) {
        await this.chargeNewInvoice(sub, 'initial', sub.trial_end, cause);
      } else if (sub.status === 'active' && new Date(sub.current_period_end) <= now) {
        await this.chargeNewInvoice(sub, 'renewal', sub.current_period_end, cause);
      } else if (
        sub.status === 'past_due' &&
        latest?.status === 'failed' &&
        sub.next_retry_at !== null &&
        new Date(sub.next_retry_at) <= now
      ) {
        await this.retry(sub, latest, cause);
      }
    }
  }

  /**
   * Applies a definitive or unknown outcome to an attempt. Must run inside a transaction.
   * Shared by the synchronous charge path and the webhook path, so both obey identical rules.
   */
  applyOutcome(attemptId: string, outcome: ChargeOutcome, cause: Cause): ApplyResult {
    const { repos, clock } = this.deps;
    const at = iso(clock.now());
    const attempt = repos.attempts.getById(attemptId);
    if (attempt.outcome === 'succeeded' || attempt.outcome === 'declined') {
      return { applied: false, reason: 'attempt_already_settled' };
    }
    const invoice = repos.invoices.getById(attempt.invoice_id);
    const sub = repos.subscriptions.getById(attempt.subscription_id);
    const settledBy = cause.ref ? `${cause.type}:${cause.ref}` : cause.type;

    if (sub.status === 'canceled') {
      return { applied: false, reason: 'subscription_canceled' };
    }

    switch (outcome.kind) {
      case 'timeout':
        repos.attempts.settle(attempt.id, 'timeout', { reason: outcome.reason, settledBy }, at);
        return { applied: true };

      case 'succeeded':
        repos.attempts.settle(attempt.id, 'succeeded', { chargeId: outcome.chargeId, settledBy }, at);
        repos.invoices.setStatus(invoice.id, 'paid', at);
        this.onPaymentSucceeded(sub, invoice, cause, at);
        return { applied: true };

      case 'declined':
        repos.attempts.settle(attempt.id, 'declined', { reason: outcome.reason, settledBy }, at);
        this.onPaymentDeclined(sub, invoice, attempt, cause, at);
        return { applied: true };
    }
  }

  // ---------------------------------------------------------------------------------------

  private onPaymentSucceeded(sub: SubscriptionRow, invoice: InvoiceRow, cause: Cause, at: string): void {
    const { repos } = this.deps;
    const event: LifecycleEvent | null =
      sub.status === 'trialing' ? 'FIRST_CHARGE_SUCCEEDED' : sub.status === 'past_due' ? 'RETRY_SUCCEEDED' : null;
    if (event) {
      repos.subscriptions.transition(sub.id, event, cause, at);
      repos.notifications.add(sub.id, 'subscription_activated', `activated:${invoice.id}`, at);
    }
    // Paid invoice defines the current period (activation or renewal); dunning state is cleared.
    repos.subscriptions.updateSchedule(
      sub.id,
      {
        current_period_start: invoice.period_start,
        current_period_end: invoice.period_end,
        retry_count: 0,
        next_retry_at: null,
      },
      at,
    );
  }

  private onPaymentDeclined(
    sub: SubscriptionRow,
    invoice: InvoiceRow,
    attempt: PaymentAttemptRow,
    cause: Cause,
    at: string,
  ): void {
    const { repos, clock, config } = this.deps;
    const nextRetryAt = iso(addDays(clock.now(), config.retryIntervalDays));

    if (sub.status === 'trialing' || sub.status === 'active') {
      repos.invoices.setStatus(invoice.id, 'failed', at);
      repos.subscriptions.transition(
        sub.id,
        sub.status === 'trialing' ? 'FIRST_CHARGE_FAILED' : 'RENEWAL_CHARGE_FAILED',
        cause,
        at,
      );
      repos.subscriptions.updateSchedule(sub.id, { retry_count: 0, next_retry_at: nextRetryAt }, at);
      repos.notifications.add(sub.id, 'payment_failed', `payment_failed:${attempt.id}`, at);
      return;
    }

    // past_due: this was a dunning retry
    const retryCount = sub.retry_count + 1;
    if (retryCount >= config.maxRetries) {
      repos.invoices.setStatus(invoice.id, 'void', at);
      repos.subscriptions.transition(sub.id, 'RETRIES_EXHAUSTED', cause, at);
      repos.subscriptions.updateSchedule(sub.id, { retry_count: retryCount, next_retry_at: null, canceled_at: at }, at);
      repos.notifications.add(sub.id, 'subscription_canceled', `canceled:${sub.id}`, at);
    } else {
      repos.invoices.setStatus(invoice.id, 'failed', at);
      repos.subscriptions.updateSchedule(sub.id, { retry_count: retryCount, next_retry_at: nextRetryAt }, at);
      repos.notifications.add(sub.id, 'payment_failed', `payment_failed:${attempt.id}`, at);
    }
  }

  private async chargeNewInvoice(
    sub: SubscriptionRow,
    kind: InvoiceRow['kind'],
    periodStart: string,
    cause: Cause,
  ): Promise<void> {
    const { db, repos, catalog, ids, clock } = this.deps;
    const plan = catalog.get(sub.plan);
    const at = iso(clock.now());

    const prepared = inTransaction(db, () => {
      // UNIQUE(subscription_id, period_start) also enforces this; checking first keeps it a no-op.
      if (repos.invoices.findForPeriod(sub.id, periodStart)) return null;
      const invoice = repos.invoices.insert({
        id: ids.next('inv'),
        subscription_id: sub.id,
        kind,
        amount: plan.priceCents,
        currency: plan.currency,
        status: 'pending',
        period_start: periodStart,
        period_end: iso(plan.periodEndFrom(new Date(periodStart))),
        created_at: at,
      });
      const attempt = this.insertAttempt(invoice, 1, at);
      return { invoice, attempt };
    });
    if (!prepared) return;
    await this.send(sub, prepared.invoice, prepared.attempt, cause);
  }

  private async retry(sub: SubscriptionRow, invoice: InvoiceRow, cause: Cause): Promise<void> {
    const { db, repos, clock } = this.deps;
    const at = iso(clock.now());
    const attempt = inTransaction(db, () => {
      const attemptNo = repos.attempts.listByInvoice(invoice.id).length + 1;
      repos.invoices.setStatus(invoice.id, 'pending', at);
      return this.insertAttempt(invoice, attemptNo, at);
    });
    await this.send(sub, invoice, attempt, cause);
  }

  private insertAttempt(invoice: InvoiceRow, attemptNo: number, at: string): PaymentAttemptRow {
    return this.deps.repos.attempts.insert({
      id: this.deps.ids.next('pay'),
      invoice_id: invoice.id,
      subscription_id: invoice.subscription_id,
      attempt_no: attemptNo,
      idempotency_key: `${invoice.id}:attempt-${attemptNo}`,
      amount: invoice.amount,
      currency: invoice.currency,
      outcome: 'pending',
      created_at: at,
    });
  }

  /** Calls the provider for an already-recorded attempt, then settles the outcome in tx2. */
  private async send(sub: SubscriptionRow, invoice: InvoiceRow, attempt: PaymentAttemptRow, cause: Cause): Promise<void> {
    const { db, repos, provider, clock, faults } = this.deps;
    inTransaction(db, () => repos.attempts.recordProviderCall(attempt.id, iso(clock.now())));

    let outcome: ChargeOutcome;
    try {
      const result = await provider.charge({
        subscriptionId: sub.id,
        invoiceId: invoice.id,
        customerId: sub.customer_id,
        paymentMethodId: sub.payment_method_id,
        amount: invoice.amount,
        currency: invoice.currency,
        idempotencyKey: attempt.idempotency_key,
      });
      outcome =
        result.status === 'succeeded'
          ? { kind: 'succeeded', chargeId: result.chargeId }
          : { kind: 'declined', reason: result.declineCode };
    } catch (error) {
      outcome = { kind: 'timeout', reason: error instanceof Error ? error.message : String(error) };
    }

    try {
      inTransaction(db, () => {
        faults.check('billing.settle');
        this.applyOutcome(attempt.id, outcome, cause);
      });
    } catch {
      // Deliberate: the attempt row stays `pending` (durable record of an unknown outcome).
      // The provider's webhook for this invoice reconciles it via applyOutcome().
    }
  }
}
