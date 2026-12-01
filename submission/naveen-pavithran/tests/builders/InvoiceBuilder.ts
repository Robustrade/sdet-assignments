
import type {
    Invoice,
    InvoiceStatus
} from '../../src/domain/Invoice';

export class InvoiceBuilder {

    private invoice: Invoice = {
        id: 'INV-101',
        subscriptionId: 'SUB-101',
        amount: 999,
        currency: 'INR',
        status: 'pending',
        createdAt: new Date()
    };

    withId(id: string): this {
        this.invoice.id = id;
        return this;
    }

    withSubscriptionId(subscriptionId: string): this {
        this.invoice.subscriptionId = subscriptionId;
        return this;
    }

    withAmount(amount: number): this {
        this.invoice.amount = amount;
        return this;
    }

    withCurrency(currency: string): this {
        this.invoice.currency = currency;
        return this;
    }

    withStatus(status: InvoiceStatus): this {
        this.invoice.status = status;
        return this;
    }

    build(): Invoice {
        return { ...this.invoice };
    }
}
