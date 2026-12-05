import {
    Router,
    Request,
    Response,
    NextFunction
} from 'express';

import {
    SubscriptionService
} from '../services/SubscriptionService';

import {
    BillingService
} from '../services/BillingService';

import {
    CreateSubscriptionRequest
} from '../models/types';

type AsyncHandler = (
    req: Request,
    res: Response,
    next: NextFunction
) => Promise<void>;

function asyncHandler(handler: AsyncHandler) {

    return (
        req: Request,
        res: Response,
        next: NextFunction
    ): void => {

        handler(req, res, next).catch(next);

    };

}

export function createSubscriptionRoutes(
    subscriptions: SubscriptionService,
    billing: BillingService
): Router {

    const router = Router();

    // Create subscription
    router.post('/', asyncHandler(async (req, res) => {

        const body = req.body;

        if (
            !body ||
            typeof body !== 'object' ||
            Array.isArray(body)
        ) {
            res.status(400).json({
                error: 'Invalid request body'
            });
            return;
        }

        if (
            body.trial !== undefined &&
            typeof body.trial !== 'boolean'
        ) {
            res.status(400).json({
                error: 'Trial must be a boolean'
            });
            return;
        }

        const payload: CreateSubscriptionRequest = body;

        const subscription = payload.trial === false

            ? await subscriptions.createPaidSubscription(payload)

            : subscriptions.createSubscription(payload);

        res.status(201).json(subscription);

    }));

    // Retrieve subscription
    router.get('/:id', asyncHandler(async (req, res) => {

        const id = String(req.params.id);

        const subscription =
            subscriptions.getSubscription(id);

        res.status(200).json(subscription);

    }));

    // Cancel subscription
    router.post('/:id/cancel', asyncHandler(async (req, res) => {

        const id = String(req.params.id);

        const subscription =
            subscriptions.cancelSubscription(id);

        res.status(200).json(subscription);

    }));

    // Trigger billing
    router.post('/:id/bill', asyncHandler(async (req, res) => {

        const id = String(req.params.id);

        const subscription =
            await billing.billSubscription(id);

        res.status(200).json(subscription);

    }));

    // Retry payment
    router.post('/:id/retry', asyncHandler(async (req, res) => {

        const id = String(req.params.id);

        const subscription =
            await billing.retryPayment(id);

        res.status(200).json(subscription);

    }));

    // Retrieve invoices
    router.get('/:id/invoices', asyncHandler(async (req, res) => {

        const id = String(req.params.id);

        // Ensure subscription exists
        subscriptions.getSubscription(id);

        const invoices = billing.getInvoices(id);

        res.status(200).json(invoices);

    }));

    // Retrieve payments
    router.get('/:id/payments', asyncHandler(async (req, res) => {

        const id = String(req.params.id);

        subscriptions.getSubscription(id);

        const payments = billing.getPayments(id);

        res.status(200).json(payments);

    }));

    router.patch(
        '/:id/plan',
        asyncHandler(async (req, res) => {

            const id = String(req.params.id);

            const newPlan = req.body?.plan;

            const subscription =
                subscriptions.changePlan(
                    id,
                    newPlan
                );

            res.status(200).json(subscription);

        })
    );

    return router;

}
