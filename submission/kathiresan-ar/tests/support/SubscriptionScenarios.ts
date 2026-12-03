import { expect } from 'vitest';
import type { Invoice } from '../../src/domain/types';
import type { TestEnvironment } from './TestEnvironment';
import { aCustomer, aSubscriptionRequest, type CustomerSeed } from './builders';
import type { SubscriptionDto } from './SubscriptionApiClient';

export interface Given {
  customer: CustomerSeed;
  subscription: SubscriptionDto;
}

/**
 * Gets a subscription into a given state using only the public API and billing runs.
 * Nothing is inserted into the DB directly, so setup can't create an impossible state.
 *
 * Each helper clears the fake provider's call log at the end, so a test only sees
 * the provider calls it made itself.
 */
export class SubscriptionScenarios {
  constructor(private readonly env: TestEnvironment) {}

  async trialingSubscription(): Promise<Given> {
    const customer = this.env.seedCustomer(aCustomer());
    const res = await this.env.api.createSubscription(aSubscriptionRequest().forCustomer(customer).onPlan('pro').build());
    expect(res.status, 'setup: create pro subscription').toBe(201);
    this.env.provider.clearCalls();
    return { customer, subscription: res.body };
  }

  async activeSubscription(): Promise<Given> {
    const given = await this.trialingSubscription();
    this.env.endTrial();
    this.env.provider.willSucceed();
    await this.env.runBilling(given.subscription.id);
    await this.expectStatus(given, 'active');
    this.env.provider.clearCalls();
    return given;
  }

  async pastDueSubscription(): Promise<Given> {
    const given = await this.trialingSubscription();
    this.env.endTrial();
    this.env.provider.willDecline();
    await this.env.runBilling(given.subscription.id);
    await this.expectStatus(given, 'past_due');
    this.env.provider.clearCalls();
    return given;
  }

  async canceledSubscription(): Promise<Given> {
    const given = await this.activeSubscription();
    const res = await this.env.api.cancelSubscription(given.subscription.id);
    expect(res.status, 'setup: cancel').toBe(200);
    return given;
  }

  /** Trial ended, charge timed out: invoice is pending and waiting for a webhook. */
  async subscriptionAwaitingWebhook(): Promise<Given & { invoice: Invoice }> {
    const given = await this.trialingSubscription();
    this.env.endTrial();
    this.env.provider.willTimeout();
    const run = await this.env.runBilling(given.subscription.id);
    expect(run.kind, 'setup: billing run left a pending invoice').toBe('pending');
    this.env.provider.clearCalls();
    const invoice = this.env.repos.invoices.findPending(given.subscription.id)!;
    return { ...given, invoice };
  }

  private async expectStatus(given: Given, status: string) {
    const res = await this.env.api.getSubscription(given.subscription.id);
    expect(res.body.status, `setup: subscription should be ${status}`).toBe(status);
  }
}
