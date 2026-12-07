import { expect } from 'vitest';
import type { Repositories } from '../../../src/persistence/repositories';
import type { PlanCatalog } from '../../../src/domain/plans';
import { SubscriptionStateMachine, type LifecycleEvent } from '../../../src/domain/state-machine';
import type { SubscriptionApiClient, SubscriptionView } from '../api-client';
import type { FakePaymentProvider } from '../fake-payment-provider';

/**
 * Business invariants (INV-1 … INV-8 in docs/TEST_STRATEGY.md). Workflow and E2E specs call
 * `assertAll()` after EVERY step, so a violation is reported at the step that caused it.
 */
export class InvariantChecker {
  constructor(
    private readonly repos: Repositories,
    private readonly api: SubscriptionApiClient,
    private readonly provider: FakePaymentProvider,
    private readonly catalog: PlanCatalog,
  ) {}

  async assertAll(subscriptionId: string): Promise<void> {
    const apiView = await this.api.getOk(subscriptionId);
    this.inv5_apiMatchesDatabase(subscriptionId, apiView);
    this.inv1_activeRequiresSuccessfulPayment(subscriptionId);
    this.inv2_canceledIsTerminal(subscriptionId);
    this.inv3_noDuplicateSideEffects(subscriptionId);
    this.inv4_providerCallsMatchAttempts(subscriptionId);
    this.inv6_planRulesApplied(subscriptionId);
    this.inv7_auditChainIsContiguous(subscriptionId);
    this.inv8_noContradictoryRecords(subscriptionId);
  }

  private inv1_activeRequiresSuccessfulPayment(id: string): void {
    const sub = this.repos.subscriptions.getById(id);
    if (sub.status !== 'active') return;
    const invoices = this.repos.invoices.listBySubscription(id);
    const paid = invoices.filter((i) => i.status === 'paid' || i.status === 'refunded');
    expect(paid.length, 'INV-1: active subscription must have a paid invoice').toBeGreaterThan(0);
    for (const invoice of paid) {
      const succeeded = this.repos.attempts.listByInvoice(invoice.id).filter((a) => a.outcome === 'succeeded');
      expect(succeeded, `INV-1: paid invoice ${invoice.id} must have exactly one succeeded attempt`).toHaveLength(1);
    }
  }

  private inv2_canceledIsTerminal(id: string): void {
    const audit = this.repos.audit.listBySubscription(id).filter((e) => e.from_status !== e.to_status);
    const cancelIdx = audit.findIndex((e) => e.to_status === 'canceled');
    if (cancelIdx === -1) return;
    expect(cancelIdx, 'INV-2: no status change may follow cancellation').toBe(audit.length - 1);
    expect(this.repos.subscriptions.getById(id).status).toBe('canceled');
    expect(this.repos.subscriptions.getById(id).canceled_at, 'INV-2: canceled_at must be set').not.toBeNull();
  }

  private inv3_noDuplicateSideEffects(id: string): void {
    const invoices = this.repos.invoices.listBySubscription(id);
    expect(new Set(invoices.map((i) => i.period_start)).size, 'INV-3: one invoice per period').toBe(invoices.length);
    const notifications = this.repos.notifications.listBySubscription(id);
    expect(new Set(notifications.map((n) => n.dedupe_key)).size, 'INV-3: notifications fire once').toBe(notifications.length);
    const keys = this.repos.attempts.listBySubscription(id).map((a) => a.idempotency_key);
    expect(new Set(keys).size, 'INV-3: idempotency keys unique per attempt').toBe(keys.length);
    // Money: at most one captured charge per invoice, ever.
    const capturedPerInvoice = new Map<string, number>();
    for (const c of this.provider.capturedCharges.filter((c) => c.request.subscriptionId === id)) {
      capturedPerInvoice.set(c.request.invoiceId, (capturedPerInvoice.get(c.request.invoiceId) ?? 0) + 1);
    }
    for (const [invoiceId, n] of capturedPerInvoice) {
      expect(n, `INV-3: invoice ${invoiceId} charged more than once`).toBe(1);
    }
  }

  private inv4_providerCallsMatchAttempts(id: string): void {
    const sub = this.repos.subscriptions.getById(id);
    const attempts = this.repos.attempts.listBySubscription(id);
    const calls = this.provider.callsFor(id);
    const recordedCalls = attempts.reduce((n, a) => n + a.provider_calls, 0);
    expect(calls.length, 'INV-4: provider calls == recorded attempt calls').toBe(recordedCalls);
    for (const call of calls) {
      const attempt = attempts.find((a) => a.idempotency_key === call.idempotencyKey);
      expect(attempt, `INV-4: provider call ${call.idempotencyKey} has no attempt row`).toBeDefined();
      expect(call).toEqual({
        subscriptionId: id,
        invoiceId: attempt!.invoice_id,
        customerId: sub.customer_id,
        paymentMethodId: sub.payment_method_id,
        amount: attempt!.amount,
        currency: attempt!.currency,
        idempotencyKey: attempt!.idempotency_key,
      });
    }
  }

  private inv5_apiMatchesDatabase(id: string, view: SubscriptionView): void {
    const sub = this.repos.subscriptions.getById(id);
    const latest = this.repos.invoices.latestForSubscription(id);
    expect(view, 'INV-5: API view must equal persisted state').toEqual({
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
      latest_invoice: latest
        ? { id: latest.id, status: latest.status, amount: latest.amount, currency: latest.currency }
        : null,
    });
  }

  private inv6_planRulesApplied(id: string): void {
    const sub = this.repos.subscriptions.getById(id);
    const plan = this.catalog.get(sub.plan);
    expect(sub.trial_end, 'INV-6: trial end follows plan').toBe(plan.trialEndsAt(new Date(sub.created_at)).toISOString());
    for (const invoice of this.repos.invoices.listBySubscription(id)) {
      expect(invoice.amount, `INV-6: invoice ${invoice.id} amount == plan price`).toBe(plan.priceCents);
      expect(invoice.currency).toBe(plan.currency);
      expect(invoice.period_end).toBe(plan.periodEndFrom(new Date(invoice.period_start)).toISOString());
    }
  }

  private inv7_auditChainIsContiguous(id: string): void {
    const audit = this.repos.audit.listBySubscription(id);
    expect(audit[0], 'INV-7: first audit entry is creation').toMatchObject({ event: 'CREATED', from_status: null, to_status: 'trialing' });
    for (let i = 1; i < audit.length; i++) {
      const prev = audit[i - 1]!;
      const entry = audit[i]!;
      expect(entry.from_status, `INV-7: audit chain broken at seq ${entry.seq}`).toBe(prev.to_status);
      if (entry.from_status !== entry.to_status) {
        expect(
          SubscriptionStateMachine.next(entry.from_status!, entry.event as LifecycleEvent),
          `INV-7: audited transition ${entry.event} must be legal`,
        ).toBe(entry.to_status);
      }
      expect(entry.at >= prev.at, 'INV-7: audit timestamps are ordered').toBe(true);
    }
    expect(audit.at(-1)!.to_status, 'INV-7: last audit entry == current status').toBe(this.repos.subscriptions.getById(id).status);
  }

  private inv8_noContradictoryRecords(id: string): void {
    const sub = this.repos.subscriptions.getById(id);
    const invoices = this.repos.invoices.listBySubscription(id);
    const latest = invoices.at(-1);

    for (const invoice of invoices) {
      const attempts = this.repos.attempts.listByInvoice(invoice.id);
      const succeeded = attempts.filter((a) => a.outcome === 'succeeded').length;
      if (invoice.status === 'paid' || invoice.status === 'refunded') {
        expect(succeeded, `INV-8: ${invoice.status} invoice ${invoice.id} needs one succeeded attempt`).toBe(1);
      } else {
        expect(succeeded, `INV-8: ${invoice.status} invoice ${invoice.id} cannot have a succeeded attempt`).toBe(0);
      }
      if (invoice.status === 'failed') {
        expect(attempts.at(-1)?.outcome, `INV-8: failed invoice ${invoice.id} must end in a declined attempt`).toBe('declined');
      }
    }

    switch (sub.status) {
      case 'trialing':
        expect(invoices.some((i) => i.status === 'paid'), 'INV-8: trialing with a paid invoice').toBe(false);
        expect(invoices.some((i) => i.status === 'failed'), 'INV-8: trialing with a failed invoice').toBe(false);
        break;
      case 'active':
        expect(['paid', 'refunded', 'pending'], 'INV-8: active with a failed/void latest invoice').toContain(latest?.status);
        break;
      case 'past_due':
        expect(['failed', 'pending'], 'INV-8: past_due needs an unpaid latest invoice').toContain(latest?.status);
        expect(sub.next_retry_at, 'INV-8: past_due must have a retry scheduled').not.toBeNull();
        break;
      case 'canceled':
        expect(this.repos.invoices.listOpen(id), 'INV-8: canceled subscription has open invoices').toEqual([]);
        expect(sub.next_retry_at, 'INV-8: canceled subscription has a retry scheduled').toBeNull();
        break;
    }
  }
}
