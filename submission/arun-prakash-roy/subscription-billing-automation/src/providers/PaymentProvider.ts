import type { PaymentRequest, PaymentResult } from "../types/billing.types.js";

export interface PaymentProvider {
  charge(request: PaymentRequest): Promise<PaymentResult>;
}
