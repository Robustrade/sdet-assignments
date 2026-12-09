import { BILLING_PERIOD_DAYS, findPlan, TrialPlan } from '../../../src/domain/plans';
import { toApi } from '../../../src/http/app';
import { DAY_MS } from '../../../src/shared/clock';
import type { ApiClient } from '../ApiClient';
import type { DbInspector } from '../DbInspector';
import type { MockPaymentProvider } from '../MockPaymentProvider';

export interface InvariantContext {
  inspector: DbInspector;
  provider: MockPaymentProvider;
  api: ApiClient;
}

/**
 * The business rules that must hold after ANY sequence of API calls, billing runs and
 * webhooks. Returns every violation (not just the first), so one failing test explains itself.
 * Each rule is numbered as in STRATEGY.md §8.
 */
export async function findInvariantViolations({ inspector, provider, api }: InvariantContext): Promise<string[]> {
  const violations: string[] = [];
  const fail = (rule: string, message: string) => violations.push(`[${rule}] ${message}`);

  const subscriptions = inspector.subscriptions();
  const invoices = inspector.invoices();
  const payments = inspector.payments();
  const audit = inspector.auditLog();
  const notifications = inspector.notifications();
  const webhookEvents = inspector.webhookEvents();

  for (const sub of subscriptions) {
    const subPayments = payments.filter((p) => p.subscription_id === sub.id);
    const subInvoices = invoices.filter((i) => i.subscription_id === sub.id);
    const subAudit = audit.filter((a) => a.subscription_id === sub.id);

    // 1. No active without a successful, persisted payment.
    if (sub.status === 'active' && !subPayments.some((p) => p.status === 'succeeded')) {
      fail('1 active-needs-payment', `${sub.id} is active but has no succeeded payment`);
    }

    // 2. Canceled is terminal and stops billing.
    if (subAudit.some((a) => a.from_status === 'canceled')) {
      fail('2 canceled-terminal', `${sub.id} left the canceled state`);
    }
    if (sub.status === 'canceled') {
      if (sub.next_charge_at !== null) fail('2 canceled-terminal', `${sub.id} is canceled but still has a next charge`);
      if (sub.canceled_at === null) fail('2 canceled-terminal', `${sub.id} is canceled without canceled_at`);
      if (subInvoices.some((i) => sub.canceled_at !== null && i.created_at > sub.canceled_at)) {
        fail('2 canceled-terminal', `${sub.id} got an invoice after it was canceled`);
      }
      if (subInvoices.some((i) => i.status === 'open')) fail('2 canceled-terminal', `${sub.id} is canceled with an open invoice`);
    }

    // 6. Plan rules are the same at creation and in every invoice.
    const plan = findPlan(sub.plan);
    if (!plan) {
      fail('6 plan-rules', `${sub.id} has unknown plan ${sub.plan}`);
    } else {
      if (sub.price_amount !== plan.price.amount || sub.currency !== plan.price.currency) {
        fail('6 plan-rules', `${sub.id} price ${sub.price_amount} ${sub.currency} differs from plan ${sub.plan}`);
      }
      const expectedTrialEnd = plan instanceof TrialPlan ? plan.firstChargeAt(new Date(sub.created_at)).toISOString() : null;
      if (sub.trial_ends_at !== expectedTrialEnd) {
        fail('6 plan-rules', `${sub.id} trial_ends_at ${sub.trial_ends_at}, expected ${expectedTrialEnd}`);
      }
      for (const inv of subInvoices) {
        if (inv.amount !== plan.price.amount) fail('6 plan-rules', `${inv.id} amount ${inv.amount} differs from plan price`);
        const days = (Date.parse(inv.period_end) - Date.parse(inv.period_start)) / DAY_MS;
        if (days !== BILLING_PERIOD_DAYS) fail('6 plan-rules', `${inv.id} covers ${days} days`);
      }
    }

    // 7. No contradictory records between subscription, invoices and payments.
    if (sub.status === 'active') {
      const paidCurrent = subInvoices.find((i) => i.status === 'paid' && i.period_start === sub.current_period_start);
      if (!paidCurrent) fail('7 consistency', `${sub.id} is active but its current period has no paid invoice`);
    }

    // 8. The audit log explains the current state.
    const first = subAudit[0];
    if (!first || first.event !== 'CREATED' || first.from_status !== null) {
      fail('8 audit', `${sub.id} audit log does not start with CREATED`);
    }
    subAudit.forEach((row, i) => {
      const previous = subAudit[i - 1];
      if (previous && row.from_status !== previous.to_status) {
        fail('8 audit', `${sub.id} audit row ${row.id} starts from ${row.from_status}, previous ended at ${previous.to_status}`);
      }
      if (previous && row.created_at < previous.created_at) fail('8 audit', `${sub.id} audit rows out of time order`);
    });
    if (subAudit.at(-1)?.to_status !== sub.status) {
      fail('8 audit', `${sub.id} status ${sub.status} but last audit row says ${subAudit.at(-1)?.to_status}`);
    }

    // 5. What the API shows is exactly what is stored.
    const res = await api.getSubscription(sub.id);
    if (res.status !== 200 || JSON.stringify(res.body) !== JSON.stringify(toApi(sub))) {
      fail('5 api-matches-db', `${sub.id} API returned ${JSON.stringify(res.body)}`);
    }
  }

  // 7. Invoice <-> payment consistency.
  for (const inv of invoices) {
    const invPayments = payments.filter((p) => p.invoice_id === inv.id);
    const succeeded = invPayments.filter((p) => p.status === 'succeeded');
    if (inv.status === 'paid' && succeeded.length !== 1) {
      fail('7 consistency', `${inv.id} is paid with ${succeeded.length} succeeded payments`);
    }
    if (inv.status !== 'paid' && succeeded.length > 0) fail('7 consistency', `${inv.id} is ${inv.status} but has a succeeded payment`);
    if (inv.status === 'paid' && !inv.paid_at) fail('7 consistency', `${inv.id} is paid without paid_at`);
    for (const p of invPayments) {
      if (p.amount !== inv.amount || p.currency !== inv.currency) fail('7 consistency', `${p.id} amount differs from ${inv.id}`);
    }
    if (invPayments.filter((p) => p.status === 'pending').length > 1) fail('7 consistency', `${inv.id} has several pending payments`);
  }

  // 3. Duplicates never produce duplicate side effects.
  const processed = webhookEvents.filter((e) => e.result !== 'duplicate');
  if (new Set(processed.map((e) => e.event_id)).size !== processed.length) {
    fail('3 no-duplicates', 'an event_id was processed more than once');
  }
  if (webhookEvents.some((e) => e.result === 'processing')) fail('3 no-duplicates', 'a webhook event was left half-processed');
  const notificationKeys = notifications.map((n) => `${n.kind}:${n.reference}`);
  if (new Set(notificationKeys).size !== notificationKeys.length) {
    fail('3 no-duplicates', `duplicate notifications: ${notificationKeys.join(', ')}`);
  }

  // 4. Provider: one key per billing attempt, never money taken twice for one invoice.
  const paymentsById = new Map(payments.map((p) => [p.id, p]));
  for (const call of provider.calls) {
    const payment = paymentsById.get(call.idempotencyKey);
    if (!payment) {
      fail('4 provider', `provider called with unknown key ${call.idempotencyKey}`);
      continue;
    }
    const sub = subscriptions.find((s) => s.id === payment.subscription_id);
    if (
      call.amount !== payment.amount ||
      call.currency !== payment.currency ||
      call.reference !== payment.invoice_id ||
      call.customerId !== sub?.customer_id ||
      call.paymentMethodId !== sub?.payment_method_id
    ) {
      fail('4 provider', `call for ${call.idempotencyKey} does not match its payment/subscription`);
    }
  }
  const chargedInvoices = provider.charges.map((c) => c.reference);
  if (new Set(chargedInvoices).size !== chargedInvoices.length) {
    fail('4 provider', `an invoice was charged more than once: ${chargedInvoices.join(', ')}`);
  }

  return violations;
}

export async function assertInvariants(context: InvariantContext): Promise<void> {
  const violations = await findInvariantViolations(context);
  if (violations.length > 0) {
    throw new Error(`Invariant violations:\n  - ${violations.join('\n  - ')}`);
  }
}
