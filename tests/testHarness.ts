import { createApp } from '../src/service/app';
import { BillingService } from '../src/service/billingService';
import { BillingRepository } from '../src/service/repositry';
import { BillingAssertions } from './assertions/billingAssertions';
import { BillingApiClient } from './client/billingApiClient';
import { FakePaymentProvider } from './doubles/fakePaymentProvider';
import { WebhookSimulator } from './doubles/webhookSimulator';

export interface TestContext {
  repo: BillingRepository;
  provider: FakePaymentProvider;
  api: BillingApiClient;
  webhooks: WebhookSimulator;
  verify: BillingAssertions;
  cleanup: () => void;
}

export function createTestContext(): TestContext {
  const secret = 'test_webhook_secret_key';
  const repo = new BillingRepository(':memory:');
  const provider = new FakePaymentProvider();
  const service = new BillingService(repo, provider);
  const app = createApp(service, secret);

  return {
    repo,
    provider,
    api: new BillingApiClient(app),
    webhooks: new WebhookSimulator(secret),
    verify: new BillingAssertions(repo, provider),
    cleanup: () => repo.close(),
  };
}