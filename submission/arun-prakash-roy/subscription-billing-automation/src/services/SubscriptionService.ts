import { randomUUID } from "node:crypto";
import { PLANS } from "../config/plans.js";
import { SubscriptionState } from "../domain/SubscriptionState.js";
import type { PaymentProvider } from "../providers/PaymentProvider.js";
import type Database from "better-sqlite3";
import { AuditRepository } from "../repositories/AuditRepository.js";
import { CustomerRepository } from "../repositories/CustomerRepository.js";
import { InvoiceRepository } from "../repositories/InvoiceRepository.js";
import { SubscriptionRepository } from "../repositories/SubscriptionRepository.js";
import { WebhookEventRepository } from "../repositories/WebhookEventRepository.js";
import type {
  PlanName,
  PaymentOutcome,
  PaymentResult,
  Subscription,
  SubscriptionStatus,
  WebhookPayload,
} from "../types/billing.types.js";

export class SubscriptionService {
  private customers: CustomerRepository;
  private subscriptions: SubscriptionRepository;
  private invoices: InvoiceRepository;
  private webhookEvents: WebhookEventRepository;
  private audit: AuditRepository;

  constructor(
    private database: Database.Database,
    private paymentProvider: PaymentProvider
  ) {
    this.customers = new CustomerRepository(database);
    this.subscriptions = new SubscriptionRepository(database);
    this.invoices = new InvoiceRepository(database);
    this.webhookEvents = new WebhookEventRepository(database);
    this.audit = new AuditRepository(database);
  }

  async create(input: {
    customer_id: string;
    plan: string;
    payment_method_id: string;
  }): Promise<Subscription> {
    if (
      !input ||
      !input.customer_id ||
      !input.plan ||
      !input.payment_method_id
    ) {
      throw new ServiceError(
        400,
        "customer_id, plan and payment_method_id are required"
      );
    }

    const planName = input.plan as PlanName;
    const plan = PLANS[planName];
    if (!plan) {
      throw new ServiceError(400, "Unknown plan");
    }

    const customer = this.customers.findById(input.customer_id);
    if (!customer) {
      throw new ServiceError(404, "Unknown customer");
    }

    const now = new Date().toISOString();
    const subscription: Subscription = {
      id: `sub_${randomUUID()}`,
      customerId: customer.id,
      plan: planName,
      status: "trialing",
      paymentMethodId: input.payment_method_id,
      createdAt: now,
      updatedAt: now,
      trialEndsAt:
        plan.trialDays > 0
          ? new Date(
              Date.now() + plan.trialDays * 24 * 60 * 60 * 1000
            ).toISOString()
          : null,
      canceledAt: null,
    };

    const createTransaction = this.database.transaction(() => {
      this.subscriptions.create(subscription);
      this.audit.record(
        subscription.id,
        null,
        subscription.status,
        "subscription.created"
      );
    });
    createTransaction();

    if (plan.trialDays === 0) {
      const invoiceId = `inv_${randomUUID()}`;
      const invoiceTime = new Date().toISOString();
      this.invoices.create({
        id: invoiceId,
        subscriptionId: subscription.id,
        amount: plan.amount,
        currency: plan.currency,
        status: "pending",
        providerReference: null,
        createdAt: invoiceTime,
        updatedAt: invoiceTime,
      });

      let paymentResult: PaymentResult;
      try {
        paymentResult = await this.paymentProvider.charge({
          customerId: customer.id,
          paymentMethodId: input.payment_method_id,
          amount: plan.amount,
          currency: plan.currency,
          idempotencyKey: invoiceId,
        });
      } catch {
        this.finalizePaymentAttempt(
          subscription.id,
          invoiceId,
          "timeout",
          null,
          "create"
        );
        return this.subscriptions.findById(subscription.id) as Subscription;
      }

      this.finalizePaymentAttempt(
        subscription.id,
        invoiceId,
        paymentResult.outcome,
        paymentResult.reference,
        "create"
      );
    }

    return this.subscriptions.findById(subscription.id) as Subscription;
  }

  findById(id: string): Subscription | undefined {
    return this.subscriptions.findById(id);
  }

  cancel(id: string): Subscription {
    const subscription = this.subscriptions.findById(id);
    if (!subscription) {
      throw new ServiceError(404, "Subscription not found");
    }
    if (subscription.status === "canceled") {
      throw new ServiceError(409, "Subscription is already canceled");
    }

    this.changeStatus(subscription, "canceled", "customer.canceled");
    return this.subscriptions.findById(id) as Subscription;
  }

  changePlan(id: string, requestedPlan: unknown): Subscription {
    const subscription = this.subscriptions.findById(id);
    if (!subscription) {
      throw new ServiceError(404, "Subscription not found");
    }
    if (subscription.status === "canceled") {
      throw new ServiceError(409, "Canceled subscriptions cannot change plans");
    }
    if (
      typeof requestedPlan !== "string" ||
      !Object.prototype.hasOwnProperty.call(PLANS, requestedPlan)
    ) {
      throw new ServiceError(400, "Invalid plan");
    }

    const plan = requestedPlan as PlanName;
    if (subscription.plan === plan) {
      throw new ServiceError(409, "Requested plan is already active");
    }

    const updateTransaction = this.database.transaction(() => {
      this.subscriptions.updatePlan(id, plan, new Date().toISOString());
    });
    updateTransaction();
    return this.subscriptions.findById(id) as Subscription;
  }

  async retryPayment(subscriptionId: string): Promise<Subscription> {
    const subscription = this.subscriptions.findById(subscriptionId);
    if (!subscription) {
      throw new ServiceError(404, "Subscription not found");
    }
    if (subscription.status !== "past_due") {
      throw new ServiceError(409, "Only past_due subscriptions can be retried");
    }

    const plan = PLANS[subscription.plan];
    const pendingInvoice = this.invoices
      .findBySubscription(subscription.id)
      .find(invoice => invoice.status === "pending");
    const invoiceId = pendingInvoice?.id ?? `inv_${randomUUID()}`;
    if (!pendingInvoice) {
      const now = new Date().toISOString();
      this.invoices.create({
        id: invoiceId,
        subscriptionId: subscription.id,
        amount: plan.amount,
        currency: plan.currency,
        status: "pending",
        providerReference: null,
        createdAt: now,
        updatedAt: now,
      });
    }

    const invoice = pendingInvoice ?? this.invoices.findById(invoiceId);
    if (!invoice) {
      throw new Error(`Invoice ${invoiceId} could not be loaded`);
    }

    let paymentResult: PaymentResult;
    try {
      paymentResult = await this.paymentProvider.charge({
        customerId: subscription.customerId,
        paymentMethodId: subscription.paymentMethodId,
        amount: invoice.amount,
        currency: invoice.currency,
        idempotencyKey: invoiceId,
      });
    } catch {
      this.finalizePaymentAttempt(
        subscription.id,
        invoiceId,
        "timeout",
        null,
        "retry"
      );
      return this.subscriptions.findById(subscription.id) as Subscription;
    }

    this.finalizePaymentAttempt(
      subscription.id,
      invoiceId,
      paymentResult.outcome,
      paymentResult.reference,
      "retry"
    );

    return this.subscriptions.findById(subscription.id) as Subscription;
  }

  processWebhook(
    payload: WebhookPayload
  ): "processed" | "duplicate" | "ignored" {
    const processTransaction = this.database.transaction(() => {
      if (this.webhookEvents.exists(payload.event_id)) {
        this.webhookEvents.recordDuplicateDelivery(payload.event_id);
        return "duplicate" as const;
      }

      const subscription = this.subscriptions.findById(payload.subscription_id);
      const invoice = this.invoices.findById(payload.invoice_id);
      if (
        !subscription ||
        !invoice ||
        invoice.subscriptionId !== subscription.id
      ) {
        throw new ServiceError(404, "Subscription or invoice not found");
      }

      if (
        payload.amount !== invoice.amount ||
        payload.currency !== invoice.currency
      ) {
        throw new ServiceError(
          400,
          "Webhook amount or currency does not match invoice"
        );
      }

      if (subscription.status === "canceled") {
        this.webhookEvents.record(
          payload.event_id,
          subscription.id,
          invoice.id,
          payload.type,
          "ignored"
        );
        return "ignored" as const;
      }

      if (invoice.status === "paid" && payload.type !== "payment.refunded") {
        this.webhookEvents.record(
          payload.event_id,
          subscription.id,
          invoice.id,
          payload.type,
          "ignored"
        );
        return "ignored" as const;
      }

      if (
        invoice.status === "refunded" ||
        (payload.type === "payment.refunded" && invoice.status !== "paid")
      ) {
        this.webhookEvents.record(
          payload.event_id,
          subscription.id,
          invoice.id,
          payload.type,
          "ignored"
        );
        return "ignored" as const;
      }

      const now = new Date().toISOString();
      if (payload.type === "payment.succeeded") {
        this.invoices.updateStatus(
          invoice.id,
          "paid",
          now,
          `webhook_${payload.event_id}`
        );
        if (
          subscription.status === "trialing" ||
          subscription.status === "past_due"
        ) {
          this.changeStatus(subscription, "active", "payment.succeeded");
        }
      } else if (payload.type === "payment.failed") {
        this.invoices.updateStatus(
          invoice.id,
          "failed",
          now,
          `webhook_${payload.event_id}`
        );
        if (
          subscription.status === "trialing" ||
          subscription.status === "active"
        ) {
          this.changeStatus(subscription, "past_due", "payment.failed");
        }
      } else {
        this.invoices.updateStatus(
          invoice.id,
          "refunded",
          now,
          `webhook_${payload.event_id}`
        );
        if (subscription.status === "active") {
          this.changeStatus(subscription, "past_due", "payment.refunded");
        }
      }

      this.webhookEvents.record(
        payload.event_id,
        subscription.id,
        invoice.id,
        payload.type,
        "processed"
      );
      return "processed" as const;
    });

    return processTransaction.immediate();
  }

  exhaustRetries(subscriptionId: string): Subscription {
    const subscription = this.subscriptions.findById(subscriptionId);
    if (!subscription) {
      throw new ServiceError(404, "Subscription not found");
    }
    if (subscription.status !== "past_due") {
      throw new ServiceError(
        409,
        "Only past_due subscriptions can exhaust retries"
      );
    }
    this.changeStatus(subscription, "canceled", "retries.exhausted");
    return this.subscriptions.findById(subscriptionId) as Subscription;
  }

  private finalizePaymentAttempt(
    subscriptionId: string,
    invoiceId: string,
    outcome: PaymentOutcome,
    providerReference: string | null,
    attemptType: "create" | "retry"
  ): void {
    const finalizeTransaction = this.database.transaction(() => {
      const invoice = this.invoices.findById(invoiceId);
      if (!invoice || invoice.status !== "pending") {
        return;
      }

      const subscription = this.subscriptions.findById(subscriptionId);
      if (!subscription) {
        return;
      }

      const now = new Date().toISOString();
      if (outcome === "success") {
        this.invoices.updateStatus(invoiceId, "paid", now, providerReference);
        if (
          subscription.status === "trialing" ||
          subscription.status === "past_due"
        ) {
          this.changeStatus(
            subscription,
            "active",
            attemptType === "retry"
              ? "payment.retry_succeeded"
              : "payment.succeeded"
          );
        }
        return;
      }

      if (outcome === "decline") {
        this.invoices.updateStatus(invoiceId, "failed", now, providerReference);
        if (
          attemptType === "create" &&
          (subscription.status === "trialing" ||
            subscription.status === "active")
        ) {
          this.changeStatus(subscription, "past_due", "payment.failed");
        }
        return;
      }

      if (attemptType === "create" && subscription.status === "trialing") {
        this.changeStatus(subscription, "past_due", "payment.timeout");
      }
    });

    finalizeTransaction.immediate();
  }

  private changeStatus(
    subscription: Subscription,
    nextStatus: SubscriptionStatus,
    reason: string
  ): void {
    const status = SubscriptionState.transition(
      subscription.status,
      nextStatus
    );
    const now = new Date().toISOString();
    const updateTransaction = this.database.transaction(() => {
      this.subscriptions.updateStatus(
        subscription.id,
        status,
        now,
        status === "canceled" ? now : null
      );
      this.audit.record(subscription.id, subscription.status, status, reason);
    });
    updateTransaction();
    subscription.status = status;
  }
}

export class ServiceError extends Error {
  constructor(
    public statusCode: number,
    message: string
  ) {
    super(message);
    this.name = "ServiceError";
  }
}
