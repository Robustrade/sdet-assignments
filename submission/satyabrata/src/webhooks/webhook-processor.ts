/**
 * Inbound payment-provider webhooks.
 *
 *   1. signature over the raw body        → 401, nothing persisted
 *   2. JSON + schema                      → 400, nothing persisted
 *   3. ONE transaction:
 *        event_id already seen?           → redelivery counted, 200 "duplicate", no effects
 *        relevance checks (sub/invoice/amount/state)  → 200 "ignored" + reason, recorded
 *        apply via BillingEngine.applyOutcome()       → 200 "processed", recorded
 *      If anything throws, the whole transaction — including the webhook_events row — rolls
 *      back, so the provider's redelivery is processed as if it were the first.
 *
 * Authentic, well-formed events always get a 2xx: providers redeliver on non-2xx, and a stale
 * or irrelevant event will never become relevant by being retried.
 */
import { z } from 'zod';
import type { Db } from '../persistence/db';
import { inTransaction } from '../persistence/db';
import type { Repositories } from '../persistence/repositories';
import type { Cause } from '../persistence/rows';
import type { BillingEngine, ChargeOutcome } from '../billing/billing-engine';
import type { FaultInjector } from '../shared/faults';
import { iso, type Clock } from '../shared/time';
import type { WebhookSignatureVerifier } from './signature';

export const WebhookPayloadSchema = z.object({
  event_id: z.string().min(1),
  type: z.enum(['payment.succeeded', 'payment.failed', 'payment.refunded']),
  subscription_id: z.string().min(1),
  invoice_id: z.string().min(1),
  amount: z.number().int().positive(),
  currency: z.string().length(3),
  charge_id: z.string().optional(),
  failure_reason: z.string().optional(),
});
export type WebhookPayload = z.infer<typeof WebhookPayloadSchema>;

export type WebhookResponse =
  | { httpStatus: 401; body: { error: 'invalid_signature' } }
  | { httpStatus: 400; body: { error: 'malformed_payload'; details?: unknown } }
  | { httpStatus: 200; body: { status: 'processed' | 'duplicate' | 'ignored'; reason?: string } };

interface WebhookDeps {
  db: Db;
  repos: Repositories;
  billing: BillingEngine;
  verifier: WebhookSignatureVerifier;
  clock: Clock;
  faults: FaultInjector;
}

export class WebhookProcessor {
  constructor(private readonly deps: WebhookDeps) {}

  handle(rawBody: Buffer, signature: string | undefined): WebhookResponse {
    if (!this.deps.verifier.verify(rawBody, signature)) {
      return { httpStatus: 401, body: { error: 'invalid_signature' } };
    }

    let json: unknown;
    try {
      json = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return { httpStatus: 400, body: { error: 'malformed_payload' } };
    }
    const parsed = WebhookPayloadSchema.safeParse(json);
    if (!parsed.success) {
      return { httpStatus: 400, body: { error: 'malformed_payload', details: parsed.error.issues } };
    }
    const event = parsed.data;

    return inTransaction(this.deps.db, () => {
      const at = iso(this.deps.clock.now());
      if (this.deps.repos.webhookEvents.find(event.event_id)) {
        this.deps.repos.webhookEvents.recordRedelivery(event.event_id, at);
        return { httpStatus: 200 as const, body: { status: 'duplicate' as const } };
      }

      this.deps.faults.check('webhook.apply');
      const reason = this.apply(event);

      this.deps.repos.webhookEvents.insert({
        event_id: event.event_id,
        type: event.type,
        subscription_id: event.subscription_id,
        invoice_id: event.invoice_id,
        result: reason ? 'ignored' : 'processed',
        reason: reason ?? null,
        first_received_at: at,
      });
      return reason
        ? { httpStatus: 200 as const, body: { status: 'ignored' as const, reason } }
        : { httpStatus: 200 as const, body: { status: 'processed' as const } };
    });
  }

  /** Returns null when the event changed state, or the reason it was ignored. */
  private apply(event: WebhookPayload): string | null {
    const { repos, billing, clock } = this.deps;
    const sub = repos.subscriptions.findById(event.subscription_id);
    if (!sub) return 'unknown_subscription';
    const invoice = repos.invoices.findById(event.invoice_id);
    if (!invoice) return 'unknown_invoice';
    if (invoice.subscription_id !== sub.id) return 'invoice_subscription_mismatch';
    if (invoice.amount !== event.amount || invoice.currency !== event.currency) return 'amount_mismatch';

    const cause: Cause = { type: 'webhook', ref: event.event_id };
    const at = iso(clock.now());

    if (event.type === 'payment.refunded') {
      if (invoice.status !== 'paid') return 'invoice_not_paid';
      repos.invoices.setStatus(invoice.id, 'refunded', at);
      repos.audit.append({
        subscription_id: sub.id,
        event: 'INVOICE_REFUNDED',
        from_status: sub.status,
        to_status: sub.status, // refunds do not move the lifecycle (documented assumption)
        cause,
        at,
      });
      repos.notifications.add(sub.id, 'payment_refunded', `refunded:${invoice.id}`, at);
      return null;
    }

    if (sub.status === 'canceled') return 'subscription_canceled';
    if (invoice.status === 'paid' || invoice.status === 'refunded') return 'invoice_already_paid';
    if (invoice.status === 'void') return 'invoice_void';

    const attempt = repos.attempts.findInFlight(invoice.id);
    if (!attempt) return 'no_payment_in_flight';

    const outcome: ChargeOutcome =
      event.type === 'payment.succeeded'
        ? { kind: 'succeeded', chargeId: event.charge_id ?? `ch_from_${event.event_id}` }
        : { kind: 'declined', reason: event.failure_reason ?? 'provider_reported_failure' };

    const result = billing.applyOutcome(attempt.id, outcome, cause);
    return result.applied ? null : result.reason;
  }
}
