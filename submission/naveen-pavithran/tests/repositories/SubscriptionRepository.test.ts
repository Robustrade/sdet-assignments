
import { createDatabase } from '../../src/database/database';
import { SubscriptionRepository } from '../../src/repositories/SubscriptionRepository';
import { SubscriptionBuilder } from '../builders/SubscriptionBuilder';

describe('SubscriptionRepository', () => {

    it('should save and retrieve a subscription', async () => {

        const db = await createDatabase();
        const repository = new SubscriptionRepository(db);

        const subscription = new SubscriptionBuilder().build();

        repository.save(subscription);

        const savedSubscription = repository.findById(subscription.id);

        expect(savedSubscription).not.toBeNull();
        expect(savedSubscription).toEqual(subscription);
        expect(repository.count()).toBe(1);

        db.close();
    });

    it('should return null when subscription does not exist', async () => {

        const db = await createDatabase();
        const repository = new SubscriptionRepository(db);

        const result = repository.findById('UNKNOWN-ID');

        expect(result).toBeNull();

        db.close();
    });

    it('should update subscription status', async () => {

        const db = await createDatabase();
        const repository = new SubscriptionRepository(db);

        const subscription = new SubscriptionBuilder().build();

        repository.save(subscription);

        repository.updateStatus(subscription.id, 'active');

        const updatedSubscription = repository.findById(subscription.id);

        expect(updatedSubscription?.status).toBe('active');

        db.close();
    });

});
