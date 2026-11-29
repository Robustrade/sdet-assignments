
import {
  randomUUID,
  createHmac,
  timingSafeEqual,
} from 'crypto';

import express from 'express';

import { getPlanConfig } from './services/planConfig';
import { PaymentService } from './services/paymentService';
import { MockPaymentProvider } from './providers/paymentProvider';

import { SubscriptionRepository } from './repositories/subscriptionRepository';
import { InvoiceRepository } from './repositories/invoiceRepository';
import { PaymentRepository } from './repositories/paymentRepository';
import { WebhookEventRepository } from './repositories/webhookEventRepository';
import { AuditLogRepository } from './repositories/auditLogRepository';

import { SubscriptionStateMachine } from './services/subscriptionStateMachine';

export function createApp(
  paymentProvider = new MockPaymentProvider()
) {
  const app = express();

  app.use(express.json());

  const webhookSecret =
    process.env.WEBHOOK_SECRET || 'test_webhook_secret';

  const MAX_PAYMENT_ATTEMPTS = 3;

  const subscriptionRepository = new SubscriptionRepository();
  const invoiceRepository = new InvoiceRepository();
  const paymentRepository = new PaymentRepository();
  const webhookEventRepository = new WebhookEventRepository();
  const auditLogRepository = new AuditLogRepository();

  const paymentService = new PaymentService(paymentProvider);

  const successfulPaymentAttemptIds = new Set<string>();

  function createAuditLog(
    entityType: string,
    entityId: string,
    action: string,
    details: string
  ): void {
    auditLogRepository.save({
      id: randomUUID(),
      entityType,
      entityId,
      action,
      details,
      createdAt: new Date(),
    });
  }

  // Create subscription
  app.post('/subscriptions', (req, res) => {
    const { customerId, plan } = req.body || {};

    if (!customerId || !plan) {
      return res.status(400).json({
        error: 'customerId and plan are required',
      });
    }

    const planConfig = getPlanConfig(plan);

    if (!planConfig) {
      return res.status(400).json({
        error: 'Invalid plan',
      });
    }

    const subscription = {
      id: randomUUID(),
      customerId,
      plan,
      status: 'trialing',
      priceCents: planConfig.priceCents,
      trialDays: planConfig.trialDays,
      retryCount: 0,
    };

    subscriptionRepository.save(subscription);

    createAuditLog(
      'subscription',
      subscription.id,
      'created',
      `Subscription created for customer ${customerId}`
    );

    return res.status(201).json(subscription);
  });

  // Get subscription
  app.get('/subscriptions/:id', (req, res) => {
    const subscription = subscriptionRepository.findById(
      req.params.id
    );

    if (!subscription) {
      return res.status(404).json({
        error: 'Subscription not found',
      });
    }

    return res.status(200).json(subscription);
  });

  // Cancel subscription
  app.post('/subscriptions/:id/cancel', (req, res) => {
    const subscription = subscriptionRepository.findById(
      req.params.id
    );

    if (!subscription) {
      return res.status(404).json({
        error: 'Subscription not found',
      });
    }

    if (subscription.status === 'canceled') {
      return res.status(400).json({
        error: 'Subscription is already canceled',
      });
    }

    subscription.status = SubscriptionStateMachine.transition(
      subscription.status as any,
      'canceled'
    );

    subscriptionRepository.save(subscription);

    createAuditLog(
      'subscription',
      subscription.id,
      'canceled',
      'Subscription canceled'
    );

    return res.status(200).json(subscription);
  });

  // Process payment with idempotency
  app.post('/subscriptions/:id/payments', async (req, res) => {
    const subscription = subscriptionRepository.findById(
      req.params.id
    );

    if (!subscription) {
      return res.status(404).json({
        error: 'Subscription not found',
      });
    }

    if (subscription.status === 'canceled') {
      return res.status(400).json({
        error: 'Cannot process payment for canceled subscription',
      });
    }

    const body = req.body || {};

    const paymentMethodId =
      body.paymentMethodId || 'pm_test_default';

    const idempotencyKey =
      req.headers['idempotency-key']?.toString() ||
      body.idempotencyKey ||
      randomUUID();

    const existingInvoice =
      invoiceRepository.findByIdempotencyKey(idempotencyKey);

    if (existingInvoice) {
      if (existingInvoice.subscriptionId !== subscription.id) {
        return res.status(409).json({
          error: 'Idempotency key already used for another subscription',
        });
      }

      const existingPayment =
        paymentRepository.findByInvoiceId(existingInvoice.id)[0];

      if (!existingPayment) {
        return res.status(409).json({
          error: 'Payment with this idempotency key is still processing',
        });
      }

      return res.status(200).json({
        invoice: existingInvoice,
        payment: existingPayment,
        subscription,
        idempotentReplay: true,
      });
    }

    const invoice = {
      id: randomUUID(),
      subscriptionId: subscription.id,
      customerId: subscription.customerId,
      amountCents: subscription.priceCents,
      status: 'pending' as 'pending' | 'paid' | 'failed' | 'refunded',
      idempotencyKey,
      createdAt: new Date(),
    };

    invoiceRepository.save(invoice);

    const result = await paymentService.makePayment({
      amount: subscription.priceCents,
      customerId: subscription.customerId,
      paymentMethodId,
      idempotencyKey,
    });

    const payment = {
      id: randomUUID(),
      invoiceId: invoice.id,
      subscriptionId: subscription.id,
      amountCents: subscription.priceCents,
      status: result.status,
      transactionId:
        result.status === 'success'
          ? result.transactionId
          : undefined,
      idempotencyKey,
      createdAt: new Date(),
    };

    paymentRepository.save(payment);

    if (result.status === 'success') {
      invoice.status = 'paid';

      if (
        subscription.status === 'trialing' ||
        subscription.status === 'past_due'
      ) {
        subscription.status = SubscriptionStateMachine.transition(
          subscription.status as any,
          'active'
        );
      }

      subscription.retryCount = 0;
    } else {
      invoice.status = 'failed';
      subscription.retryCount += 1;

      if (subscription.retryCount >= MAX_PAYMENT_ATTEMPTS) {
        subscription.status = SubscriptionStateMachine.transition(
          subscription.status as any,
          'canceled'
        );
      } else if (
        subscription.status === 'trialing' ||
        subscription.status === 'active'
      ) {
        subscription.status = SubscriptionStateMachine.transition(
          subscription.status as any,
          'past_due'
        );
      }
    }

    invoiceRepository.save(invoice);
    subscriptionRepository.save(subscription);

    createAuditLog(
      'payment',
      payment.id,
      'payment_processed',
      `Payment result: ${result.status}`
    );

    return res.status(200).json({
      invoice,
      payment,
      subscription,
      idempotentReplay: false,
    });
  });

  // Payment provider webhook
  app.post('/webhooks/payment-provider', (req, res) => {
    const signature = req.headers['x-webhook-signature'];

    if (!signature || typeof signature !== 'string') {
      return res.status(401).json({
        error: 'Missing webhook signature',
      });
    }

    const expectedSignature = createHmac(
      'sha256',
      webhookSecret
    )
      .update(JSON.stringify(req.body))
      .digest('hex');

    if (!/^[a-f0-9]{64}$/i.test(signature)) {
      return res.status(401).json({
        error: 'Invalid webhook signature',
      });
    }

    const receivedBuffer = Buffer.from(signature, 'hex');
    const expectedBuffer = Buffer.from(expectedSignature, 'hex');

    if (
      receivedBuffer.length !== expectedBuffer.length ||
      !timingSafeEqual(receivedBuffer, expectedBuffer)
    ) {
      return res.status(401).json({
        error: 'Invalid webhook signature',
      });
    }

    const {
      event_id,
      event_type,
      subscription_id,
      payment_attempt_id,
    } = req.body || {};

    if (!event_id || !event_type || !subscription_id) {
      return res.status(400).json({
        error: 'Invalid webhook payload',
      });
    }

    if (webhookEventRepository.exists(event_id)) {
      return res.status(200).json({
        message: 'Webhook already processed',
        event_id,
      });
    }

    const subscription = subscriptionRepository.findById(
      subscription_id
    );

    if (!subscription) {
      return res.status(404).json({
        error: 'Subscription not found',
      });
    }

    if (subscription.status === 'canceled') {
      webhookEventRepository.save({
        id: event_id,
        eventType: event_type,
        subscriptionId: subscription_id,
        processedAt: new Date(),
      });

      createAuditLog(
        'subscription',
        subscription.id,
        'webhook_ignored',
        `Webhook ${event_type} ignored because subscription is canceled`
      );

      return res.status(200).json({
        message: 'Subscription is already canceled',
        event_id,
        status: subscription.status,
      });
    }

    if (event_type === 'payment.succeeded') {
      if (
        subscription.status === 'trialing' ||
        subscription.status === 'past_due'
      ) {
        subscription.status = SubscriptionStateMachine.transition(
          subscription.status as any,
          'active'
        );
      }

      subscription.retryCount = 0;

      if (payment_attempt_id) {
        successfulPaymentAttemptIds.add(payment_attempt_id);
      }
    } else if (event_type === 'payment.failed') {
      if (
        payment_attempt_id &&
        successfulPaymentAttemptIds.has(payment_attempt_id)
      ) {
        webhookEventRepository.save({
          id: event_id,
          eventType: event_type,
          subscriptionId: subscription_id,
          processedAt: new Date(),
        });

        createAuditLog(
          'subscription',
          subscription.id,
          'webhook_ignored',
          `Late failure ignored for successful payment attempt ${payment_attempt_id}`
        );

        return res.status(200).json({
          message: 'Late failure ignored; payment attempt already succeeded',
          event_id,
          status: subscription.status,
          retryCount: subscription.retryCount,
        });
      }

      if (
        subscription.status === 'trialing' ||
        subscription.status === 'active' ||
        subscription.status === 'past_due'
      ) {
        subscription.retryCount += 1;

        if (subscription.retryCount >= MAX_PAYMENT_ATTEMPTS) {
          subscription.status = SubscriptionStateMachine.transition(
            subscription.status as any,
            'canceled'
          );
        } else if (
          subscription.status === 'trialing' ||
          subscription.status === 'active'
        ) {
          subscription.status = SubscriptionStateMachine.transition(
            subscription.status as any,
            'past_due'
          );
        }
      }
    } else if (event_type === 'payment.refunded') {
      const invoices = invoiceRepository.findBySubscriptionId(
        subscription.id
      );

      for (const invoice of invoices) {
        invoice.status = 'refunded';
        invoiceRepository.save(invoice);

        const payments = paymentRepository.findByInvoiceId(
          invoice.id
        );

        for (const payment of payments) {
          payment.status = 'refunded';
          paymentRepository.save(payment);
        }
      }

      createAuditLog(
        'subscription',
        subscription.id,
        'payment_refunded',
        `Refund webhook ${event_id} processed`
      );
    } else {
      return res.status(400).json({
        error: 'Unsupported event type',
      });
    }

    subscriptionRepository.save(subscription);

    webhookEventRepository.save({
      id: event_id,
      eventType: event_type,
      subscriptionId: subscription_id,
      processedAt: new Date(),
    });

    createAuditLog(
      'subscription',
      subscription.id,
      event_type,
      `Webhook ${event_id} processed. Status: ${subscription.status}`
    );

    return res.status(200).json({
      message: 'Webhook processed',
      event_id,
      status: subscription.status,
      retryCount: subscription.retryCount,
    });
  });

  return app;
}

const app = createApp();

export default app;
