import express, { Request, Response, NextFunction } from 'express';
import { SubscriptionService } from '../application/subscription-service';
import { DomainError } from '../domain/errors';
import { WebhookEvent } from '../domain/types';
import { WebhookSignature } from '../infrastructure/signature';
// HTTP boundary: validates incoming requests, verifies webhook signatures and maps errors to responses.
export function createApp(service: SubscriptionService, signature: WebhookSignature) {
    const app = express();
    app.use(express.json({ verify: (req, _res, buf) => {
            (req as Request & {
                rawBody?: string;
            }).rawBody = buf.toString('utf8');
        } }));
    app.post('/subscriptions', async (req, res, next) => {
        try {
            res.status(201).json(await service.create(req.body));
        }
        catch (e) {
            next(e);
        }
    });
    app.get('/subscriptions/:id', (req, res, next) => {
        try {
            res.json(service.get(req.params.id));
        }
        catch (e) {
            next(e);
        }
    });
    app.post('/subscriptions/:id/cancel', (req, res, next) => {
        try {
            res.json(service.cancel(req.params.id));
        }
        catch (e) {
            next(e);
        }
    });
    app.post('/webhooks/payment-provider', async (req: Request & {
        rawBody?: string;
    }, res, next) => {
        try {
            if (!signature.verify(req.rawBody ?? '', req.header('X-Provider-Signature')))
                throw new DomainError('Invalid webhook signature', 401);
            const event = req.body as WebhookEvent;
            if (!event?.eventId || !event.type || !event.subscriptionId || !event.invoiceId || !Number.isFinite(event.amount) || !event.currency)
                throw new DomainError('Malformed webhook payload');
            res.json(await service.handleWebhook(event));
        }
        catch (e) {
            next(e);
        }
    });
    app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
        const known = err instanceof DomainError;
        res.status(known ? err.statusCode : 500).json({ error: err.message });
    });
    return app;
}
