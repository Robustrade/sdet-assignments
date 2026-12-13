
import { randomUUID } from "node:crypto";
import { Invoice } from "../domain/models/invoice.js";
import { PaymentAttempt } from "../domain/models/payment.js";
import { Subscription } from "../domain/models/subscription.js";
import type { CustomerRepository } from "../ports/customer-repository.js";
import type { PaymentProvider } from "../ports/payment-provider.js";
import type { SubscriptionRepository } from "../ports/subscription-repository.js";
import { findPlan } from "./plan-catalog.js";

export interface CreateSubscriptionInput {
  customerId: string;
  planId: string;
  paymentMethodId: string;
}

export type CreateSubscriptionResult =
  | {
      kind: "created";
      id: string;
      customerId: string;
      planId: string;
      status: Subscription["status"];
      trialDurationDays: number;
    }
  | {
      kind: "rejected";
      error: "INVALID_REQUEST" | "UNKNOWN_PLAN" | "CUSTOMER_NOT_FOUND";
    };

export type CancelSubscriptionResult =
  | {
      kind: "canceled";
      id: string;
      previousStatus: Subscription["status"];
      currentStatus: Subscription["status"];
    }
  | {
      kind: "rejected";
      error:
        | "SUBSCRIPTION_NOT_FOUND"
        | "SUBSCRIPTION_ALREADY_CANCELED"
        | "CANCELLATION_NOT_ALLOWED";
    };

export class SubscriptionService {
  constructor(
    private readonly customers: CustomerRepository,
    private readonly subscriptions: SubscriptionRepository,
    private readonly paymentProvider: PaymentProvider,
  ) {}

  getById(id: string): Subscription | null {
    return this.subscriptions.findById(id);
  }

  cancel(id: string): CancelSubscriptionResult {
    const subscription = this.subscriptions.findById(id);

    if (subscription === null) {
      return { kind: "rejected", error: "SUBSCRIPTION_NOT_FOUND" };
    }

    const transition = subscription.apply({ type: "api_cancellation" });

    if (transition.kind === "rejected") {
      return {
        kind: "rejected",
        error:
          transition.reason === "terminal"
            ? "SUBSCRIPTION_ALREADY_CANCELED"
            : "CANCELLATION_NOT_ALLOWED",
      };
    }

    this.subscriptions.update(subscription);

    return {
      kind: "canceled",
      id: subscription.id,
      previousStatus: transition.previousStatus,
      currentStatus: transition.currentStatus,
    };
  }

  async create(input: CreateSubscriptionInput): Promise<CreateSubscriptionResult> {
    if (
      input.customerId.trim().length === 0 ||
      input.planId.trim().length === 0 ||
      input.paymentMethodId.trim().length === 0
    ) {
      return { kind: "rejected", error: "INVALID_REQUEST" };
    }

    const plan = findPlan(input.planId);

    if (plan === undefined) {
      return { kind: "rejected", error: "UNKNOWN_PLAN" };
    }

    if (!this.customers.exists(input.customerId)) {
      return { kind: "rejected", error: "CUSTOMER_NOT_FOUND" };
    }

    const subscription = new Subscription(randomUUID(), plan.id);

    if (plan.trialDurationDays === 0) {
      const invoice = new Invoice(
        randomUUID(),
        subscription.id,
        plan.priceMinorUnits,
      );

      const charge = await this.paymentProvider.charge({
        customerId: input.customerId,
        paymentMethodId: input.paymentMethodId,
        amountMinorUnits: plan.priceMinorUnits,
        billingReference: invoice.id,
      });

      // A timeout is treated as an unsuccessful attempt in this fixture.
      // It must never be recorded as a successful payment.
      const paymentOutcome =
        charge.outcome === "succeeded" ? "succeeded" : "failed";

      const paymentAttempt = new PaymentAttempt(
        randomUUID(),
        invoice.id,
        plan.priceMinorUnits,
        paymentOutcome,
      );

      invoice.recordPaymentOutcome(paymentOutcome);

      const transition = subscription.apply({
        type:
          paymentOutcome === "succeeded"
            ? "first_charge_succeeded"
            : "first_charge_failed",
      });

      if (transition.kind === "rejected") {
        throw new Error(
          `Unexpected subscription transition rejection: ${transition.reason}`,
        );
      }

      this.subscriptions.create({
        customerId: input.customerId,
        paymentMethodId: input.paymentMethodId,
        subscription,
        invoice,
        paymentAttempt,
      });
    } else {
      this.subscriptions.create({
        customerId: input.customerId,
        paymentMethodId: input.paymentMethodId,
        subscription,
      });
    }

    return {
      kind: "created",
      id: subscription.id,
      customerId: input.customerId,
      planId: plan.id,
      status: subscription.status,
      trialDurationDays: plan.trialDurationDays,
    };
  }
}
