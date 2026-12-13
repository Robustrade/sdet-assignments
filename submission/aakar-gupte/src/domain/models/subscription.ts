export type SubscriptionStatus = "trialing" | "active" | "past_due" | "canceled";

export type SubscriptionLifecycleEvent =
  | { type: "first_charge_succeeded" }
  | { type: "first_charge_failed" }
  | { type: "recurring_charge_failed" }
  | { type: "retry_succeeded" }
  | { type: "retries_exhausted" }
  | { type: "api_cancellation" };

export type SubscriptionTransitionResult =
  | {
      kind: "transitioned";
      previousStatus: SubscriptionStatus;
      currentStatus: SubscriptionStatus;
    }
  | {
      kind: "rejected";
      status: SubscriptionStatus;
      event: SubscriptionLifecycleEvent["type"];
      reason: "invalid_transition" | "terminal";
    };

const TRANSITIONS: Readonly<
  Record<
    SubscriptionStatus,
    Partial<Record<SubscriptionLifecycleEvent["type"], SubscriptionStatus>>
  >
> = {
  trialing: {
    first_charge_succeeded: "active",
    first_charge_failed: "past_due",
    api_cancellation: "canceled",
  },
  active: {
    recurring_charge_failed: "past_due",
    api_cancellation: "canceled",
  },
  past_due: {
    retry_succeeded: "active",
    retries_exhausted: "canceled",
  },
  canceled: {},
};

export class Subscription {
  private currentStatus: SubscriptionStatus;

  constructor(
    public readonly id: string,
    public readonly planId: string,
    initialStatus: SubscriptionStatus = "trialing",
  ) {
    if (id.trim().length === 0) {
      throw new Error("Subscription id must not be empty");
    }

    if (planId.trim().length === 0) {
      throw new Error("Plan id must not be empty");
    }

    this.currentStatus = initialStatus;
  }

  get status(): SubscriptionStatus {
    return this.currentStatus;
  }

  apply(event: SubscriptionLifecycleEvent): SubscriptionTransitionResult {
    const nextStatus = TRANSITIONS[this.currentStatus][event.type];

    if (nextStatus === undefined) {
      return {
        kind: "rejected",
        status: this.currentStatus,
        event: event.type,
        reason: this.currentStatus === "canceled" ? "terminal" : "invalid_transition",
      };
    }

    const previousStatus = this.currentStatus;
    this.currentStatus = nextStatus;

    return {
      kind: "transitioned",
      previousStatus,
      currentStatus: this.currentStatus,
    };
  }
}
