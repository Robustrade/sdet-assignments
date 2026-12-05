import type { Database } from 'better-sqlite3';
import type { Clock } from '../clock';
import { getPlan } from '../domain/plans';
import { newId } from '../ids';
import type { PaymentProvider } from '../payment/PaymentProvider';
import { InvoiceRepository, type Invoice } from '../repositories/InvoiceRepository';
import { PaymentRepository } from '../repositories/PaymentRepository';
import { SubscriptionRepository, type Subscription } from '../repositories/SubscriptionRepository';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface CreateSubscriptionInput {
  customerId: string;
  planId: string;
  paymentMethodId: string;
}

/** API response shape, STRATEGY.md 5. */
export interface SubscriptionView {
  id: string;
  customerId: string;
  planId: string;
  status: Subscription['status'];
  trialEndsAt: string | null;
  canceledAt: string | null;
  latestInvoice: Pick<Invoice, 'id' | 'amount' | 'currency' | 'status'> | null;
}

export class SubscriptionService {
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

  async create(input: CreateSubscriptionInput): Promise<SubscriptionView> {
    const plan = getPlan(input.planId)!; // input validation: Step 6
    const now = this.clock.now();
    const at = now.toISOString();
    const base = {
      id: newId('sub'),
      customerId: input.customerId,
      planId: plan.id,
      paymentMethodId: input.paymentMethodId,
      createdAt: at,
    };

    if (plan.trialDays > 0) {
      const trialEndsAt = new Date(now.getTime() + plan.trialDays * DAY_MS).toISOString();
      this.subscriptions.insert({ ...base, trialEndsAt }, 'trialing', { trigger: 'create', at });
      return this.get(base.id)!;
    }

    // A4/A5: charge first (async), then write subscription + invoice + payment in one transaction,
    // so a failed request leaves no partial rows.
    const invoiceId = newId('inv');
    const result = await this.provider.charge({
      amount: plan.amount,
      currency: plan.currency,
      customerId: input.customerId,
      paymentMethodId: input.paymentMethodId,
      idempotencyKey: invoiceId,
    });
    if (result.status !== 'succeeded') throw new Error('Declined charge handling is not implemented yet (Step 7)');

    this.db.transaction(() => {
      this.subscriptions.insert({ ...base, trialEndsAt: null }, 'active', { trigger: 'create', at });
      this.invoices.insert({ id: invoiceId, subscriptionId: base.id, amount: plan.amount, currency: plan.currency, status: 'paid', createdAt: at });
      this.payments.insert({
        id: newId('pay'),
        invoiceId,
        providerChargeId: result.chargeId,
        amount: plan.amount,
        status: 'succeeded',
        failureReason: null,
        createdAt: at,
      });
    })();
    return this.get(base.id)!;
  }

  get(id: string): SubscriptionView | undefined {
    const sub = this.subscriptions.findById(id);
    if (!sub) return undefined;
    const inv = this.invoices.latestFor(id);
    return {
      id: sub.id,
      customerId: sub.customerId,
      planId: sub.planId,
      status: sub.status,
      trialEndsAt: sub.trialEndsAt,
      canceledAt: sub.canceledAt,
      latestInvoice: inv ? { id: inv.id, amount: inv.amount, currency: inv.currency, status: inv.status } : null,
    };
  }
}
