import type { Database } from 'better-sqlite3';
import type { Express } from 'express';
import { createApp } from '../../src/app';
import { createDb } from '../../src/db/createDb';
import { DbInspector } from './assertions/DbInspector';
import { SubscriptionApiClient } from './clients/SubscriptionApiClient';
import { FakeClock } from './mocks/FakeClock';
import { MockPaymentProvider } from './mocks/MockPaymentProvider';
import { WebhookSimulator } from './mocks/WebhookSimulator';

export interface TestContext {
  db: Database;
  inspect: DbInspector;
  provider: MockPaymentProvider;
  clock: FakeClock;
  webhookSecret: string;
  app: Express;
  api: SubscriptionApiClient;
  webhooks: WebhookSimulator;
}

const createdThisTest: TestContext[] = [];

/** Contexts created since the last call; tests/support/setup.ts checks their invariants after each test. */
export function takeCreatedContexts(): TestContext[] {
  return createdThisTest.splice(0);
}

/**
 * A fresh seeded in-memory DB, mock provider, fake clock, app and client. Nothing is shared between calls.
 * `checkInvariants: false` is only for tests that corrupt the data on purpose.
 */
export function createTestContext(options: { now?: string; checkInvariants?: boolean } = {}): TestContext {
  const db = createDb();
  const provider = new MockPaymentProvider();
  const clock = new FakeClock(options.now);
  const webhookSecret = 'whsec_test_secret';
  const app = createApp({ db, paymentProvider: provider, clock, webhookSecret });
  const api = new SubscriptionApiClient(app);
  const webhooks = new WebhookSimulator(api, webhookSecret);
  const ctx = { db, inspect: new DbInspector(db), provider, clock, webhookSecret, app, api, webhooks };
  if (options.checkInvariants !== false) createdThisTest.push(ctx);
  return ctx;
}
