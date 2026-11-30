import { afterEach, beforeEach } from 'vitest';
import { PlanCatalog } from '../../src/domain/plans.js';
import { startBillingApp } from '../../src/app/http-server.js';
import { RecordingNotifier } from '../../src/notifications/recording-notifier.js';
import { FakePaymentProvider } from '../../src/payments/fake-payment-provider.js';
import { CustomerRepository, MemoryDatabase } from '../../src/persistence/repositories.js';
import { BillingApiClient } from './api-client.js';
import { BillingAssertions } from './assertions.js';

export const WEBHOOK_SECRET = 'whsec_test_fixture';

export interface Fixture {
  client: BillingApiClient;
  provider: FakePaymentProvider;
  notifier: RecordingNotifier;
  plans: PlanCatalog;
  assertions: BillingAssertions;
  close: () => Promise<void>;
}

export async function startFixture(): Promise<Fixture> {
  const database = new MemoryDatabase();
  const customers = new CustomerRepository(database);
  customers.insert({ id: 'cust_001', paymentMethodIds: ['pm_test_visa_4242'] });
  customers.insert({ id: 'cust_002', paymentMethodIds: ['pm_test_mastercard'] });

  const provider = new FakePaymentProvider();
  const notifier = new RecordingNotifier();
  const plans = PlanCatalog.createDefault();
  const app = await startBillingApp({
    database,
    provider,
    notifier,
    plans,
    webhookSecret: WEBHOOK_SECRET,
  });

  return {
    client: new BillingApiClient(app.baseUrl, WEBHOOK_SECRET),
    provider,
    notifier,
    plans,
    assertions: new BillingAssertions(database, provider, notifier, plans),
    close: app.close,
  };
}

export function bindFixture(): () => Fixture {
  let current: Fixture | undefined;
  beforeEach(async () => {
    current = await startFixture();
  });
  afterEach(async () => {
    await current?.close();
  });
  return () => {
    if (!current) {
      throw new Error('Fixture is not started');
    }
    return current;
  };
}
