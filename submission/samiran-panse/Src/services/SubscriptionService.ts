import { randomUUID } from "node:crypto";

import type {
  Subscription,
  SubscriptionStatus,
} from "../domain/Subscription";

import {
  PlanFactory,
} from "../domain/Plan";

import {
  SubscriptionStateMachine,
  type SubscriptionEvent,
} from "../domain/SubscriptionStateMachine";

import type {
  PaymentProvider,
} from "../providers/PaymentProvider";

import {
  InMemoryBillingRepository,
  type Invoice,
  type WebhookEvent,
} from "../repositories/InMemoryBillingRepository";

export interface CreateSubscriptionRequest {
  customerId: string;
  plan: string;
  paymentMethodId: string;
}

export interface PaymentWebhookPayload {
  event_id: string;
  type:
    | "payment.succeeded"
    | "payment.failed"
    | "payment.refunded";
  subscription_id: string;
  invoice_id: string;
  amount: number;
  currency: string;
}

export class SubscriptionService {
  private readonly stateMachine =
    new SubscriptionStateMachine();

  constructor(
    private readonly repository:
      InMemoryBillingRepository,
    private readonly paymentProvider:
      PaymentProvider,
  ) {}

  // -----------------------------
  // Subscription creation
  // -----------------------------

  async createSubscription(
    request: CreateSubscriptionRequest,
  ): Promise<Subscription> {
    if (!request.customerId) {
      throw new Error("Customer ID is required");
    }

    if (!request.paymentMethodId) {
      throw new Error("Payment method is required");
    }

    const plan = PlanFactory.getPlan(request.plan);

    const now = new Date();

    const subscription: Subscription = {
      id: `sub_${randomUUID()}`,
      customerId: request.customerId,
      plan: plan.name,
      paymentMethodId: request.paymentMethodId,
      status: plan.chargeImmediately
        ? "active"
        : "trialing",
      createdAt: now,
      updatedAt: now,
      retryCount: 0,
    };

    const created =
      this.repository.createSubscription(subscription);

    this.repository.addAuditEntry({
      subscriptionId: created.id,
      action: "SUBSCRIPTION_CREATED",
      toStatus: created.status,
      reason: "Subscription created",
      createdAt: now,
    });

    if (plan.chargeImmediately) {
      await this.processCharge(created);
    }

    return (
      this.repository.getSubscription(created.id)!
    );
  }

  // -----------------------------
  // Subscription retrieval
  // -----------------------------

  getSubscription(
    subscriptionId: string,
  ): Subscription | undefined {
    return this.repository.getSubscription(
      subscriptionId,
    );
  }

  // -----------------------------
  // Cancellation
  // -----------------------------

  cancelSubscription(
    subscriptionId: string,
  ): Subscription {
    const subscription =
      this.getRequiredSubscription(subscriptionId);

    const updated = this.stateMachine.transition(
      subscription,
      "CANCEL",
    );

    this.repository.updateSubscription(updated);

    this.repository.addAuditEntry({
      subscriptionId,
      action: "SUBSCRIPTION_CANCELED",
      fromStatus: subscription.status,
      toStatus: updated.status,
      reason: "Customer requested cancellation",
      createdAt: new Date(),
    });

    return updated;
  }

  // -----------------------------
  // Payment processing
  // -----------------------------

  async processCharge(
    subscription: Subscription,
  invoiceId?: string,
  idempotencyKey?: string,
  existingInvoice?: Invoice,
  retryExhausted = false,
  webhookEventId?: string,
  failureReason?: string,
  paymentSucceeded = false,
  providerReference?: string,
  amountOverride?: number,
    currencyOverride?: string,
  ): Promise<void> {
    const plan = PlanFactory.getPlan(
      subscription.plan,
    );

    const invoice =
      existingInvoice ??
      this.repository.createInvoice({
        subscriptionId: subscription.id,
        customerId: subscription.customerId,
        amount: amountOverride ?? plan.price,
        currency: currencyOverride ?? plan.currency,
        status: "pending",
        idempotencyKey:
          idempotencyKey ??
          `charge_${subscription.id}_${randomUUID()}`,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

    let succeeded = paymentSucceeded;
    let reference = providerReference;

    if (!paymentSucceeded) {
      try {
        const result =
          await this.paymentProvider.charge({
            customerId: subscription.customerId,
            paymentMethodId:
              subscription.paymentMethodId,
            amount: invoice.amount,
            currency: invoice.currency,
            idempotencyKey:
              invoice.idempotencyKey,
          });

        succeeded = result.status === "succeeded";
        reference = result.providerReference;
      } catch {
        succeeded = false;
        failureReason = "Payment provider timeout";
      }
    }

    const updatedInvoice: Invoice = {
      ...invoice,
      status: succeeded ? "paid" : "failed",
      providerReference: reference,
      updatedAt: new Date(),
    };

    this.repository.updateInvoice(updatedInvoice);

    const event: SubscriptionEvent =
      succeeded
        ? "PAYMENT_SUCCEEDED"
        : retryExhausted
          ? "RETRIES_EXHAUSTED"
          : "PAYMENT_FAILED";

    if (
      !this.stateMachine.canTransition(
        subscription.status,
        event,
      )
    ) {
      return;
    }

    const updatedSubscription =
      this.stateMachine.transition(
        subscription,
        event,
      );

    if (!succeeded) {
      updatedSubscription.retryCount += 1;
    } else {
      updatedSubscription.retryCount = 0;
    }

    this.repository.updateSubscription(
      updatedSubscription,
    );

    this.repository.addAuditEntry({
      subscriptionId: subscription.id,
      action: succeeded
        ? "PAYMENT_SUCCEEDED"
        : "PAYMENT_FAILED",
      fromStatus: subscription.status,
      toStatus: updatedSubscription.status,
      reason:
        failureReason ??
        (succeeded
          ? "Payment succeeded"
          : "Payment failed"),
      createdAt: new Date(),
    });
  }

  // -----------------------------
  // Webhook processing
  // -----------------------------

  async processWebhook(
    payload: PaymentWebhookPayload,
  ): Promise<{
    duplicate: boolean;
    processed: boolean;
  }> {
    const existing =
      this.repository.getWebhookEvent(
        payload.event_id,
      );

    if (existing) {
      return {
        duplicate: true,
        processed: false,
      };
    }

    const subscription =
      this.repository.getSubscription(
        payload.subscription_id,
      );

    const event: WebhookEvent = {
      eventId: payload.event_id,
      type: payload.type,
      subscriptionId: payload.subscription_id,
      invoiceId: payload.invoice_id,
      receivedAt: new Date(),
      processedAt: new Date(),
      processingResult: "processed",
    };

    this.repository.recordWebhookEvent(event);

    if (!subscription) {
      return {
        duplicate: false,
        processed: false,
      };
    }

    if (subscription.status === "canceled") {
      return {
        duplicate: false,
        processed: false,
      };
    }

    const invoice =
      this.repository.getInvoice(
        payload.invoice_id,
      );

    if (!invoice) {
      return {
        duplicate: false,
        processed: false,
      };
    }

    if (
      invoice.subscriptionId !==
        subscription.id ||
      invoice.amount !== payload.amount ||
      invoice.currency !== payload.currency
    ) {
      return {
        duplicate: false,
        processed: false,
      };
    }

    if (
      payload.type === "payment.failed" &&
      invoice.status === "paid"
    ) {
      return {
        duplicate: false,
        processed: false,
      };
    }

    if (
      payload.type === "payment.succeeded"
    ) {
      await this.processCharge(
        subscription,
        payload.invoice_id,
        invoice.idempotencyKey,
        invoice,
        false,
        payload.event_id,
        undefined,
        true,
        `webhook_${payload.event_id}`,
        payload.amount,
        payload.currency,
      );
    } else if (
      payload.type === "payment.failed"
    ) {
      await this.processCharge(
        subscription,
        payload.invoice_id,
        invoice.idempotencyKey,
        invoice,
        false,
        payload.event_id,
        "Payment failed via webhook",
        false,
        undefined,
        payload.amount,
        payload.currency,
      );
    } else if (
      payload.type === "payment.refunded"
    ) {
      if (invoice.status === "paid") {
        this.repository.updateInvoice({
          ...invoice,
          status: "refunded",
          updatedAt: new Date(),
        });
      }
    }

    return {
      duplicate: false,
      processed: true,
    };
  }

  // -----------------------------
  // Retry exhaustion
  // -----------------------------

  exhaustRetries(
    subscriptionId: string,
  ): Subscription {
    const subscription =
      this.getRequiredSubscription(
        subscriptionId,
      );

    const updated =
      this.stateMachine.transition(
        subscription,
        "RETRIES_EXHAUSTED",
      );

    this.repository.updateSubscription(updated);

    this.repository.addAuditEntry({
      subscriptionId,
      action: "RETRIES_EXHAUSTED",
      fromStatus: subscription.status,
      toStatus: updated.status,
      reason: "Payment retry limit exhausted",
      createdAt: new Date(),
    });

    return updated;
  }

  // -----------------------------
  // Internal helpers
  // -----------------------------

  private getRequiredSubscription(
    subscriptionId: string,
  ): Subscription {
    const subscription =
      this.repository.getSubscription(
        subscriptionId,
      );

    if (!subscription) {
      throw new Error(
        `Subscription not found: ${subscriptionId}`,
      );
    }

    return subscription;
  }
}