import { describe, expect, it } from "vitest";
import {
  Subscription,
  type SubscriptionLifecycleEvent,
  type SubscriptionStatus,
} from "../../src/domain/models/subscription.js";

const validTransitions: Array<{
  name: string;
  startingStatus: SubscriptionStatus;
  event: SubscriptionLifecycleEvent;
  expectedStatus: SubscriptionStatus;
}> = [
  {
    name: "activates a trial when its first charge succeeds",
    startingStatus: "trialing",
    event: { type: "first_charge_succeeded" },
    expectedStatus: "active",
  },
  {
    name: "marks a trial past due when its first charge fails",
    startingStatus: "trialing",
    event: { type: "first_charge_failed" },
    expectedStatus: "past_due",
  },
  {
    name: "marks an active subscription past due after a recurring charge failure",
    startingStatus: "active",
    event: { type: "recurring_charge_failed" },
    expectedStatus: "past_due",
  },
  {
    name: "reactivates a past-due subscription after a successful retry",
    startingStatus: "past_due",
    event: { type: "retry_succeeded" },
    expectedStatus: "active",
  },
  {
    name: "cancels a past-due subscription when retries are exhausted",
    startingStatus: "past_due",
    event: { type: "retries_exhausted" },
    expectedStatus: "canceled",
  },
  {
    name: "cancels an active subscription on customer request",
    startingStatus: "active",
    event: { type: "api_cancellation" },
    expectedStatus: "canceled",
  },
  {
    name: "cancels a trialing subscription on customer request",
    startingStatus: "trialing",
    event: { type: "api_cancellation" },
    expectedStatus: "canceled",
  },
];

describe("Subscription lifecycle state machine", () => {
  it.each(validTransitions)("$name", ({ startingStatus, event, expectedStatus }) => {
    const subscription = new Subscription(
      "subscription-123",
      "basic",
      startingStatus,
    );

    const result = subscription.apply(event);

    expect(result).toEqual({
      kind: "transitioned",
      previousStatus: startingStatus,
      currentStatus: expectedStatus,
    });
    expect(subscription.status).toBe(expectedStatus);
  });

  it.each([
    {
      name: "does not accept a retry success before a charge failure",
      startingStatus: "trialing",
      event: { type: "retry_succeeded" },
    },
    {
      name: "does not accept a first-charge success for an already active subscription",
      startingStatus: "active",
      event: { type: "first_charge_succeeded" },
    },
  ] as const)(
    "$name",
    ({ startingStatus, event }) => {
      const subscription = new Subscription(
        "subscription-123",
        "basic",
        startingStatus,
      );

      const result = subscription.apply(event);

      expect(result).toEqual({
        kind: "rejected",
        status: startingStatus,
        event: event.type,
        reason: "invalid_transition",
      });
      expect(subscription.status).toBe(startingStatus);
    },
  );

  it.each([
    {
      name: "keeps canceled terminal after a first charge succeeds",
      event: { type: "first_charge_succeeded" },
    },
    {
      name: "keeps canceled terminal after a first charge fails",
      event: { type: "first_charge_failed" },
    },
    {
      name: "keeps canceled terminal after a recurring charge fails",
      event: { type: "recurring_charge_failed" },
    },
    {
      name: "keeps canceled terminal after a retry succeeds",
      event: { type: "retry_succeeded" },
    },
    {
      name: "keeps canceled terminal after retries are exhausted",
      event: { type: "retries_exhausted" },
    },
    {
      name: "keeps canceled terminal after another API cancellation",
      event: { type: "api_cancellation" },
    },
  ] satisfies Array<{ name: string; event: SubscriptionLifecycleEvent }>)(
    "$name",
    ({ event }) => {
      const subscription = new Subscription(
        "subscription-123",
        "basic",
        "trialing",
      );

      const cancellation = subscription.apply({ type: "api_cancellation" });
      expect(cancellation).toEqual({
        kind: "transitioned",
        previousStatus: "trialing",
        currentStatus: "canceled",
      });

      const result = subscription.apply(event);

      expect(result).toEqual({
        kind: "rejected",
        status: "canceled",
        event: event.type,
        reason: "terminal",
      });
      expect(subscription.status).toBe("canceled");
    },
  );
});
