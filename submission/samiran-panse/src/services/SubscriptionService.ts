import { randomUUID } from "node:crypto";

import type {
  Subscription,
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
  created_at?: string;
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

    const plan = PlanFactory.getPlan(
      request.plan,
    );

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
      this.repository.createSubscription(
        subscription,
      );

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
      this.repository.getSubscription(
        created.id,
      )!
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
      this.getRequiredSubscription(
        subscriptionId,
      );

    const updated =
      this.stateMachine.transition(
        subscription,
        "CANCEL",
      );

    this.repository.updateSubscription(
      updated,
    );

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
    // Do not process payments for canceled subscriptions.
    if (subscription.status === "canceled") {
      return;
    }

    const plan = PlanFactory.getPlan(
      subscription.plan,
    );

    const invoice =
      existingInvoice ??
      this.repository.createInvoice({
        subscriptionId: subscription.id,
        customerId: subscription.customerId,
        amount: amountOverride ?? plan.price,
        currency:
          currencyOverride ?? plan.currency,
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

        succeeded =
          result.status === "succeeded";

        reference = result.providerReference;
      } catch {
        succeeded = false;
        failureReason =
          "Payment provider timeout";
      }
    }

    // Recheck after the asynchronous provider call.
    const currentSubscription =
      this.repository.getSubscription(
        subscription.id,
      );

    if (
      !currentSubscription ||
      currentSubscription.status === "canceled"
    ) {
      return;
    }

    const updatedInvoice: Invoice = {
      ...invoice,
      status: succeeded ? "paid" : "failed",
      providerReference: reference,
      updatedAt: new Date(),
    };

    this.repository.updateInvoice(
      updatedInvoice,
    );

    const event: SubscriptionEvent =
      succeeded
        ? "PAYMENT_SUCCEEDED"
        : retryExhausted
          ? "RETRIES_EXHAUSTED"
          : "PAYMENT_FAILED";

    if (
      !this.stateMachine.canTransition(
        currentSubscription.status,
        event,
      )
    ) {
      // A successful renewal for an active
      // subscription does not change its status.
      if (
        succeeded &&
        currentSubscription.status === "active"
      ) {
        this.repository.addAuditEntry({
          subscriptionId: subscription.id,
          action: "PAYMENT_SUCCEEDED",
          fromStatus: currentSubscription.status,
          toStatus: currentSubscription.status,
          reason:
            failureReason ??
            "Renewal payment succeeded",
          createdAt: new Date(),
        });
      }

      return;
    }

    const updatedSubscription =
      this.stateMachine.transition(
        currentSubscription,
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
      fromStatus: currentSubscription.status,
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

    const receivedAt = new Date();

    const providerCreatedAt =
      payload.created_at
        ? new Date(payload.created_at)
        : undefined;

    const finish = (
      processed: boolean,
    ): {
      duplicate: boolean;
      processed: boolean;
    } => {
      const event: WebhookEvent = {
        eventId: payload.event_id,
        type: payload.type,
        subscriptionId:
          payload.subscription_id,
        invoiceId: payload.invoice_id,
        receivedAt,
        processedAt: new Date(),
        providerCreatedAt,
        processingResult: processed
          ? "processed"
          : "ignored",
      };

      this.repository.recordWebhookEvent(
        event,
      );

      return {
        duplicate: false,
        processed,
      };
    };

    // Reject malformed provider timestamps.
    if (
      payload.created_at &&
      (
        !providerCreatedAt ||
        Number.isNaN(
          providerCreatedAt.getTime(),
        )
      )
    ) {
      return finish(false);
    }

    // Validate subscription.
    const subscription =
      this.repository.getSubscription(
        payload.subscription_id,
      );

    if (!subscription) {
      return finish(false);
    }

    // Canceled subscriptions cannot be reactivated
    // by late payment webhooks.
    if (subscription.status === "canceled") {
      return finish(false);
    }

    // -----------------------------
    // Stale webhook ordering check
    // -----------------------------

    if (providerCreatedAt) {
      const previousPaymentEvents =
        this.repository
          .listWebhookEvents()
          .filter((event) => {
            const isPaymentEvent =
              event.type === "payment.succeeded" ||
              event.type === "payment.failed" ||
              event.type === "payment.refunded";

            return (
              event.subscriptionId ===
                subscription.id &&
              isPaymentEvent &&
              event.processingResult ===
                "processed" &&
              event.providerCreatedAt !==
                undefined
            );
          });

      const latestProviderEvent =
        previousPaymentEvents.reduce<
          WebhookEvent | undefined
        >(
          (latest, event) => {
            if (!latest) {
              return event;
            }

            const eventTimestamp =
              event.providerCreatedAt!.getTime();

            const latestTimestamp =
              latest.providerCreatedAt!.getTime();

            return eventTimestamp >
              latestTimestamp
              ? event
              : latest;
          },
          undefined,
        );

      if (
        latestProviderEvent?.providerCreatedAt &&
        providerCreatedAt.getTime() <
          latestProviderEvent
            .providerCreatedAt
            .getTime()
      ) {
        return finish(false);
      }
    }

    // Validate invoice.
    const invoice =
      this.repository.getInvoice(
        payload.invoice_id,
      );

    if (!invoice) {
      return finish(false);
    }

    // Invoice must belong to the subscription.
    if (
      invoice.subscriptionId !==
      subscription.id
    ) {
      return finish(false);
    }

    // Validate amount and currency.
    if (
      invoice.amount !== payload.amount ||
      invoice.currency !== payload.currency
    ) {
      return finish(false);
    }

    // A failed event must not revert a paid invoice.
    if (
      payload.type === "payment.failed" &&
      invoice.status === "paid"
    ) {
      return finish(false);
    }

    // A refunded invoice must not be paid again
    // by a stale event.
    if (
      payload.type === "payment.succeeded" &&
      invoice.status === "refunded"
    ) {
      return finish(false);
    }

    // -----------------------------
    // Payment succeeded
    // -----------------------------

    if (
      payload.type === "payment.succeeded"
    ) {
      // Duplicate success with a different event ID
      // must not cause another state transition.
      if (invoice.status === "paid") {
        return finish(true);
      }

      const canTransition =
        this.stateMachine.canTransition(
          subscription.status,
          "PAYMENT_SUCCEEDED",
        );

      // Active subscriptions can receive successful
      // renewal events without changing status.
      if (
        !canTransition &&
        subscription.status !== "active"
      ) {
        return finish(false);
      }

      let updatedSubscription: Subscription;

      if (canTransition) {
        updatedSubscription =
          this.stateMachine.transition(
            subscription,
            "PAYMENT_SUCCEEDED",
          );
      } else {
        updatedSubscription = {
          ...subscription,
          updatedAt: new Date(),
        };
      }

      updatedSubscription.retryCount = 0;

      this.repository.updateSubscription(
        updatedSubscription,
      );

      this.repository.updateInvoice({
        ...invoice,
        status: "paid",
        providerReference:
          `webhook_${payload.event_id}`,
        updatedAt: new Date(),
      });

      this.repository.addAuditEntry({
        subscriptionId: subscription.id,
        action: "PAYMENT_SUCCEEDED",
        fromStatus: subscription.status,
        toStatus: updatedSubscription.status,
        reason:
          "Payment succeeded via webhook",
        createdAt: new Date(),
      });

      return finish(true);
    }

    // -----------------------------
    // Payment failed
    // -----------------------------

    if (
      payload.type === "payment.failed"
    ) {
      const canTransition =
        this.stateMachine.canTransition(
          subscription.status,
          "PAYMENT_FAILED",
        );

      let updatedSubscription: Subscription;

      if (canTransition) {
        updatedSubscription =
          this.stateMachine.transition(
            subscription,
            "PAYMENT_FAILED",
          );
      } else if (
        subscription.status === "past_due"
      ) {
        // A failed retry remains past_due.
        updatedSubscription = {
          ...subscription,
          updatedAt: new Date(),
        };
      } else {
        return finish(false);
      }

      updatedSubscription.retryCount += 1;

      this.repository.updateSubscription(
        updatedSubscription,
      );

      this.repository.updateInvoice({
        ...invoice,
        status: "failed",
        updatedAt: new Date(),
      });

      this.repository.addAuditEntry({
        subscriptionId: subscription.id,
        action: "PAYMENT_FAILED",
        fromStatus: subscription.status,
        toStatus: updatedSubscription.status,
        reason:
          "Payment failed via webhook",
        createdAt: new Date(),
      });

      return finish(true);
    }

    // -----------------------------
    // Payment refunded
    // -----------------------------

    if (
      payload.type === "payment.refunded"
    ) {
      if (invoice.status !== "paid") {
        return finish(false);
      }

      this.repository.updateInvoice({
        ...invoice,
        status: "refunded",
        updatedAt: new Date(),
      });

      this.repository.addAuditEntry({
        subscriptionId: subscription.id,
        action: "PAYMENT_REFUNDED",
        fromStatus: subscription.status,
        toStatus: subscription.status,
        reason:
          "Payment refunded via webhook",
        createdAt: new Date(),
      });

      return finish(true);
    }

    return finish(false);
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

    this.repository.updateSubscription(
      updated,
    );

    this.repository.addAuditEntry({
      subscriptionId,
      action: "RETRIES_EXHAUSTED",
      fromStatus: subscription.status,
      toStatus: updated.status,
      reason:
        "Payment retry limit exhausted",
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