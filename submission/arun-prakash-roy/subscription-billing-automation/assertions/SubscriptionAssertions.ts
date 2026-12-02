import { expect } from "vitest";
import type {
  Subscription,
  SubscriptionStatus,
} from "../src/types/billing.types.js";
import type {
  SubscriptionRepository,
} from "../src/repositories/SubscriptionRepository.js";

export class SubscriptionAssertions {
  constructor(private repository: SubscriptionRepository) {}

  async expectStatus(
    subscriptionId: string,
    expectedStatus: SubscriptionStatus
  ): Promise<void> {
    const persisted = this.repository.findById(subscriptionId);
    expect(
      persisted,
      "Expected subscription to exist in the database"
    ).toBeDefined();
    expect(persisted?.status).toBe(expectedStatus);
  }

  expectApiAndDatabaseToMatch(apiSubscription: Subscription): void {
    const persisted = this.repository.findById(apiSubscription.id);
    expect(persisted).toEqual(apiSubscription);
  }
}
