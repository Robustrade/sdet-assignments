
import { SubscriptionRepository } from '../src/repositories/subscriptionRepository';

describe('Additional Subscription Repository Tests', () => {
  let repository: SubscriptionRepository;

  beforeEach(() => {
    repository = new SubscriptionRepository();
  });

  test('should save and retrieve a subscription', () => {
    const subscription = {
      id: 'sub_001',
      customerId: 'customer_001',
      plan: 'basic',
      status: 'trialing',
    } as any;

    repository.save(subscription);

    expect(repository.findById('sub_001')).toEqual(subscription);
  });

  test('should return undefined for an unknown subscription', () => {
    expect(repository.findById('unknown_sub')).toBeUndefined();
  });

  test('should update subscription status', () => {
    const subscription = {
      id: 'sub_002',
      customerId: 'customer_002',
      plan: 'basic',
      status: 'trialing',
    } as any;

    repository.save(subscription);

    repository.save({
      ...subscription,
      status: 'active',
    });

    expect(repository.findById('sub_002')?.status).toBe('active');
  });

  test('should keep different subscriptions independent', () => {
    const first = {
      id: 'sub_003',
      customerId: 'customer_003',
      plan: 'basic',
      status: 'trialing',
    } as any;

    const second = {
      id: 'sub_004',
      customerId: 'customer_004',
      plan: 'pro',
      status: 'active',
    } as any;

    repository.save(first);
    repository.save(second);

    expect(repository.findById('sub_003')).toEqual(first);
    expect(repository.findById('sub_004')).toEqual(second);
  });

  test('should preserve customer ID when updating subscription', () => {
    const subscription = {
      id: 'sub_005',
      customerId: 'customer_005',
      plan: 'basic',
      status: 'trialing',
    } as any;

    repository.save(subscription);

    repository.save({
      ...subscription,
      status: 'active',
    });

    expect(repository.findById('sub_005')?.customerId).toBe(
      'customer_005'
    );
  });

  test('should preserve plan when updating subscription status', () => {
    const subscription = {
      id: 'sub_006',
      customerId: 'customer_006',
      plan: 'pro',
      status: 'trialing',
    } as any;

    repository.save(subscription);

    repository.save({
      ...subscription,
      status: 'active',
    });

    expect(repository.findById('sub_006')?.plan).toBe('pro');
  });

  test('should overwrite an existing subscription with the same ID', () => {
    const subscription = {
      id: 'sub_007',
      customerId: 'customer_007',
      plan: 'basic',
      status: 'trialing',
    } as any;

    repository.save(subscription);

    const updated = {
      ...subscription,
      status: 'canceled',
    };

    repository.save(updated);

    expect(repository.findById('sub_007')).toEqual(updated);
  });
});
