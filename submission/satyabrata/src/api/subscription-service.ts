import { z } from 'zod';
import type { Db } from '../persistence/db';
import { inTransaction } from '../persistence/db';
import type { Repositories } from '../persistence/repositories';
import type { InvoiceRow, SubscriptionRow } from '../persistence/rows';
import type { PlanCatalog } from '../domain/plans';
import { InvalidTransitionError } from '../domain/state-machine';
import type { BillingEngine } from '../billing/billing-engine';
import type { FaultInjector } from '../shared/faults';
import type { IdGenerator } from '../shared/ids';
import { iso, type Clock } from '../shared/time';

export const CreateSubscriptionSchema = z.object({
  customer_id: z.string().min(1),
  plan: z.string().min(1),
  payment_method_id: z.string().min(1),
});

export interface SubscriptionView {
  id: string;
  customer_id: string;
  plan: string;
  status: SubscriptionRow['status'];
  payment_method_id: string;
  trial_end: string;
  current_period_start: string;
  current_period_end: string;
  canceled_at: string | null;
  created_at: string;
  latest_invoice: { id: string; status: InvoiceRow['status']; amount: number; currency: string } | null;
}

export type ServiceResult<T> =
  | { ok: true; status: number; body: T }
  | { ok: false; status: number; body: { error: string; [k: string]: unknown } };

interface ServiceDeps {
  db: Db;
  repos: Repositories;
  billing: BillingEngine;
  catalog: PlanCatalog;
  clock: Clock;
  ids: IdGenerator;
  faults: FaultInjector;
}

export class SubscriptionService {
  constructor(private readonly deps: ServiceDeps) {}

  async create(input: unknown): Promise<ServiceResult<SubscriptionView>> {
    const { repos, catalog, clock, ids, db, faults, billing } = this.deps;
    const parsed = CreateSubscriptionSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, status: 400, body: { error: 'validation_error', details: parsed.error.issues } };
    }
    const req = parsed.data;

    const plan = catalog.find(req.plan);
    if (!plan) return { ok: false, status: 422, body: { error: 'unknown_plan' } };
    if (!repos.customers.findById(req.customer_id)) {
      return { ok: false, status: 404, body: { error: 'customer_not_found' } };
    }
    const pm = repos.customers.findPaymentMethod(req.payment_method_id);
    if (!pm || pm.customer_id !== req.customer_id || pm.status !== 'valid') {
      return { ok: false, status: 422, body: { error: 'invalid_payment_method' } };
    }

    const now = clock.now();
    const trialEnd = iso(plan.trialEndsAt(now));
    const id = inTransaction(db, () => {
      const sub = repos.subscriptions.insert(
        {
          id: ids.next('sub'),
          customer_id: req.customer_id,
          payment_method_id: req.payment_method_id,
          plan: plan.id,
          trial_end: trialEnd,
          current_period_start: iso(now),
          current_period_end: trialEnd,
          created_at: iso(now),
        },
        { type: 'api', ref: 'POST /subscriptions' },
      );
      faults.check('subscription.create');
      return sub.id;
    });

    if (plan.chargesImmediately()) {
      await billing.chargeFirstInvoice(id, { type: 'api', ref: 'POST /subscriptions' });
    }
    return { ok: true, status: 201, body: this.view(id) };
  }

  get(id: string): ServiceResult<SubscriptionView> {
    if (!this.deps.repos.subscriptions.findById(id)) {
      return { ok: false, status: 404, body: { error: 'subscription_not_found' } };
    }
    return { ok: true, status: 200, body: this.view(id) };
  }

  cancel(id: string): ServiceResult<SubscriptionView> {
    const { repos, db, clock } = this.deps;
    const sub = repos.subscriptions.findById(id);
    if (!sub) return { ok: false, status: 404, body: { error: 'subscription_not_found' } };

    try {
      inTransaction(db, () => {
        const at = iso(clock.now());
        repos.subscriptions.transition(id, 'CANCEL_REQUESTED', { type: 'api', ref: `POST /subscriptions/${id}/cancel` }, at);
        repos.subscriptions.updateSchedule(id, { canceled_at: at, next_retry_at: null }, at);
        // Stop future billing: nothing open may still be collected.
        for (const invoice of repos.invoices.listOpen(id)) repos.invoices.setStatus(invoice.id, 'void', at);
        repos.notifications.add(id, 'subscription_canceled', `canceled:${id}`, at);
      });
    } catch (error) {
      if (error instanceof InvalidTransitionError) {
        return {
          ok: false,
          status: 409,
          body: { error: 'invalid_transition', from: error.from, event: error.event },
        };
      }
      throw error;
    }
    return { ok: true, status: 200, body: this.view(id) };
  }

  private view(id: string): SubscriptionView {
    const sub = this.deps.repos.subscriptions.getById(id);
    const inv = this.deps.repos.invoices.latestForSubscription(id);
    return {
      id: sub.id,
      customer_id: sub.customer_id,
      plan: sub.plan,
      status: sub.status,
      payment_method_id: sub.payment_method_id,
      trial_end: sub.trial_end,
      current_period_start: sub.current_period_start,
      current_period_end: sub.current_period_end,
      canceled_at: sub.canceled_at,
      created_at: sub.created_at,
      latest_invoice: inv ? { id: inv.id, status: inv.status, amount: inv.amount, currency: inv.currency } : null,
    };
  }
}
