export type WebhookType = 'payment.succeeded' | 'payment.failed' | 'payment.refunded';

/** Builder for POST /subscriptions bodies. Defaults are valid; tests only state what matters. */
export class SubscriptionRequestBuilder {
  private data: Record<string, unknown> = { customer_id: 'cust_001', plan: 'pro', payment_method_id: 'pm_test_visa_4242' };
  static aSubscription() { return new SubscriptionRequestBuilder(); }
  forCustomer(id: string) { this.data.customer_id = id; return this; }
  onPlan(plan: string) { this.data.plan = plan; return this; }
  withPaymentMethod(id: string) { this.data.payment_method_id = id; return this; }
  without(field: 'customer_id' | 'plan' | 'payment_method_id') { delete this.data[field]; return this; }
  with(field: string, value: unknown) { this.data[field] = value; return this; }
  build() { return { ...this.data }; }
}

let eventSeq = 0;

/** Builder for provider webhook payloads. */
export class WebhookEventBuilder {
  private data: Record<string, unknown> = {
    event_id: `evt_${++eventSeq}`, type: 'payment.succeeded', subscription_id: 'sub_1',
    invoice_id: 'inv_ext_1', amount: 4900, currency: 'USD',
  };
  static aWebhookEvent() { return new WebhookEventBuilder(); }
  static paymentSucceeded(subId: string, invoiceId: string) { return new WebhookEventBuilder().succeeded().forSubscription(subId).forInvoice(invoiceId); }
  static paymentFailed(subId: string, invoiceId: string) { return new WebhookEventBuilder().failed().forSubscription(subId).forInvoice(invoiceId); }
  static paymentRefunded(subId: string, invoiceId: string) { return new WebhookEventBuilder().refunded().forSubscription(subId).forInvoice(invoiceId); }
  succeeded() { return this.ofType('payment.succeeded'); }
  failed() { return this.ofType('payment.failed'); }
  refunded() { return this.ofType('payment.refunded'); }
  ofType(t: WebhookType | string) { this.data.type = t; return this; }
  forSubscription(id: string) { this.data.subscription_id = id; return this; }
  forInvoice(id: string) { this.data.invoice_id = id; return this; }
  withEventId(id: string) { this.data.event_id = id; return this; }
  withAmount(a: number) { this.data.amount = a; return this; }
  without(field: string) { delete this.data[field]; return this; }
  build() { return { ...this.data }; }
  get eventId() { return this.data.event_id as string; }
}
