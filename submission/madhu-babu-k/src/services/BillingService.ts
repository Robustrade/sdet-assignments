import type { Database } from 'better-sqlite3';
import type { Clock } from '../clock';
import { getPlan } from '../domain/plans';
import { newId } from '../ids';
import { chargeOrTimeout, invoiceStatusFor } from '../payment/charge';
import type { PaymentProvider } from '../payment/PaymentProvider';
import { InvoiceRepository } from '../repositories/InvoiceRepository';
import { PaymentRepository } from '../repositories/PaymentRepository';
import { SubscriptionRepository, type Subscription } from '../repositories/SubscriptionRepository';

/** Trial-end billing (A4): one invoice and one provider call per due trial, no retries (A5). */
export class BillingService {
  private readonly subscriptions: SubscriptionRepository;
  private readonly invoices: InvoiceRepository;
  private readonly payments: PaymentRepository;

  constructor(
    private readonly db: Database,
    private readonly provider: PaymentProvider,
    private readonly clock: Clock,
  ) {
    this.subscriptions = new SubscriptionRepository(db);
    this.invoices = new InvoiceRepository(db);
    this.payments = new PaymentRepository(db);
  }

  async run(): Promise<{ attempted: number }> {
    let attempted = 0;
    for (const sub of this.subscriptions.findTrialsDue(this.clock.now().toISOString())) {
      if (await this.bill(sub)) attempted++;
    }
    return { attempted };
  }

  private async bill(sub: Subscription): Promise<boolean> {
    // Claim the subscription by writing its pending invoice before the async provider call.
    // An overlapping run sees the invoice and skips it. No await between check and insert.
    if (this.invoices.latestFor(sub.id)) return false;
    const plan = getPlan(sub.planId)!;
    const at = this.clock.now().toISOString();
    const invoiceId = newId('inv');
    this.invoices.insert({ id: invoiceId, subscriptionId: sub.id, amount: plan.amount, currency: plan.currency, status: 'pending', createdAt: at });

    const result = await chargeOrTimeout(this.provider, {
      amount: plan.amount,
      currency: plan.currency,
      customerId: sub.customerId,
      paymentMethodId: sub.paymentMethodId,
      idempotencyKey: invoiceId,
    });
    const paid = result !== 'timeout' && result.status === 'succeeded';

    this.db.transaction(() => {
      this.subscriptions.applyTransition(sub.id, paid ? 'active' : 'past_due', { trigger: 'trial_end_billing', at });
      this.invoices.setStatus(invoiceId, invoiceStatusFor(result));
      if (result === 'timeout') return; // A6: no payment row
      this.payments.insert({
        id: newId('pay'),
        invoiceId,
        providerChargeId: result.chargeId,
        amount: plan.amount,
        status: paid ? 'succeeded' : 'failed',
        failureReason: result.status === 'declined' ? result.reason : null,
        createdAt: at,
      });
    })();
    return true;
  }
}
