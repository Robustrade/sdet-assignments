import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PLANS } from '../plans';

export type Db = Database.Database;

const SCHEMA_PATH = fileURLToPath(new URL('./schema.sql', import.meta.url));

/** Fresh, isolated in-memory database with schema + plan seed applied. */
export function createDatabase(): Db {
  const db = new Database(':memory:');
  db.exec(readFileSync(SCHEMA_PATH, 'utf8'));
  const insertPlan = db.prepare('INSERT INTO plans (id, price_cents, currency, trial_days) VALUES (?, ?, ?, ?)');
  for (const p of Object.values(PLANS)) insertPlan.run(p.id, p.priceCents, p.currency, p.trialDays);
  return db;
}
