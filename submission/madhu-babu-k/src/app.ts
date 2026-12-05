import express, { type Express } from 'express';
import type { Database } from 'better-sqlite3';
import type { Clock } from './clock';
import type { PaymentProvider } from './payment/PaymentProvider';

/** Everything the app depends on is injected (STRATEGY.md 8, Strategy / DI seam). */
export interface AppDeps {
  db: Database;
  paymentProvider: PaymentProvider;
  clock: Clock;
  webhookSecret: string;
}

export function createApp(_deps: AppDeps): Express {
  const app = express();
  return app;
}
