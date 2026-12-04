import type {
  Subscription,
  SubscriptionStatus,
} from "./Subscription";

export type SubscriptionEvent =
  | "PAYMENT_SUCCEEDED"
  | "PAYMENT_FAILED"
  | "RETRIES_EXHAUSTED"
  | "CANCEL";

const TRANSITIONS: Record<
  SubscriptionStatus,
  Partial<Record<SubscriptionEvent, SubscriptionStatus>>
> = {
  trialing: {
    PAYMENT_SUCCEEDED: "active",
    PAYMENT_FAILED: "past_due",
    CANCEL: "canceled",
  },

  active: {
    PAYMENT_FAILED: "past_due",
    CANCEL: "canceled",
  },

  past_due: {
    PAYMENT_SUCCEEDED: "active",
    RETRIES_EXHAUSTED: "canceled",
  },

  canceled: {},
};

export class SubscriptionStateMachine {
  canTransition(
    currentStatus: SubscriptionStatus,
    event: SubscriptionEvent,
  ): boolean {
    return TRANSITIONS[currentStatus][event] !== undefined;
  }

  transition(
    subscription: Subscription,
    event: SubscriptionEvent,
  ): Subscription {
    const nextStatus = TRANSITIONS[subscription.status][event];

    if (!nextStatus) {
      throw new Error(
        `Invalid transition: ${subscription.status} -> ${event}`,
      );
    }

    return {
      ...subscription,
      status: nextStatus,
      updatedAt: new Date(),
      ...(nextStatus === "canceled"
        ? { canceledAt: new Date() }
        : {}),
    };
  }
}