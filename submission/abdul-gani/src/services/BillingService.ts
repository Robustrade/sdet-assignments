import { findPlan } from '../domain/plans';
import { LifecycleEvent } from '../domain/subscriptionStateMachine';
import type { PaymentProvider } from '../payments/PaymentProvider';
import { BillingRepository } from '../persistence/BillingRepository';
import type { AuditSource, PaymentRow, SubscriptionRow } from '../persistence/rows';
import type { Db } from '../persistence/schema';
import { SubscriptionRepository } from '../persistence/SubscriptionRepository';
import { addDays, Clock } from '../shared/clock';
import { newId } from '../shared/ids';

/** One initial attempt + 3 retries. The 4th failure on the same invoice cancels the subscription. */
export const MAX_ATTEMPTS_PER_INVOICE = 4;
export const RETRY_INTERVAL_DAYS = 3;
/** After a timeout we re-send the SAME attempt (same idempotency key) a day later. */
export const TIMEOUT_RECHECK_DAYS = 1;

export type SettleResult = 'applied' | 'stale' | 'ignored';

/**
 * Runs billing attempts and settles their outcome.
 *
 * The same settle functions are used for the provider's direct answer and for
 * webhooks, so both paths obey identical rules. Every settle runs in one DB
 * transaction and only acts on a *pending* payment, which makes late or repeated
 * outcomes harmless ("stale").
 */
export class BillingService {
  private readonly subscriptions: SubscriptionRepository;
  private readonly billing: BillingRepository;

  constructor(
    private readonly db: Db,
    private readonly provider: PaymentProvider,
    private readonly clock: Clock,
  ) {
    this.subscriptions = new SubscriptionRepository(db);
    this.billing = new BillingRepository(db);
  }

  /** Scheduler tick: bills every subscription whose next charge is due. */
  async runDue(): Promise<number> {
    const due = this.subscriptions.findDue(this.clock.now());
    for (const sub of due) {
      await this.bill(sub.id);
    }
    return due.length;
  }

  /** One billing attempt for a subscription (first charge, renewal, retry, or re-send after timeout). */
  async bill(subscriptionId: string): Promise<SubscriptionRow> {
    const payment = this.db.transaction(() => this.preparePayment(subscriptionId))();
    const sub = this.subscriptions.get(subscriptionId);

    let result;
    try {
      result = await this.provider.charge({
        customerId: sub.customer_id,
        paymentMethodId: sub.payment_method_id,
        amount: payment.amount,
        currency: payment.currency,
        idempotencyKey: payment.id,
        reference: payment.invoice_id,
      });
    } catch {
      // Timeout or transport error: the outcome is UNKNOWN. Keep the payment pending,
      // change nothing else, and re-check later with the same idempotency key.
      // A webhook may settle it before that.
      if (this.billing.getPayment(payment.id).status === 'pending') {
        this.subscriptions.updateBilling(
          subscriptionId,
          { next_charge_at: addDays(this.clock.now(), TIMEOUT_RECHECK_DAYS).toISOString() },
          this.clock.now(),
        );
      }
      return this.subscriptions.get(subscriptionId);
    }

    if (result.outcome === 'succeeded') {
      this.settleSuccess(payment.id, result.providerPaymentId, 'billing', payment.id);
    } else {
      this.settleFailure(payment.id, result.reason, 'billing', payment.id);
    }
    return this.subscriptions.get(subscriptionId);
  }

  /** Synchronous and transactional. Callers may already be inside a transaction (webhooks). */
  settleSuccess(paymentId: string, providerPaymentId: string | null, source: AuditSource, reference: string): SettleResult {
    return this.db.transaction((): SettleResult => {
      const payment = this.billing.getPayment(paymentId);
      const sub = this.subscriptions.get(payment.subscription_id);
      if (sub.status === 'canceled') return 'ignored';
      if (!this.billing.settlePayment(paymentId, { status: 'succeeded', providerPaymentId }, this.now())) return 'stale';

      const invoice = this.billing.getInvoice(payment.invoice_id);
      this.billing.markInvoice(invoice.id, 'paid', this.now());
      const fields = {
        current_period_start: invoice.period_start,
        current_period_end: invoice.period_end,
        next_charge_at: invoice.period_end,
        failed_attempts: 0,
      };
      const event: LifecycleEvent | null =
        sub.status === 'trialing' ? 'FIRST_CHARGE_SUCCEEDED' : sub.status === 'past_due' ? 'RETRY_SUCCEEDED' : null;
      if (event) {
        this.subscriptions.applyTransition(sub.id, event, this.now(), source, reference, fields);
      } else {
        this.subscriptions.updateBilling(sub.id, fields, this.now()); // active renewal: period moves on
      }
      this.billing.notify(sub.id, 'payment_receipt', paymentId, this.now());
      return 'applied';
    })();
  }

  settleFailure(paymentId: string, reason: string, source: AuditSource, reference: string): SettleResult {
    return this.db.transaction((): SettleResult => {
      const payment = this.billing.getPayment(paymentId);
      const sub = this.subscriptions.get(payment.subscription_id);
      if (sub.status === 'canceled') return 'ignored';
      if (!this.billing.settlePayment(paymentId, { status: 'failed', reason }, this.now())) return 'stale';

      const attempts = sub.failed_attempts + 1;
      const retryAt = addDays(this.now(), RETRY_INTERVAL_DAYS).toISOString();
      this.billing.notify(sub.id, 'payment_failed', paymentId, this.now());

      if (sub.status === 'trialing') {
        this.subscriptions.applyTransition(sub.id, 'FIRST_CHARGE_FAILED', this.now(), source, reference, {
          failed_attempts: attempts,
          next_charge_at: retryAt,
        });
      } else if (sub.status === 'active') {
        this.subscriptions.applyTransition(sub.id, 'RECURRING_CHARGE_FAILED', this.now(), source, reference, {
          failed_attempts: attempts,
          next_charge_at: retryAt,
        });
      } else if (attempts >= MAX_ATTEMPTS_PER_INVOICE) {
        this.billing.markInvoice(payment.invoice_id, 'void', this.now());
        this.subscriptions.applyTransition(sub.id, 'RETRIES_EXHAUSTED', this.now(), source, reference, {
          failed_attempts: attempts,
          next_charge_at: null,
          canceled_at: this.now().toISOString(),
        });
        this.billing.notify(sub.id, 'subscription_canceled', sub.id, this.now());
      } else {
        // past_due and retries left: no state change, schedule the next retry.
        this.subscriptions.updateBilling(sub.id, { failed_attempts: attempts, next_charge_at: retryAt }, this.now());
      }
      return 'applied';
    })();
  }

  /**
   * Find or create the invoice for the period being billed, then either re-use a
   * pending payment (re-send after timeout, same idempotency key) or create the next attempt.
   */
  private preparePayment(subscriptionId: string): PaymentRow {
    const sub = this.subscriptions.get(subscriptionId);
    const plan = findPlan(sub.plan);
    if (!plan) throw new Error(`Unknown plan ${sub.plan} on ${sub.id}`);

    const invoice =
      this.billing.findOpenInvoice(sub.id) ??
      (() => {
        const periodStart = sub.current_period_end ? new Date(sub.current_period_end) : this.now();
        return this.billing.insertInvoice({
          id: newId('inv'),
          subscription_id: sub.id,
          kind: sub.current_period_end ? 'renewal' : 'first',
          amount: plan.price.amount,
          currency: plan.price.currency,
          period_start: periodStart.toISOString(),
          period_end: plan.periodEnd(periodStart).toISOString(),
          created_at: this.now().toISOString(),
        });
      })();

    const pending = this.billing.findPendingPayment(invoice.id);
    if (pending) return pending;

    return this.billing.insertPayment({
      id: newId('pay'),
      invoice_id: invoice.id,
      subscription_id: sub.id,
      attempt_no: this.billing.paymentsForInvoice(invoice.id).length + 1,
      amount: invoice.amount,
      currency: invoice.currency,
      created_at: this.now().toISOString(),
    });
  }

  private now(): Date {
    return this.clock.now();
  }
}
