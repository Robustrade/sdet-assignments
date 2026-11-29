
import {
  PaymentProvider,
  PaymentRequest,
  PaymentResult,
} from '../providers/paymentProvider';

export class PaymentService {
  constructor(private readonly provider: PaymentProvider) {}

  async makePayment(request: PaymentRequest): Promise<PaymentResult> {
    if (
      request.amount <= 0 ||
      !request.customerId ||
      !request.paymentMethodId ||
      !request.idempotencyKey
    ) {
      return {
        status: 'declined',
        message: 'Invalid payment request',
      };
    }

    return this.provider.processPayment(request);
  }
}
