import { expect } from 'vitest';
import type { TestContext } from './test-context';
import type { SubscriptionView } from './api-client';
import type { CustomerSeed } from './builders/customer-builder';
import { aSubscriptionRequest } from './builders/subscription-request-builder';

export interface Arranged {
  customer: CustomerSeed;
  sub: SubscriptionView;
}

/**
 * Reusable "Given" steps that drive a subscription into a known state through the PUBLIC
 * surface (API + scheduler + provider script) — never by writing rows directly — so every
 * arranged state is one the real system can actually reach.
 */
export class Journeys {
  constructor(private readonly ctx: TestContext) {}

  async trialing(): Promise<Arranged> {
    const customer = this.ctx.seedCustomer();
    const sub = await this.ctx.api.createOk(aSubscriptionRequest().for(customer).onPlan('basic').build());
    expect(sub.status).toBe('trialing');
    return { customer, sub };
  }

  async active(): Promise<Arranged> {
    const customer = this.ctx.seedCustomer();
    this.ctx.provider.respondWith('succeed');
    const sub = await this.ctx.api.createOk(aSubscriptionRequest().for(customer).onPlan('pro').build());
    expect(sub.status).toBe('active');
    return { customer, sub };
  }

  async pastDue(): Promise<Arranged> {
    const customer = this.ctx.seedCustomer();
    this.ctx.provider.respondWith('decline');
    const sub = await this.ctx.api.createOk(aSubscriptionRequest().for(customer).onPlan('pro').build());
    expect(sub.status).toBe('past_due');
    return { customer, sub };
  }

  async canceled(): Promise<Arranged> {
    const arranged = await this.active();
    const sub = await this.ctx.api.cancelOk(arranged.sub.id);
    return { ...arranged, sub };
  }

  /** Pro subscription whose first charge timed out: trialing with a pending invoice. */
  async awaitingPaymentConfirmation(outcome: 'timeout' | 'timeout_but_charged' = 'timeout_but_charged'): Promise<Arranged> {
    const customer = this.ctx.seedCustomer();
    this.ctx.provider.respondWith(outcome);
    const sub = await this.ctx.api.createOk(aSubscriptionRequest().for(customer).onPlan('pro').build());
    expect(sub.status).toBe('trialing');
    expect(sub.latest_invoice?.status).toBe('pending');
    return { customer, sub };
  }

  /** Advance past the retry interval and run the scheduler once. */
  async nextRetry(): Promise<void> {
    this.ctx.clock.advanceDays(3);
    await this.ctx.runScheduler();
  }
}
