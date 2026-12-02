import type Database from "better-sqlite3";
import request from "supertest";
import { afterEach, beforeEach } from "vitest";
import { createApp } from "../src/app/createApp.js";
import { createDatabase } from "../src/repositories/Database.js";
import { AuditRepository } from "../src/repositories/AuditRepository.js";
import { CustomerRepository } from "../src/repositories/CustomerRepository.js";
import { InvoiceRepository } from "../src/repositories/InvoiceRepository.js";
import {
  SubscriptionRepository,
} from "../src/repositories/SubscriptionRepository.js";
import {
  WebhookEventRepository,
} from "../src/repositories/WebhookEventRepository.js";
import { MockPaymentProvider } from "../tests/doubles/MockPaymentProvider.js";
import { SubscriptionsApi } from "../clients/SubscriptionsApi.js";
import { WebhooksApi } from "../clients/WebhooksApi.js";
import { WebhookSigner } from "../helpers/WebhookSigner.js";
import { WebhookSimulator } from "../integrations/WebhookSimulator.js";
import { CustomerBuilder } from "../builder/CustomerBuilder.js";

export const WEBHOOK_SECRET = "test_webhook_secret";

export interface TestContext {
  database: Database.Database;
  paymentProvider: MockPaymentProvider;
  subscriptionsApi: SubscriptionsApi;
  webhookSimulator: WebhookSimulator;
  customers: CustomerRepository;
  subscriptions: SubscriptionRepository;
  invoices: InvoiceRepository;
  webhookEvents: WebhookEventRepository;
  audit: AuditRepository;
  customerId: string;
}

export function createTestContext(): TestContext {
  const database = createDatabase();
  const paymentProvider = new MockPaymentProvider();
  const app = createApp({
    database,
    paymentProvider,
    webhookSecret: WEBHOOK_SECRET,
  });
  const agent = request(app);
  const customer = new CustomerBuilder().build();
  const customers = new CustomerRepository(database);
  customers.create(customer);

  return {
    database,
    paymentProvider,
    subscriptionsApi: new SubscriptionsApi(agent),
    webhookSimulator: new WebhookSimulator(
      new WebhooksApi(agent),
      new WebhookSigner(WEBHOOK_SECRET)
    ),
    customers,
    subscriptions: new SubscriptionRepository(database),
    invoices: new InvoiceRepository(database),
    webhookEvents: new WebhookEventRepository(database),
    audit: new AuditRepository(database),
    customerId: customer.id,
  };
}

export function useTestContext(): { getContext: () => TestContext } {
  let context: TestContext | undefined;
  beforeEach(() => {
    context = createTestContext();
  });
  afterEach(() => {
    context?.database.close();
    context = undefined;
  });
  return {
    getContext: () => {
      if (!context) {
        throw new Error("Test context has not been initialized");
      }
      return context;
    },
  };
}
