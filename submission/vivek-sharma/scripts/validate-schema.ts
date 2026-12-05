import { createDatabase } from '../src/db/connection';

const EXPECTED = ['customers', 'plans', 'subscriptions', 'invoices', 'webhook_events', 'subscription_events'];

const db = createDatabase();
const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map(
  (t) => t.name,
);
const missing = EXPECTED.filter((t) => !tables.includes(t));
const plans = (db.prepare('SELECT COUNT(*) AS n FROM plans').get() as { n: number }).n;

if (missing.length || plans < 2) {
  console.error(`Schema validation FAILED. Missing tables: [${missing.join(', ')}], plans seeded: ${plans}`);
  process.exit(1);
}
console.log(`Schema OK: ${EXPECTED.length} tables, ${plans} plans seeded.`);
