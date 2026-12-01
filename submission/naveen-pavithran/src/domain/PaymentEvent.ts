
export type PaymentEventType =
    | 'payment.succeeded'
    | 'payment.failed'
    | 'payment.refunded';

export interface PaymentEvent {
    eventId: string;
    type: PaymentEventType;
    subscriptionId: string;
    invoiceId: string;
    amount: number;
    currency: string;
}
