import type { InvoiceRow, PaymentRow } from '../../src/persistence/rows';
import type { SubscriptionResource } from '../../src/http/app';
import { aSubscriptionRequest } from './builders/SubscriptionRequestBuilder';
import { aWebhookEvent } from './builders/WebhookEventBuilder';
import type { TestEnvironment } from './TestEnvironment';

/** How a charge outcome reaches the service. */
export type Channel = 'provider' | 'webhook';
export const CHANNELS: Channel[] = ['provider', 'webhook'];

/**
 * Reusable "given" steps. They reach states only through the public API, the billing
 * tick and signed webhooks (never by writing rows), so every precondition is itself
 * a real, invariant-checked path through the system.
 */
export class Scenarios {
  constructor(private readonly env: TestEnvironment) {}

  async trialingBasic(): Promise<SubscriptionResource> {
    this.env.seedCustomer();
    const res = await this.env.api.createSubscription(aSubscriptionRequest().onPlan('basic').build());
    if (res.status !== 201) throw new Error(`setup failed: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  }

  async activePro(): Promise<SubscriptionResource> {
    this.env.seedCustomer();
    this.env.provider.willSucceed();
    const res = await this.env.api.createSubscription(aSubscriptionRequest().onPlan('pro').build());
    if (res.body.status !== 'active') throw new Error(`setup failed: ${JSON.stringify(res.body)}`);
    return res.body;
  }

  async activeBasic(): Promise<SubscriptionResource> {
    const sub = await this.trialingBasic();
    await this.nextCharge(sub.id, 'success', 'provider');
    return this.current(sub.id);
  }

  async pastDueBasic(): Promise<SubscriptionResource> {
    const sub = await this.trialingBasic();
    await this.nextCharge(sub.id, 'decline', 'provider');
    return this.current(sub.id);
  }

  /**
   * Moves time to the subscription's next due charge and settles it with `outcome`:
   * - via 'provider': the provider answers directly (succeed / decline);
   * - via 'webhook':  the provider times out, then a signed webhook delivers the outcome.
   */
  async nextCharge(subscriptionId: string, outcome: 'success' | 'decline', via: Channel): Promise<void> {
    const sub = this.env.inspector.subscription(subscriptionId);
    if (!sub?.next_charge_at) throw new Error(`${subscriptionId} has no charge due`);
    this.env.clock.set(new Date(sub.next_charge_at));

    if (via === 'provider') {
      if (outcome === 'success') this.env.provider.willSucceed();
      else this.env.provider.willDecline();
      await this.env.api.runBilling();
      return;
    }

    this.env.provider.willTimeout();
    await this.env.api.runBilling();
    const event = (outcome === 'success' ? aWebhookEvent().succeeded() : aWebhookEvent().failed())
      .forInvoice(this.openInvoice(subscriptionId))
      .build();
    const res = await this.env.webhooks.deliver(event);
    if (res.body.result !== 'applied') throw new Error(`webhook not applied: ${JSON.stringify(res.body)}`);
  }

  openInvoice(subscriptionId: string): InvoiceRow {
    const open = this.env.inspector.invoices(subscriptionId).filter((i) => i.status === 'open');
    if (open.length !== 1) throw new Error(`expected 1 open invoice for ${subscriptionId}, found ${open.length}`);
    return open[0]!;
  }

  lastInvoice(subscriptionId: string): InvoiceRow {
    const invoice = this.env.inspector.invoices(subscriptionId).at(-1);
    if (!invoice) throw new Error(`no invoice for ${subscriptionId}`);
    return invoice;
  }

  lastPayment(subscriptionId: string): PaymentRow {
    const payment = this.env.inspector.payments(subscriptionId).at(-1);
    if (!payment) throw new Error(`no payment for ${subscriptionId}`);
    return payment;
  }

  async current(subscriptionId: string): Promise<SubscriptionResource> {
    return (await this.env.api.getSubscription(subscriptionId)).body;
  }
}
