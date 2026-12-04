import express, {
  type Request,
  type Response,
  type NextFunction
} from 'express';

import { db } from './database/database';
import { SubscriptionService } from './services/subscription-service';
import { MockPaymentProvider } from './providers/mock-payment-provider';
import { WebhookProcessor } from './services/webhook-processor';

const app = express();

app.use(express.json());

const paymentProvider = new MockPaymentProvider();
const subscriptionService = new SubscriptionService(paymentProvider);
const webhookProcessor = new WebhookProcessor();

function getSubscriptionId(req: Request): string {
  const id = req.params.id;

  if (typeof id !== 'string' || !id.trim()) {
    throw new Error('Invalid subscription ID');
  }

  return id;
}

// Create subscription
app.post(
  '/subscriptions',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { customerId, planId } = req.body;

      const result = await subscriptionService.createSubscription(
        customerId,
        planId
      );

      res.status(201).json(result);
    } catch (error) {
      next(error);
    }
  }
);

// Get subscription
app.get('/subscriptions/:id', (req: Request, res: Response) => {
  const subscriptionId = getSubscriptionId(req);

  const subscription = db.prepare(`
    SELECT * FROM subscriptions WHERE id = ?
  `).get(subscriptionId);

  if (!subscription) {
    res.status(404).json({ error: 'Subscription not found' });
    return;
  }

  res.json(subscription);
});

// Cancel subscription
app.post(
  '/subscriptions/:id/cancel',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const subscriptionId = getSubscriptionId(req);

      const status = await subscriptionService.cancelSubscription(
        subscriptionId
      );

      res.json({
        subscriptionId,
        status
      });
    } catch (error) {
      next(error);
    }
  }
);

// Charge subscription
app.post(
  '/subscriptions/:id/charge',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const subscriptionId = getSubscriptionId(req);

      const status = await subscriptionService.chargeSubscription(
        subscriptionId
      );

      res.json({
        subscriptionId,
        status
      });
    } catch (error) {
      next(error);
    }
  }
);

// Process payment webhook
app.post('/webhooks/payment', (req: Request, res: Response) => {
  try {
    const processed = webhookProcessor.process(req.body);

    res.json({ processed });
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error
        ? error.message
        : 'Webhook processing failed'
    });
  }
});

// Centralized error handler
app.use(
  (
    error: Error,
    _req: Request,
    res: Response,
    _next: NextFunction
  ) => {
    const message = error.message;

    const statusCode =
      message.includes('not found') ? 404 :
      message.includes('required') ||
      message.includes('Invalid') ||
      message.includes('Maximum') ||
      message.includes('Cannot') ||
      message.includes('already') ||
      message.includes('still active') ||
      message.includes('No chargeable') ||
      message.includes('pending reconciliation') ? 400 :
      500;

    res.status(statusCode).json({ error: message });
  }
);

// Start server only when executed directly
if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;

  app.listen(port, () => {
    console.log(`Subscription API running on port ${port}`);
  });
}

export { app, paymentProvider };