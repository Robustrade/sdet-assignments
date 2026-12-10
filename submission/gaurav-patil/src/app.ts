import crypto from 'node:crypto';
import express from 'express';
import { isPlanId, PLANS } from './plans.js';
import { nextStatus, type TransitionTrigger } from './lifecycle.js';
import type { PaymentProvider } from './payment.js';
import { Store } from './store.js';

export const WEBHOOK_SECRET = 'test_webhook_secret';

export function signWebhookBody(rawBody: string, secret = WEBHOOK_SECRET): string {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

function validSignature(rawBody: string, header: string | undefined, secret: string): boolean {
  if (!header) return false;
  const expected = Buffer.from(signWebhookBody(rawBody, secret), 'utf8');
  const actual = Buffer.from(header, 'utf8');
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

export function createApp(store: Store, provider: PaymentProvider, webhookSecret = WEBHOOK_SECRET) {
  const app = express();

  let subSeq = 1;
  let invSeq = 1;

  app.post('/webhooks/payment-provider', express.text({ type: '*/*' }), (req, res) => {
    const rawBody = typeof req.body === 'string' ? req.body : '';
    if (!validSignature(rawBody, req.header('X-Provider-Signature'), webhookSecret)) {
      res.status(401).json({ error: 'invalid signature' });
      return;
    }

    let payload: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawBody);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        res.status(400).json({ error: 'malformed payload' });
        return;
      }
      payload = parsed as Record<string, unknown>;
    } catch {
      res.status(400).json({ error: 'malformed payload' });
      return;
    }

    const eventId = typeof payload.event_id === 'string' ? payload.event_id : '';
    const type = typeof payload.type === 'string' ? payload.type : '';
    const subscriptionId = typeof payload.subscription_id === 'string' ? payload.subscription_id : '';
    const invoiceId = typeof payload.invoice_id === 'string' ? payload.invoice_id : '';
    const amount = typeof payload.amount === 'number' ? payload.amount : 0;
    const currency = typeof payload.currency === 'string' ? payload.currency : 'USD';

    if (!eventId || !type || !subscriptionId) {
      res.status(400).json({ error: 'missing webhook fields' });
      return;
    }

    if (store.hasWebhookEvent(eventId)) {
      store.addWebhookEvent({ eventId, type, subscriptionId, duplicate: true });
      res.status(200).json({ status: 'duplicate_ignored' });
      return;
    }

    store.addWebhookEvent({ eventId, type, subscriptionId, duplicate: false });

    const sub = store.getSubscription(subscriptionId);
    if (!sub) {
      res.status(200).json({ status: 'ignored_unknown_subscription' });
      return;
    }

    if (type === 'payment.refunded') {
      if (invoiceId) store.updateInvoiceStatus(invoiceId, 'refunded');
      store.addAuditEvent({
        subscriptionId: sub.id,
        action: 'payment.refunded',
        fromStatus: sub.status,
        toStatus: sub.status,
      });
      res.status(200).json({ status: 'refund_recorded' });
      return;
    }

    if (type === 'payment.succeeded') {
      if (sub.status === 'canceled') {
        res.status(200).json({ status: 'ignored_invalid_transition' });
        return;
      }

      const trigger: TransitionTrigger =
        sub.status === 'trialing' ? 'trial_charge_succeeded' : 'retry_charge_succeeded';
      const target = nextStatus(sub.status, trigger);
      if (!target) {
        res.status(200).json({ status: 'ignored_invalid_transition' });
        return;
      }

      const invId = invoiceId || `inv_${String(invSeq++).padStart(3, '0')}`;
      if (!store.updateInvoiceStatus(invId, 'paid')) {
        store.addInvoice({ id: invId, subscriptionId: sub.id, amount, currency, status: 'paid' });
      }
      store.saveSubscription({ ...sub, status: target });
      store.addAuditEvent({
        subscriptionId: sub.id,
        action: type,
        fromStatus: sub.status,
        toStatus: target,
      });
      res.status(200).json({ status: 'processed' });
      return;
    }

    if (type === 'payment.failed') {
      const existingInv = invoiceId
        ? store.invoicesFor(sub.id).find((inv) => inv.id === invoiceId)
        : undefined;

      // Late failure for an already-paid invoice must not knock an active sub back to past_due.
      if (existingInv?.status === 'paid') {
        res.status(200).json({ status: 'ignored_stale_failure' });
        return;
      }

      const trigger: TransitionTrigger | null =
        sub.status === 'trialing'
          ? 'trial_charge_failed'
          : sub.status === 'active'
            ? 'recurring_charge_failed'
            : sub.status === 'past_due' && payload.retries_exhausted === true
              ? 'retries_exhausted'
              : null;

      if (!trigger) {
        res.status(200).json({ status: 'ignored_invalid_transition' });
        return;
      }

      const target = nextStatus(sub.status, trigger);
      if (!target) {
        res.status(200).json({ status: 'ignored_invalid_transition' });
        return;
      }

      const invId = invoiceId || `inv_${String(invSeq++).padStart(3, '0')}`;
      if (!store.updateInvoiceStatus(invId, 'failed')) {
        store.addInvoice({ id: invId, subscriptionId: sub.id, amount, currency, status: 'failed' });
      }
      store.saveSubscription({ ...sub, status: target });
      store.addAuditEvent({
        subscriptionId: sub.id,
        action: type,
        fromStatus: sub.status,
        toStatus: target,
      });
      res.status(200).json({ status: 'processed' });
      return;
    }

    res.status(200).json({ status: 'ignored_unknown_type' });
  });

  app.use(express.json());

  app.post('/subscriptions', async (req, res) => {
    const { customer_id, plan, payment_method_id } = req.body ?? {};
    if (
      typeof customer_id !== 'string' ||
      !customer_id.trim() ||
      typeof payment_method_id !== 'string' ||
      !payment_method_id.trim() ||
      !isPlanId(plan)
    ) {
      res.status(400).json({ error: 'invalid subscription request' });
      return;
    }

    const cfg = PLANS[plan];
    const id = `sub_${String(subSeq++).padStart(3, '0')}`;

    if (cfg.trialDays > 0) {
      store.saveSubscription({
        id,
        customerId: customer_id,
        plan,
        paymentMethodId: payment_method_id,
        status: 'trialing',
      });
      store.addAuditEvent({
        subscriptionId: id,
        action: 'created',
        fromStatus: null,
        toStatus: 'trialing',
      });
      res.status(201).json({ id, customer_id, plan, status: 'trialing' });
      return;
    }

    const outcome = await provider.charge({
      customerId: customer_id,
      paymentMethodId: payment_method_id,
      amount: cfg.amount,
      currency: cfg.currency,
      reference: id,
    });

    const invId = `inv_${String(invSeq++).padStart(3, '0')}`;
    if (outcome.kind !== 'succeeded') {
      store.addInvoice({
        id: invId,
        subscriptionId: id,
        amount: cfg.amount,
        currency: cfg.currency,
        status: outcome.kind === 'declined' ? 'failed' : 'pending',
      });
      store.saveSubscription({
        id,
        customerId: customer_id,
        plan,
        paymentMethodId: payment_method_id,
        status: 'past_due',
      });
      store.addAuditEvent({
        subscriptionId: id,
        action: `created_${outcome.kind}`,
        fromStatus: null,
        toStatus: 'past_due',
      });
      res.status(201).json({ id, customer_id, plan, status: 'past_due' });
      return;
    }

    store.addInvoice({
      id: invId,
      subscriptionId: id,
      amount: cfg.amount,
      currency: cfg.currency,
      status: 'paid',
    });
    store.saveSubscription({
      id,
      customerId: customer_id,
      plan,
      paymentMethodId: payment_method_id,
      status: 'active',
    });
    store.addAuditEvent({
      subscriptionId: id,
      action: 'created_paid',
      fromStatus: null,
      toStatus: 'active',
    });
    res.status(201).json({ id, customer_id, plan, status: 'active' });
  });

  app.get('/subscriptions/:id', (req, res) => {
    const sub = store.getSubscription(req.params.id);
    if (!sub) {
      res.status(404).json({ error: 'subscription not found' });
      return;
    }
    res.status(200).json({
      id: sub.id,
      customer_id: sub.customerId,
      plan: sub.plan,
      status: sub.status,
    });
  });

  app.post('/subscriptions/:id/cancel', (req, res) => {
    const sub = store.getSubscription(req.params.id);
    if (!sub) {
      res.status(404).json({ error: 'subscription not found' });
      return;
    }

    const target = nextStatus(sub.status, 'cancel');
    if (!target) {
      res.status(409).json({ error: `cannot cancel from ${sub.status}` });
      return;
    }

    store.saveSubscription({ ...sub, status: target });
    store.addAuditEvent({
      subscriptionId: sub.id,
      action: 'cancel',
      fromStatus: sub.status,
      toStatus: target,
    });
    res.status(200).json({
      id: sub.id,
      customer_id: sub.customerId,
      plan: sub.plan,
      status: target,
    });
  });

  return app;
}