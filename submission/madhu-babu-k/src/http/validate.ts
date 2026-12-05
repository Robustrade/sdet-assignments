import { ServiceError } from '../services/errors';
import type { CreateSubscriptionInput } from '../services/SubscriptionService';

const FIELDS = ['customerId', 'planId', 'paymentMethodId'] as const;

/** Shape check only (400). Business rules (422) live in the service. */
export function parseCreateSubscription(body: unknown): CreateSubscriptionInput {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ServiceError(400, 'INVALID_REQUEST', 'Request body must be a JSON object');
  }
  const record = body as Record<string, unknown>;
  for (const field of FIELDS) {
    const value = record[field];
    if (typeof value !== 'string' || value.trim() === '') {
      throw new ServiceError(400, 'INVALID_REQUEST', `${field} is required and must be a non-empty string`);
    }
  }
  return { customerId: record.customerId as string, planId: record.planId as string, paymentMethodId: record.paymentMethodId as string };
}
