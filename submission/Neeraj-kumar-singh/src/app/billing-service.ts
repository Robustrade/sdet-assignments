import { ApiError, MAX_PAYMENT_FAILURES } from '../domain/billing-policy.js';
import { IdGenerator } from '../domain/ids.js';
import { PlanCatalog, type Plan } from '../domain/plans.js';
import { SubscriptionStateMachine } from '../domain/subscription-state-machine.js';
import type {
  ChargeResult,
  Invoice,
  Notifier,
  PaymentProvider,
  Subscription,
  SubscriptionResponse,
  SubscriptionStatus,
  TransitionTrigger,
  WebhookEventType,
  WebhookOutcome,
  WebhookResponse,
} from '../domain/types.js';
import { WEBHOOK_EVENT_TYPES, toSubscriptionResponse } from '../domain/types.js';
import { webhookSignatureMatches } from '../payments/webhook-signature.js';
import {
  AuditLogRepository,
  CustomerRepository,
  InvoiceRepository,
  SubscriptionRepository,
  WebhookEventRepository,
} from '../persistence/repositories.js';

export interface ParsedWebhook {
  event_id: string;
  type: WebhookEventType;
  subscription_id: string;
  invoice_id: string;
  amount: number;
  currency: 'USD';
}

type DeclineSource = 'provider' | 'webhook';

export interface BillingServiceDependencies {
  customers: CustomerRepository;
  subscriptions: SubscriptionRepository;
  invoices: InvoiceRepository;
  webhooks: WebhookEventRepository;
  audit: AuditLogRepository;
  plans: PlanCatalog;
  payments: PaymentProvider;
  notifier: Notifier;
  ids?: IdGenerator;
  clock?: () => string;
  webhookSecret: string;
  stateMachine?: SubscriptionStateMachine;
}

export class BillingService {
  private readonly customers: CustomerRepository;
  private readonly subscriptions: SubscriptionRepository;
  private readonly invoices: InvoiceRepository;
  private readonly webhooks: WebhookEventRepository;
  private readonly audit: AuditLogRepository;
  private readonly plans: PlanCatalog;
  private readonly payments: PaymentProvider;
  private readonly notifier: Notifier;
  private readonly ids: IdGenerator;
  private readonly clock: () => string;
  private readonly webhookSecret: string;
  private readonly stateMachine: SubscriptionStateMachine;
  private readonly billLocks = new Map<string, Promise<void>>();

  constructor(dependencies: BillingServiceDependencies) {
    this.customers = dependencies.customers;
    this.subscriptions = dependencies.subscriptions;
    this.invoices = dependencies.invoices;
    this.webhooks = dependencies.webhooks;
    this.audit = dependencies.audit;
    this.plans = dependencies.plans;
    this.payments = dependencies.payments;
    this.notifier = dependencies.notifier;
    this.ids = dependencies.ids ?? new IdGenerator();
    this.clock = dependencies.clock ?? (() => new Date().toISOString());
    this.webhookSecret = dependencies.webhookSecret;
    this.stateMachine = dependencies.stateMachine ?? new SubscriptionStateMachine();
  }

  async createSubscription(input: unknown): Promise<SubscriptionResponse> {
    const customerId = requiredString(input, 'customer_id');
    const planId = requiredString(input, 'plan');
    const paymentMethodId = requiredString(input, 'payment_method_id');

    const customer = this.customers.findById(customerId);
    if (!customer) {
      throw new ApiError(400, 'unknown_customer', `Unknown customer: ${customerId}`);
    }
    if (!customer.paymentMethodIds.includes(paymentMethodId)) {
      throw new ApiError(400, 'invalid_payment_method', 'Payment method is not attached to the customer');
    }
    const plan = this.plans.get(planId);
    if (!plan) {
      throw new ApiError(400, 'unknown_plan', `Unknown plan: ${planId}`);
    }

    const now = this.clock();
    const subscription: Subscription = {
      id: this.ids.next('sub'),
      customerId,
      planId: plan.id,
      paymentMethodId,
      status: 'trialing',
      failureCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.subscriptions.insert(subscription);
    this.appendAudit(subscription.id, 'created', null, 'trialing', `plan:${plan.id}`);

    if (!plan.requiresImmediateCharge()) {
      return toSubscriptionResponse(subscription);
    }

    let result: ChargeResult;
    try {
      result = await this.charge(subscription, plan, `create_${subscription.id}`);
    } catch {
      this.subscriptions.delete(subscription.id);
      this.audit.deleteBySubscription(subscription.id);
      throw new ApiError(502, 'provider_error', 'Payment provider failed');
    }
    if (result.outcome === 'timeout') {
      this.subscriptions.delete(subscription.id);
      this.audit.deleteBySubscription(subscription.id);
      throw new ApiError(504, 'provider_timeout', 'Payment provider timed out');
    }
    return toSubscriptionResponse(this.applyProviderResult(subscription, plan, result));
  }

  getSubscription(id: string): SubscriptionResponse {
    return toSubscriptionResponse(this.requireSubscription(id));
  }

  cancelSubscription(id: string): SubscriptionResponse {
    const subscription = this.requireSubscription(id);
    if (!this.stateMachine.can(subscription.status, 'cancel')) {
      if (subscription.status === 'canceled') {
        throw new ApiError(409, 'already_canceled', 'Subscription is already canceled');
      }
      throw new ApiError(409, 'invalid_transition', `Cannot cancel a ${subscription.status} subscription`);
    }
    return toSubscriptionResponse(this.transition(subscription, 'cancel', 'api_cancel'));
  }

  async billSubscription(id: string): Promise<SubscriptionResponse> {
    const previous = this.billLocks.get(id) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.billLocks.set(id, current);
    await previous;
    try {
      return await this.billSubscriptionUnlocked(id);
    } finally {
      release();
      if (this.billLocks.get(id) === current) {
        this.billLocks.delete(id);
      }
    }
  }

  private async billSubscriptionUnlocked(id: string): Promise<SubscriptionResponse> {
    const subscription = this.requireSubscription(id);
    if (subscription.status === 'canceled') {
      throw new ApiError(409, 'invalid_transition', 'Cannot bill a canceled subscription');
    }
    const plan = this.requirePlan(subscription.planId);
    const attempt = this.invoices.listBySubscription(subscription.id).length + 1;
    let result: ChargeResult;
    try {
      result = await this.charge(subscription, plan, `bill_${subscription.id}_${attempt}`);
    } catch {
      throw new ApiError(502, 'provider_error', 'Payment provider failed');
    }
    if (result.outcome === 'timeout') {
      throw new ApiError(504, 'provider_timeout', 'Payment provider timed out');
    }
    return toSubscriptionResponse(this.applyProviderResult(subscription, plan, result));
  }

  handleWebhook(rawBody: string, signature: string | undefined): WebhookResponse {
    if (!webhookSignatureMatches(this.webhookSecret, rawBody, signature)) {
      throw new ApiError(401, 'invalid_signature', 'Webhook signature is missing or invalid');
    }

    const payload = parseWebhookBody(rawBody);
    const existing = this.webhooks.findByEventId(payload.event_id);
    if (existing) {
      if (existing.fingerprint !== webhookFingerprint(payload)) {
        this.appendAudit(
          existing.subscriptionId,
          'webhook_conflict',
          null,
          null,
          payload.event_id,
        );
        throw new ApiError(409, 'conflicting_event_id', 'Webhook event_id was reused with a different payload');
      }
      this.webhooks.markRedelivered(payload.event_id);
      this.appendAudit(
        existing.subscriptionId,
        'webhook_duplicate',
        null,
        null,
        payload.event_id,
      );
      const subscription = this.subscriptions.findById(existing.subscriptionId);
      return { outcome: 'duplicate', status: subscription?.status ?? null };
    }

    const subscription = this.subscriptions.findById(payload.subscription_id);
    if (!subscription) {
      throw new ApiError(404, 'unknown_subscription', `Unknown subscription: ${payload.subscription_id}`);
    }

    const plan = this.requirePlan(subscription.planId);
    if (payload.amount !== plan.priceCents || payload.currency !== plan.currency) {
      throw new ApiError(400, 'amount_mismatch', 'Webhook amount does not match the subscription plan');
    }

    const outcome = this.applyWebhook(subscription, payload);
    this.webhooks.insert({
      eventId: payload.event_id,
      type: payload.type,
      subscriptionId: subscription.id,
      invoiceId: payload.invoice_id,
      fingerprint: webhookFingerprint(payload),
      outcome,
      deliveryCount: 1,
      receivedAt: this.clock(),
    });
    const current = this.subscriptions.findById(subscription.id);
    return { outcome, status: current?.status ?? subscription.status };
  }

  private applyWebhook(subscription: Subscription, payload: ParsedWebhook): WebhookOutcome {
    if (payload.type === 'payment.refunded') {
      return this.applyRefund(subscription, payload);
    }
    if (subscription.status === 'canceled') {
      this.appendAudit(subscription.id, 'webhook_ignored', 'canceled', 'canceled', payload.event_id);
      return 'ignored';
    }

    const invoice = this.invoices.findById(payload.invoice_id);
    if (payload.type === 'payment.failed' && invoice?.status === 'succeeded') {
      this.appendAudit(subscription.id, 'webhook_stale', subscription.status, subscription.status, payload.event_id);
      return 'stale';
    }

    if (payload.type === 'payment.succeeded') {
      this.upsertInvoice(subscription, payload.invoice_id, 'succeeded', null, payload.amount);
      if (subscription.status === 'trialing' || subscription.status === 'past_due') {
        const moved = this.transition(subscription, 'payment_succeeded', payload.event_id);
        this.subscriptions.update({ ...moved, failureCount: 0, updatedAt: this.clock() });
      }
      return 'applied';
    }

    this.upsertInvoice(subscription, payload.invoice_id, 'failed', null, payload.amount);
    this.recordDecline(subscription, 'webhook');
    return 'applied';
  }

  private applyRefund(subscription: Subscription, payload: ParsedWebhook): WebhookOutcome {
    const invoice = this.invoices.findById(payload.invoice_id);
    if (!invoice || invoice.subscriptionId !== subscription.id) {
      this.appendAudit(subscription.id, 'webhook_ignored', subscription.status, subscription.status, payload.event_id);
      return 'ignored';
    }
    this.invoices.update({ ...invoice, refunded: true });
    this.appendAudit(subscription.id, 'refund', subscription.status, subscription.status, payload.invoice_id);
    return 'applied';
  }

  private applyProviderResult(subscription: Subscription, plan: Plan, result: ChargeResult): Subscription {
    if (result.outcome === 'timeout') {
      throw new ApiError(504, 'provider_timeout', 'Payment provider timed out');
    }
    if (result.outcome === 'succeeded') {
      this.insertProviderInvoice(subscription, plan, 'succeeded', result.providerRef);
      if (subscription.status === 'trialing') {
        const moved = this.transition(subscription, 'trial_charge_succeeded', 'provider_succeeded');
        const saved = { ...moved, failureCount: 0, updatedAt: this.clock() };
        this.subscriptions.update(saved);
        return saved;
      }
      if (subscription.status === 'past_due') {
        const moved = this.transition(subscription, 'retry_charge_succeeded', 'provider_succeeded');
        const saved = { ...moved, failureCount: 0, updatedAt: this.clock() };
        this.subscriptions.update(saved);
        return saved;
      }
      const saved = { ...subscription, updatedAt: this.clock() };
      this.subscriptions.update(saved);
      return saved;
    }

    this.insertProviderInvoice(subscription, plan, 'failed', result.providerRef);
    return this.recordDecline(subscription, 'provider');
  }

  private recordDecline(subscription: Subscription, source: DeclineSource): Subscription {
    const nextCount = subscription.failureCount + 1;
    let current = subscription;
    const trigger = declineTrigger(subscription.status, nextCount, source);
    if (trigger) {
      current = this.transition(subscription, trigger, `${source}_declined`);
    }
    const saved: Subscription = { ...current, failureCount: nextCount, updatedAt: this.clock() };
    this.subscriptions.update(saved);
    return saved;
  }

  private transition(subscription: Subscription, trigger: TransitionTrigger, reason: string): Subscription {
    const to = this.stateMachine.next(subscription.status, trigger);
    const updated: Subscription = { ...subscription, status: to, updatedAt: this.clock() };
    this.subscriptions.update(updated);
    this.appendAudit(subscription.id, 'transition', subscription.status, to, `${trigger}:${reason}`);
    this.notifier.notify({
      subscriptionId: subscription.id,
      fromStatus: subscription.status,
      toStatus: to,
      reason: trigger,
    });
    return updated;
  }

  private async charge(subscription: Subscription, plan: Plan, idempotencyKey: string): Promise<ChargeResult> {
    return this.payments.charge({
      customerId: subscription.customerId,
      paymentMethodId: subscription.paymentMethodId,
      amountCents: plan.priceCents,
      currency: plan.currency,
      subscriptionId: subscription.id,
      idempotencyKey,
    });
  }

  private insertProviderInvoice(
    subscription: Subscription,
    plan: Plan,
    status: Invoice['status'],
    providerRef: string,
  ): void {
    const invoice: Invoice = {
      id: this.ids.next('inv'),
      subscriptionId: subscription.id,
      amountCents: plan.priceCents,
      currency: plan.currency,
      status,
      refunded: false,
      providerRef,
      createdAt: this.clock(),
    };
    this.invoices.insert(invoice);
  }

  private upsertInvoice(
    subscription: Subscription,
    invoiceId: string,
    status: Invoice['status'],
    providerRef: string | null,
    amountCents: number,
  ): void {
    const existing = this.invoices.findById(invoiceId);
    if (existing) {
      this.invoices.update({ ...existing, status, providerRef: providerRef ?? existing.providerRef });
      return;
    }
    this.invoices.insert({
      id: invoiceId,
      subscriptionId: subscription.id,
      amountCents,
      currency: 'USD',
      status,
      refunded: false,
      providerRef,
      createdAt: this.clock(),
    });
  }

  private requireSubscription(id: string): Subscription {
    const subscription = this.subscriptions.findById(id);
    if (!subscription) {
      throw new ApiError(404, 'unknown_subscription', `Unknown subscription: ${id}`);
    }
    return subscription;
  }

  private requirePlan(planId: string): Plan {
    const plan = this.plans.get(planId);
    if (!plan) {
      throw new ApiError(500, 'unknown_plan', `Subscription references unknown plan: ${planId}`);
    }
    return plan;
  }

  private appendAudit(
    subscriptionId: string,
    kind: string,
    fromStatus: SubscriptionStatus | null,
    toStatus: SubscriptionStatus | null,
    detail: string,
  ): void {
    this.audit.append({
      id: this.ids.next('aud'),
      subscriptionId,
      kind,
      fromStatus,
      toStatus,
      detail,
      at: this.clock(),
    });
  }
}

function declineTrigger(
  status: SubscriptionStatus,
  nextCount: number,
  source: DeclineSource,
): TransitionTrigger | null {
  if (status === 'past_due' && nextCount >= MAX_PAYMENT_FAILURES) {
    return 'retries_exhausted';
  }
  if (status === 'trialing') {
    return source === 'provider' ? 'trial_charge_failed' : 'payment_failed';
  }
  if (status === 'active') {
    return source === 'provider' ? 'recurring_charge_failed' : 'payment_failed';
  }
  return null;
}

function requiredString(input: unknown, field: string): string {
  if (typeof input !== 'object' || input === null) {
    throw new ApiError(400, 'validation_error', 'Request body must be a JSON object');
  }
  const value = (input as Record<string, unknown>)[field];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ApiError(400, 'validation_error', `Missing or invalid field: ${field}`);
  }
  return value;
}

function parseWebhookBody(rawBody: string): ParsedWebhook {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody) as unknown;
  } catch {
    throw new ApiError(400, 'malformed_payload', 'Webhook body is not valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new ApiError(400, 'malformed_payload', 'Webhook body must be an object');
  }
  const body = parsed as Record<string, unknown>;
  const eventId = readWebhookString(body, 'event_id');
  const type = readWebhookString(body, 'type');
  const subscriptionId = readWebhookString(body, 'subscription_id');
  const invoiceId = readWebhookString(body, 'invoice_id');
  const currency = readWebhookString(body, 'currency');
  if (!WEBHOOK_EVENT_TYPES.includes(type as WebhookEventType)) {
    throw new ApiError(400, 'malformed_payload', `Unsupported webhook type: ${type}`);
  }
  if (currency !== 'USD') {
    throw new ApiError(400, 'malformed_payload', 'Webhook currency must be USD');
  }
  if (typeof body.amount !== 'number' || !Number.isInteger(body.amount) || body.amount < 0) {
    throw new ApiError(400, 'malformed_payload', 'Webhook amount must be a non-negative integer');
  }
  return {
    event_id: eventId,
    type: type as WebhookEventType,
    subscription_id: subscriptionId,
    invoice_id: invoiceId,
    amount: body.amount,
    currency: 'USD',
  };
}

function readWebhookString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ApiError(400, 'malformed_payload', `Missing or invalid field: ${field}`);
  }
  return value;
}

function webhookFingerprint(payload: ParsedWebhook): string {
  return JSON.stringify({
    event_id: payload.event_id,
    type: payload.type,
    subscription_id: payload.subscription_id,
    invoice_id: payload.invoice_id,
    amount: payload.amount,
    currency: payload.currency,
  });
}
