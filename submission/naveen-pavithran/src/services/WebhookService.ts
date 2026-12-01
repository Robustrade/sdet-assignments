import type { PaymentEvent } from '../domain/PaymentEvent';
import { SubscriptionStateMachine } from '../domain/SubscriptionStateMachine';
import { SubscriptionRepository } from '../repositories/SubscriptionRepository';
import { InvoiceRepository } from '../repositories/InvoiceRepository';
import { WebhookEventRepository } from '../repositories/WebhookEventRepository';

export class WebhookService {
    private stateMachine = new SubscriptionStateMachine();

    constructor(
        private subscriptionRepository: SubscriptionRepository,
        private invoiceRepository: InvoiceRepository,
        private webhookEventRepository: WebhookEventRepository
    ) { }
    registerEvent(event: PaymentEvent): boolean {
        const existingEvent =
            this.webhookEventRepository.findById(event.eventId);

        if (existingEvent) {
            this.webhookEventRepository.incrementDeliveryCount(event.eventId);
            return false;
        }

        this.webhookEventRepository.save(event);
        return true;
    }
    processEvent(event: PaymentEvent): void {
        const isNewEvent = this.registerEvent(event);

        if (!isNewEvent) {
            return;
        }

        const subscription =
            this.subscriptionRepository.findById(event.subscriptionId);

        const invoice =
            this.invoiceRepository.findById(event.invoiceId);

        if (!subscription || !invoice) {
            this.webhookEventRepository.updateProcessingStatus(
                event.eventId,
                'failed'
            );
            throw new Error('Subscription or invoice not found');
        }

        if (event.type === 'payment.succeeded') {
            if (invoice.status === 'paid') {
                this.webhookEventRepository.updateProcessingStatus(
                    event.eventId,
                    'ignored'
                );
                return;
            }

            const newStatus = this.stateMachine.transition(
                subscription.status,
                'payment.succeeded'
            );

            this.invoiceRepository.updateStatus(
                invoice.id,
                'paid',
                new Date()
            );

            this.subscriptionRepository.updateStatus(
                subscription.id,
                newStatus
            );
        }
        else if (event.type === 'payment.failed') {
            // A late failure must not undo an already successful payment.
            if (invoice.status === 'paid') {
                this.webhookEventRepository.updateProcessingStatus(
                    event.eventId,
                    'ignored'
                );
                return;
            }

            let newStatus = subscription.status;

            if (subscription.status !== 'past_due') {
                newStatus = this.stateMachine.transition(
                    subscription.status,
                    'payment.failed'
                );
            }

            this.invoiceRepository.updateStatus(
                invoice.id,
                'failed'
            );

            this.subscriptionRepository.updateStatus(
                subscription.id,
                newStatus
            );
        }
        else if (event.type === 'payment.refunded') {
            if (invoice.status !== 'paid') {
                this.webhookEventRepository.updateProcessingStatus(
                    event.eventId,
                    'ignored'
                );
                return;
            }

            this.invoiceRepository.updateStatus(
                invoice.id,
                'refunded'
            );
        }
        this.webhookEventRepository.updateProcessingStatus(
            event.eventId,
            'processed'
        );
    }

}