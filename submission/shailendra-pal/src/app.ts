import express, {
    Express,
    Request,
    Response,
    NextFunction
} from 'express';

import Database from 'better-sqlite3';

import {
    PaymentProvider,
    PaymentTimeoutError
} from './providers/PaymentProvider';

import {
    SubscriptionService
} from './services/SubscriptionService';

import {
    BillingService
} from './services/BillingService';

import {
    WebhookService
} from './services/WebhookService';

import {
    createSubscriptionRoutes
} from './routes/subscriptionRoutes';

import {
    createWebhookRoutes
} from './routes/webhookRoutes';

export function createApp(
    db: Database.Database,
    provider: PaymentProvider,
    clock: () => Date = () => new Date(),
    webhookSecret: string = process.env.WEBHOOK_SECRET ?? ''
): Express {

    const app = express();

    const subscriptions = new SubscriptionService(
        db,
        provider,
        clock
    );

    const billing = new BillingService(
        db,
        provider,
        clock
    );

    const webhookService = new WebhookService(
        db,
        billing
    );

    // STEP 1: Register webhook routes first
    app.use(
        '/webhooks',
        createWebhookRoutes(
            webhookService,
            webhookSecret
        )
    );

    // STEP 2: Enable JSON parsing
    app.use(express.json());

    // STEP 3: Register subscription routes
    app.use(
        '/subscriptions',
        createSubscriptionRoutes(
            subscriptions,
            billing
        )
    );

    // Health check
    app.get('/health', (_req, res) => {

        res.status(200).json({
            status: 'UP'
        });

    });

    // Unknown endpoint handler
    app.use((_req, res) => {

        res.status(404).json({
            error: 'Endpoint not found'
        });

    });

    // Centralized error handler
    app.use((
        error: Error,
        _req: Request,
        res: Response,
        _next: NextFunction
    ): void => {

        const message = error.message;

        if (error instanceof PaymentTimeoutError) {

            res.status(504).json({
                error: message
            });

            return;
        }

        if (
            (error as Error & { type?: string }).type
            === 'entity.parse.failed'
        ) {

            res.status(400).json({
                error: 'Malformed JSON'
            });

            return;
        }

        if (message === 'Subscription not found') {

            res.status(404).json({
                error: message
            });

            return;
        }

        if ([
            'Invalid plan',
            'Customer ID is required',
            'Payment method is required',
            'Unknown customer',
            'Invalid payment method'
        ].includes(message)) {

            res.status(400).json({
                error: message
            });

            return;

        }

        if (
            message === 'Subscription is canceled' ||
            message === 'No payment available for retry' ||
            message.startsWith('Invalid state transition') ||
            message === 'Idempotency key conflict' ||
            message ===
            'Cannot change plan while payment is overdue' ||
            message ===
            'Cannot change plan while billing is unresolved'
        ) {

            res.status(409).json({
                error: message
            });

            return;

        }

        res.status(500).json({
            error: 'Internal server error'
        });

    });

    return app;

}
