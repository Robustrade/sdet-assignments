import express, { Router } from 'express';

import {
    WebhookService,
    WebhookError
} from '../services/WebhookService';

import {
    verifyWebhookSignature
} from '../utils/WebhookSignature';

export function createWebhookRoutes(
    service: WebhookService,
    secret: string
): Router {

    const router = Router();

    router.post(
        '/payment-provider',

        express.raw({
            type: 'application/json',
            limit: '100kb'
        }),

        (req, res, next): void => {

            try {

                if (!Buffer.isBuffer(req.body)) {

                    res.status(400).json({
                        error: 'Invalid webhook body'
                    });

                    return;

                }

                const signature = req.get(
                    'X-Webhook-Signature'
                );

                const valid = verifyWebhookSignature(
                    req.body,
                    signature,
                    secret
                );

                if (!valid) {

                    service.audit(
                        null,
                        'invalid_signature'
                    );

                    res.status(401).json({
                        error: 'Invalid webhook signature'
                    });

                    return;

                }

                let payload: unknown;

                try {

                    payload = JSON.parse(
                        req.body.toString('utf8')
                    );

                } catch {

                    service.audit(null, 'invalid_payload');

                    res.status(400).json({
                        error: 'Malformed webhook JSON'
                    });

                    return;

                }

                const event = service.validate(payload);

                const outcome = service.process(event);

                res.status(200).json({
                    status: outcome
                });

            } catch (error) {

                if (error instanceof WebhookError) {

                    res.status(error.statusCode).json({
                        error: error.message
                    });

                    return;

                }

                next(error);

            }

        }
    );

    return router;

}
